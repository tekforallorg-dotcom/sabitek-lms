'use client'
import { mainButton, plainLink } from '@/adaptive/ui/parts'
import { card, Field, manyLines, oneLine, quietLink, SaveBar } from './parts'
import Recovery, { standing } from './Recovery'
import type { Module, ModuleForm } from './types'
import type { Work } from './work'

export default function ModulePane({ work, live, hasQuiz, addingQuiz, onSave, onAddLesson, onQuiz, onDelete }: {
  work: Work<ModuleForm, Module>
  live: boolean
  hasQuiz: boolean
  addingQuiz: boolean
  onSave: () => void
  onAddLesson: (module: Module) => void
  onQuiz: (module: Module) => void
  onDelete: (module: Module) => void
}) {
  const { form, row: module, type: change, conflict, state, busy } = work
  const problem = work.fault?.message
  return (
    <div className={card}>
      <div className="space-y-6 px-4 pb-6 pt-5 sm:px-8 sm:pt-7">
        <Recovery work={work} what="module" tell={(other) => <><p className="font-medium text-gray-900">{other.title}</p><p className="whitespace-pre-line">{other.description}</p></>} />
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
            <button type="button" className={plainLink} onClick={() => onAddLesson(module)}>Add a lesson</button>
            <button type="button" className={plainLink} disabled={addingQuiz} onClick={() => onQuiz(module)}>{addingQuiz ? 'Adding the quiz...' : hasQuiz ? 'Edit quiz' : 'Add a quiz at the end'}</button>
            <button type="button" className={quietLink} onClick={() => onDelete(module)}>Delete this module</button>
          </div>
        )}
      </div>
      <SaveBar button={<button type="button" className={mainButton} disabled={busy} onClick={onSave}>{state === 'saving' ? 'Saving...' : conflict ? (conflict.now ? 'Save mine instead' : 'Save as a new module') : module ? 'Save module' : 'Add module'}</button>}>
        {standing(work as never, { live: live && !!module, idle: module ? `You’re editing “${module.title}”.` : null })}
      </SaveBar>
    </div>
  )
}
