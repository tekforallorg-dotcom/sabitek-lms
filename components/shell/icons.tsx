/**
 * The shell's symbols. There are eight in the whole system and no others:
 * things such as a course or a learner are named in words, never drawn.
 * Lines are 1.75px on an 18px square.
 */
const PATHS = {
  search: 'M8 13.25a5.25 5.25 0 1 0 0-10.5 5.25 5.25 0 0 0 0 10.5M11.8 11.8l3.7 3.7',
  bell: 'M9 2.5a4.5 4.5 0 0 0-4.5 4.5c0 4-1.75 5.25-1.75 5.25h12.5S13.5 11 13.5 7A4.5 4.5 0 0 0 9 2.5M7.5 15a1.6 1.6 0 0 0 3 0',
  down: 'M4.5 7l4.5 4.5L13.5 7',
  back: 'M15 9H3.5M8 4.25 3.25 9 8 13.75',
  plus: 'M9 3.5v11M3.5 9h11',
  tick: 'M3.5 9.5l3.75 3.75L14.5 5.5',
  lock: 'M4 8.25h10v6.5H4zM6 8V6a3 3 0 0 1 6 0v2',
  close: 'M4.25 4.25l9.5 9.5M13.75 4.25l-9.5 9.5',
} as const

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
