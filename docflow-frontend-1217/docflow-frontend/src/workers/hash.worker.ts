/// <reference lib="webworker" />
import { createSHA256 } from 'hash-wasm'

self.onmessage = async (event: MessageEvent<{ file: File; chunkSize: number; checkpoint?: {offset:number; state:Uint8Array}; resumable:boolean }>) => {
  const { file, chunkSize, checkpoint, resumable } = event.data
  try {
    const hasher = await createSHA256()
    hasher.init()
    if (checkpoint) hasher.load(checkpoint.state)
    let offset = checkpoint?.offset ?? 0
    while (offset < file.size) {
      const end = Math.min(offset + chunkSize, file.size)
      const buffer = await file.slice(offset, end).arrayBuffer()
      hasher.update(new Uint8Array(buffer))
      offset = end
      self.postMessage({ type: 'progress', progress: Math.floor((offset / file.size) * 100),
        checkpoint: resumable ? {offset, state:hasher.save()} : undefined })
    }
    self.postMessage({ type: 'done', hash: hasher.digest('hex') })
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : '哈希计算失败' })
  }
}

export {}
