import { useState, type ReactNode } from 'react'
import { Paper } from './ArchiveTools'
import { SelectAll } from './SelectAll'
import type { FileRow } from './services/contract'

type Props = {
  files: FileRow[]; groupFolders: boolean; selectable: ReadonlySet<string>; selected: ReadonlySet<string>;
  select: (ids: string[], checked: boolean) => void; renderFile: (file: FileRow, name: string) => ReactNode
}

export function FileTableRows({files,groupFolders,selectable,selected,select,renderFile}: Props) {
  const groups = new Map<string, FileRow[]>()
  const loose: FileRow[] = []
  for (const file of files) {
    if (groupFolders && file.relativePath?.includes('/')) {
      const folder = file.relativePath.split('/')[0]
      const members = groups.get(folder) ?? []
      members.push(file)
      groups.set(folder, members)
    } else loose.push(file)
  }
  return <>
    {loose.length > 0 && <tbody>{loose.map(file => renderFile(file, file.relativePath || file.name))}</tbody>}
    {Array.from(groups, ([name,members]) => <FolderRows key={name} name={name} files={members} {...{selectable,selected,select,renderFile}} />)}
  </>
}

function FolderRows({name,files,selectable,selected,select,renderFile}: Omit<Props, 'groupFolders'> & {name:string}) {
  const [expanded,setExpanded] = useState(false)
  const ids = files.filter(file => selectable.has(file.id)).map(file => file.id)
  const saved = files.filter(file => file.state === 'SAVED').length
  return <tbody className="saved-folder">
    <tr>
      <td className="file-check"><SelectAll label={`选择文件夹 ${name} 下可操作的文件`} ids={ids} selected={selected} onChange={checked => select(ids,checked)} /></td>
      <td colSpan={6}><button className="folder-toggle plain" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Paper folder/> <span className="folder-name"><strong>{name}</strong><small>{files.length} 份 · {saved} 份已保存 · {files.length - saved} 份已提交</small></span>
        <span className="folder-expand">{expanded ? '收起' : '展开'}</span>
      </button></td>
    </tr>
    {expanded && files.map(file => renderFile(file,file.relativePath!.split('/').slice(1).join('/')))}
  </tbody>
}
