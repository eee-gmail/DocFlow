import { useCallback, useEffect, useRef, useState } from 'react'
import type { UploadTask } from '../types'
import { fingerprintFile } from '../lib/format'

const STORAGE_KEY = 'docflow-upload-tasks-v1'
const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024

type PersistedTask = Omit<UploadTask, 'file'>

const loadPersisted = (): UploadTask[] => {
  try {
    const tasks = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as PersistedTask[]
    return tasks.filter((task) => task.state !== 'done').map((task) => ({ ...task, state: 'paused', error: '请重新选择同一文件以继续' }))
  } catch { return [] }
}

export function useUploadManager() {
  const [tasks, setTasks] = useState<UploadTask[]>(loadPersisted)
  const timers = useRef(new Map<string, number>())
  const workers = useRef(new Map<string, Worker>())

  useEffect(() => {
    const serializable = tasks.filter((task) => task.state !== 'done').map(({ file: _file, ...task }) => task)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable))
  }, [tasks])

  useEffect(() => () => {
    timers.current.forEach((timer) => window.clearInterval(timer))
    workers.current.forEach((worker) => worker.terminate())
  }, [])

  const update = useCallback((id: string, changes: Partial<UploadTask> | ((task: UploadTask) => Partial<UploadTask>)) => {
    setTasks((current) => current.map((task) => task.id === id ? { ...task, ...(typeof changes === 'function' ? changes(task) : changes) } : task))
  }, [])

  const runHash = useCallback((task: UploadTask) => {
    if (!task.file || workers.current.has(task.id)) return
    const worker = new Worker(new URL('../workers/hash.worker.ts', import.meta.url), { type: 'module' })
    workers.current.set(task.id, worker)
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') update(task.id, { hashProgress: data.progress })
      if (data.type === 'done') {
        update(task.id, { hashProgress: 100, fileHash: data.hash })
        worker.terminate(); workers.current.delete(task.id)
      }
      if (data.type === 'error') {
        update(task.id, { error: data.message })
        worker.terminate(); workers.current.delete(task.id)
      }
    }
    worker.postMessage({ file: task.file, chunkSize: task.chunkSize })
  }, [update])

  const runMockUpload = useCallback((task: UploadTask) => {
    if (timers.current.has(task.id)) return
    update(task.id, { state: 'uploading', error: undefined })
    const totalChunks = Math.ceil(task.size / task.chunkSize)
    const timer = window.setInterval(() => {
      setTasks((current) => current.map((item) => {
        if (item.id !== task.id || item.state !== 'uploading') return item
        const jitter = 2.2 + Math.random() * 3.4
        const nextProgress = Math.min(100, item.progress + jitter)
        const uploadedBytes = Math.round((nextProgress / 100) * item.size)
        const completedChunks = Math.min(totalChunks, Math.floor((nextProgress / 100) * totalChunks))
        const next = {
          ...item,
          progress: nextProgress,
          uploadedBytes,
          speed: (12 + Math.random() * 9) * 1024 * 1024,
          uploadedChunks: Array.from({ length: completedChunks }, (_, index) => index),
          state: nextProgress >= 100 ? 'done' as const : item.state,
        }
        if (nextProgress >= 100) {
          window.clearInterval(timer)
          timers.current.delete(item.id)
        }
        return next
      }))
    }, 420)
    timers.current.set(task.id, timer)
  }, [update])

  useEffect(() => {
    tasks.forEach((task) => {
      if (!task.file) return
      if (task.hashProgress < 100 && !workers.current.has(task.id)) runHash(task)
      if ((task.state === 'hashing' || task.state === 'retrying') && !timers.current.has(task.id)) runMockUpload(task)
    })
  }, [tasks, runHash, runMockUpload])

  const addFiles = useCallback((files: FileList | File[]) => {
    const selected = Array.from(files)
    setTasks((current) => {
      const next = [...current]
      for (const file of selected) {
        const fingerprint = fingerprintFile(file)
        const existing = next.find((task) => task.fingerprint === fingerprint && task.state !== 'done')
        if (existing) {
          const index = next.indexOf(existing)
          next[index] = {
            ...existing,
            file,
            error: undefined,
            state: existing.hashProgress < 100 ? 'hashing' : 'retrying',
          }
          continue
        }
        const task: UploadTask = {
          id: crypto.randomUUID(), file, fingerprint, name: file.name, size: file.size,
          progress: 0, hashProgress: 0, uploadedBytes: 0, speed: 0, state: 'hashing',
          chunkSize: DEFAULT_CHUNK_SIZE, concurrency: 3, uploadedChunks: [], retryCount: 0,
        }
        next.unshift(task)
      }
      return next
    })
  }, [])

  const pause = useCallback((id: string) => {
    const timer = timers.current.get(id)
    if (timer) window.clearInterval(timer)
    timers.current.delete(id)
    update(id, { state: 'paused', speed: 0 })
  }, [update])

  const resume = useCallback((id: string) => {
    const task = tasks.find((item) => item.id === id)
    if (task?.file) runMockUpload(task)
    else update(id, { state: 'paused', error: '请选择同名、同大小、同修改时间的原文件后继续' })
  }, [runMockUpload, tasks, update])

  const remove = useCallback((id: string) => {
    const timer = timers.current.get(id)
    if (timer) window.clearInterval(timer)
    timers.current.delete(id)
    workers.current.get(id)?.terminate(); workers.current.delete(id)
    setTasks((current) => current.filter((task) => task.id !== id))
  }, [])

  const clearCompleted = useCallback(() => setTasks((current) => current.filter((task) => task.state !== 'done')), [])

  return { tasks, addFiles, pause, resume, remove, clearCompleted }
}
