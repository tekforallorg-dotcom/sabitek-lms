import css from './shell.module.css'

/**
 * A page that could not be loaded says so in one plain sentence. `denied` is
 * for the one failure that is not a fault: the server has said that this
 * person may not see it, so nothing loaded before is shown either.
 */
export default function PageFailed({
  sentence,
  denied = false,
  onRetry,
}: {
  sentence?: string
  denied?: boolean
  onRetry: () => void
}) {
  return (
    <div className={css.page} role="alert">
      <h1 className={css.h1}>{denied ? 'You can’t open this any more.' : sentence}</h1>
      <p className={css.support}>
        {denied
          ? 'You may have been signed out, or your access has changed. Try again, or sign out and in from the menu under your initials.'
          : 'Check your connection and try again.'}
      </p>
      <button type="button" className={`${css.primary} ${css.failedAction}`} onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}
