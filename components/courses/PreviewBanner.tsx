import Link from 'next/link'
import { plainLink } from '@/adaptive/ui/parts'

/** Says all the time that this is an instructor looking, and not a learner working. */
export default function PreviewBanner({ slug }: { slug: string }) {
  return (
    <div role="status" className="border-b border-gray-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 px-4 py-2 text-base text-gray-600 sm:px-6 lg:px-8">
        <p className="min-w-0 flex-1 basis-80 py-2">
          <span className="font-medium text-gray-900">Preview.</span> Learners see the course like this, and open its lessons one after another. You can
          open any of them. Nothing you do here is saved.
        </p>
        <Link href={`/instructor/courses/${slug}`} className={plainLink}>Back to editing</Link>
      </div>
    </div>
  )
}
