import { Icon } from '@/components/shell/icons'
import css from './home.module.css'

/**
 * A choice written as text with a chevron. The words are ours; the list that
 * opens is the browser's own, so it works on every phone and with a keyboard.
 */
export default function Picker({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string
  value: string
  options: { value: string; text: string }[]
  onChange: (value: string) => void
  className?: string
}) {
  return (
    <div className={`${css.picker} ${className}`}>
      <span aria-hidden="true">{options.find((option) => option.value === value)?.text}</span>
      <Icon name="down" />
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.text}
          </option>
        ))}
      </select>
    </div>
  )
}
