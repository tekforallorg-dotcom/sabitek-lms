'use client'
import FileUploader from '@/components/upload/file-uploader'
import { DIFFICULTY_LEVELS, categoryOptions } from '@/lib/courses/course-options'
import { Field, Fold, manyLines, oneLine } from './parts'
import type { CourseForm } from './types'

export type CourseProblems = Partial<Record<keyof CourseForm, string>>

/** What a course says about itself. The same form makes one and changes one. */
export default function CourseFields({ form, change, problems = {}, savedCategory, onUploading }: {
  form: CourseForm
  /** Gets only what changed: an upload can take minutes, and what was typed meanwhile stays. */
  change: (part: Partial<CourseForm>) => void
  problems?: CourseProblems
  savedCategory?: string
  onUploading?: (busy: boolean) => void
}) {
  const level = DIFFICULTY_LEVELS.find((one) => one.value === form.difficulty_level)
  return (
    <div className="space-y-6">
      <Field label="Title" problem={problems.title}>
        {(control) => (
          <input {...control} data-field="title" maxLength={255} value={form.title} onChange={(e) => change({ title: e.target.value })} placeholder="For example: Using data at work" className={oneLine} />
        )}
      </Field>
      <Field label="What will learners be able to do?" hint={`${form.description.length} of 500 letters`} problem={problems.description}>
        {(control) => (
          <textarea {...control} data-field="description" rows={4} maxLength={500} value={form.description} onChange={(e) => change({ description: e.target.value })} placeholder="Two or three sentences. Learners read this before they start." className={manyLines} />
        )}
      </Field>
      <div className="grid gap-6 sm:grid-cols-2">
        <Field label="Category" problem={problems.category}>
          {(control) => (
            <select {...control} data-field="category" value={form.category} onChange={(e) => change({ category: e.target.value })} className={oneLine}>
              {!form.category && <option value="">Choose one</option>}
              {categoryOptions(savedCategory).map((one) => <option key={one} value={one}>{one}</option>)}
            </select>
          )}
        </Field>
        <Field label="Level" hint={level?.description}>
          {(control) => (
            <select {...control} value={form.difficulty_level} onChange={(e) => change({ difficulty_level: e.target.value })} className={oneLine}>
              {DIFFICULTY_LEVELS.map((one) => <option key={one.value} value={one.value}>{one.label}</option>)}
            </select>
          )}
        </Field>
      </div>
      <Fold title="More details" now={form.is_free ? 'Cover, video, price' : `Cover, video, ₦${form.price.toLocaleString('en')}`}>
        <div>
          <p className="mb-2 text-base font-medium text-gray-900">Cover picture</p>
          <FileUploader label="Choose a picture" accept="image/*" folder="course-covers" currentUrl={form.cover_image_url} onUpload={(url) => change({ cover_image_url: url })} onUploading={onUploading} />
          <p className="mt-2 text-sm text-gray-600">A wide picture is best, such as 1280 by 720.</p>
        </div>
        <Field label="Introductory video">
          {(control) => (
            <input {...control} type="url" inputMode="url" value={form.intro_video_url} onChange={(e) => change({ intro_video_url: e.target.value })} placeholder="YouTube or Vimeo link" className={oneLine} />
          )}
        </Field>
        <div className="space-y-4">
          <label className="flex min-h-12 cursor-pointer items-center gap-3 text-base text-gray-900">
            <input type="checkbox" checked={form.is_free} onChange={(e) => change({ is_free: e.target.checked })} className="h-6 w-6 accent-red-600" />
            This course is free
          </label>
          {!form.is_free && (
            <Field label="Price in naira (₦)">
              {(control) => (
                <input {...control} type="number" min="0" step="0.01" value={form.price || ''} onChange={(e) => change({ price: parseFloat(e.target.value) || 0 })} placeholder="0.00" className={oneLine} />
              )}
            </Field>
          )}
        </div>
      </Fold>
    </div>
  )
}
