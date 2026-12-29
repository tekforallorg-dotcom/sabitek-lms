import css from './shell.module.css'

/** A page that could not be loaded says so in one plain sentence. */
export default function PageFailed({ sentence, onRetry }: { sentence: string; onRetry: () => void }) {
  return (
    <div className={css.page} role="alert">
      <h1 className={css.h1}>{sentence}</h1>
      <p className={css.support}>Check your connection and try again.</p>
      <button type="button" className={`${css.primary} ${css.failedAction}`} onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}
