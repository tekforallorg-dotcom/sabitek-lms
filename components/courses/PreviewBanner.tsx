import Link from 'next/link'
import { Eye } from 'lucide-react'

/** Says all the time that this is a teacher looking, and not a pupil working. */
export default function PreviewBanner({ slug }: { slug: string }) {
  return (
    <div role="status" className="border-b border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2">
        <p className="flex min-w-0 flex-1 items-start gap-2">
          <Eye className="mt-1 h-4 w-4 flex-shrink-0" aria-hidden="true" />
          <span>
            <span className="font-medium">Preview.</span> Your class sees the course like this. They open the lessons
            one after another; here you can open any of them. Nothing you do here is saved.
          </span>
        </p>
        <Link href={`/instructor/courses/${slug}`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
          Back to editing
        </Link>
      </div>
    </div>
  )
}
