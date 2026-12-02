import { useDarkMode, 배지_색상 } from '../theme'

export default function StatusBadge({ value }: { value: string }) {
  const [bg, fg] = 배지_색상(value, useDarkMode())
  return (
    <span className="status-badge" style={{ background: bg, color: fg }}>
      {value}
    </span>
  )
}
