/**
 * The one loading indicator for the platform: three robot heads that light up
 * red in turn. Use it wherever a page, a panel or a list is waiting for data.
 *
 *   <SabiLoader text="Loading your courses..." />          a panel or a list
 *   <SabiPageLoader text="Loading your dashboard..." />    a whole page
 *
 * Buttons keep their small inline spinner; this is for content that has not
 * arrived yet. The animation lives in app/globals.css (`.sabi-loader-head`),
 * so the component has no script of its own and can be drawn by the server
 * (see app/loading.tsx).
 */

interface SabiLoaderProps {
  text?: string
  size?: 'sm' | 'md' | 'lg'
  /** Fill the screen and centre the loader. */
  fullPage?: boolean
  className?: string
}

function RobotHead({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      {/* Head */}
      <rect x="4" y="6" width="16" height="14" rx="3" />
      {/* Antenna */}
      <rect x="11" y="2" width="2" height="4" />
      <circle cx="12" cy="2" r="2" />
      {/* Eyes */}
      <circle cx="9" cy="11" r="2" fill="white" />
      <circle cx="15" cy="11" r="2" fill="white" />
      {/* Smile */}
      <path d="M8 15.5 Q12 18 16 15.5" stroke="white" strokeWidth="1.5" fill="none" strokeLinecap="round" />
    </svg>
  )
}

const SIZES = {
  sm: { icon: 'w-4 h-4', gap: 'gap-1', text: 'text-xs' },
  md: { icon: 'w-6 h-6', gap: 'gap-2', text: 'text-sm' },
  lg: { icon: 'w-8 h-8', gap: 'gap-3', text: 'text-sm' },
} as const

export default function SabiLoader({
  text = 'Loading...',
  size = 'md',
  fullPage = false,
  className = '',
}: SabiLoaderProps) {
  const s = SIZES[size]

  const loader = (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-col items-center justify-center py-8 ${fullPage ? '' : className}`}
    >
      <div className={`flex items-center ${s.gap} ${text ? 'mb-3' : ''}`}>
        {[0, 1, 2].map((i) => (
          <span key={i} className="sabi-loader-head" style={{ animationDelay: `${i * 0.15}s` }}>
            <RobotHead className={s.icon} />
          </span>
        ))}
      </div>
      {text ? (
        <p className={`${s.text} text-gray-600 font-medium`}>{text}</p>
      ) : (
        <span className="sr-only">Loading</span>
      )}
    </div>
  )

  if (!fullPage) return loader

  return (
    <div className={`min-h-screen flex items-center justify-center bg-gray-50 ${className}`}>{loader}</div>
  )
}

/** A whole page waiting for its data. */
export function SabiPageLoader({ text = 'Loading...', className }: { text?: string; className?: string }) {
  return <SabiLoader text={text} size="lg" fullPage className={className} />
}
