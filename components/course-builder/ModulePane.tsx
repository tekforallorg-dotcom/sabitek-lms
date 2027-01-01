'use client'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import { card, Field, manyLines, oneLine, quietLink, SaveBar } from './parts'
import type { Module } from './types'

export interface ModuleForm {
  title: string
  description: string
}

export default function ModulePane({ module, form, change, problem, unsaved, saving, failed, hasQuiz, addingQuiz, onSave, onAddLesson, onQuiz, onDelete }: {
  /** Null: a new one. */
  module: Module | null
  form: ModuleForm
  change: (part: Partial<ModuleForm>) => void
  problem: string | null
  unsaved: boolean
  saving: boolean
  failed: string | null
  hasQuiz: boolean
  addingQuiz: boolean
  onSave: () => void
  onAddLesson: () => void
  onQuiz: () => void
  onDelete: () => void
}) {
  return (
    <div className={card}>
      <div className="space-y-6 px-4 pb-6 pt-5 sm:px-8 sm:pt-7">
        <div>
          <h2 className="text-2xl font-medium tracking-tight text-gray-900">{module ? 'Edit this module' : 'Add a module'}</h2>
          <p className="mt-2 text-base text-gray-600">A module groups lessons that belong together, such as one week or one topic.</p>
        </div>
        <Field label="Name" problem={problem}>
          {(control) => <input {...control} data-field="title" maxLength={200} value={form.title} onChange={(e) => change({ title: e.target.value })} placeholder="For example: Week 1" className={oneLine} />}
        </Field>
        <Field label="What it is about" hint="You can leave this empty">
          {(control) => <textarea {...control} rows={3} maxLength={2000} value={form.description} onChange={(e) => change({ description: e.target.value })} className={manyLines} />}
        </Field>
        {module && (
          <div className="flex flex-wrap items-center gap-x-8 border-t border-gray-200 pt-2">
            <button type="button" className={plainLink} onClick={onAddLesson}>Add a lesson</button>
            <button type="button" className={plainLink} disabled={addingQuiz} onClick={onQuiz}>{addingQuiz ? 'Adding the quiz...' : hasQuiz ? 'Edit quiz' : 'Add a quiz at the end'}</button>
            <button type="button" className={quietLink} onClick={onDelete}>Delete this module</button>
          </div>
        )}
      </div>
      <SaveBar button={<button type="button" className={mainButton} disabled={saving} onClick={onSave}>{saving ? 'Saving...' : module ? 'Save module' : 'Add module'}</button>}>
        {saving ? 'Saving...' : failed ?? (unsaved ? 'Not saved yet.' : module ? `You’re editing “${module.title}”.` : '')}
      </SaveBar>
    </div>
  )
}
