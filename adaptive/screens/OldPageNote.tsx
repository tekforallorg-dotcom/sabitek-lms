import { plainLink } from '@/adaptive/ui/parts'

/** Above the old page, for somebody who went back to it. */
export default function OldPageNote({ onNew }: { onNew: () => void }) {
  return (
    <div className="border-b border-gray-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 text-base text-gray-600 sm:px-6 lg:px-8">
        You are on the old page.
        <button type="button" className={plainLink} onClick={onNew}>Use the new page</button>
      </div>
    </div>
  )
}
