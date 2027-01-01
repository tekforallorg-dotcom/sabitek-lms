import { plainButton } from './parts'

/** The notes of one lesson. What is kept, saved and put together is the page's work. */
export default function LessonNotes({ text, onChange, onSave, saving, saved, merged, kept }: {
  text: string
  onChange: (text: string) => void
  onSave: () => void
  saving: boolean
  saved: boolean
  /** Changed in another window too, and both texts were kept. */
  merged: boolean
  /** Typed before on this computer, and never saved. */
  kept: boolean
}) {
  return (
    <div>
      <textarea
        aria-label="My notes"
        value={text}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write what you want to remember."
        rows={6}
        className="block w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 placeholder:text-gray-500 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600"
      />
      {merged && (
        <p role="status" className="mt-3 text-pretty text-base text-gray-900">
          You also changed these notes in another window. We kept both. Read them through and take out what you do not need.
        </p>
      )}
      {kept && <p className="mt-3 text-base text-gray-900">You wrote these before. They are not saved yet.</p>}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2">
        <button type="button" onClick={onSave} disabled={saving || !text.trim()} className={plainButton}>{saving ? 'Saving...' : 'Save notes'}</button>
        <p role="status" className="text-base text-gray-600">{saved ? 'Saved' : ''}</p>
      </div>
    </div>
  )
}
