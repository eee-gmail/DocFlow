type Props = {
  label: string
  ids: string[]
  selected: ReadonlySet<string>
  onChange: (checked: boolean) => void
}

export function SelectAll({ label, ids, selected, onChange }: Props) {
  const count = ids.filter(id => selected.has(id)).length
  return <input
    type="checkbox"
    aria-label={label}
    title={label}
    checked={ids.length > 0 && count === ids.length}
    disabled={ids.length === 0}
    ref={input => { if (input) input.indeterminate = count > 0 && count < ids.length }}
    onChange={event => onChange(event.currentTarget.checked)}
  />
}
