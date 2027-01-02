import type { ReactNode } from 'react'
// Comes with @react-pdf/renderer: React itself, for a tree that is not a document.
import Reconciler from '@react-pdf/reconciler'

/**
 * Runs a client page without a browser: its state and effects are real, and
 * what it draws is a tree of plain objects to read text from and press.
 */
export interface Drawn {
  type: string
  props: Record<string, unknown> & { onClick?: () => void; onChange?: (e: unknown) => void; disabled?: boolean }
  children: Drawn[]
  text?: string
  scrollIntoView: () => void
  focus: () => void
}

const node = (type: string, props: Drawn['props'] = {}, text?: string): Drawn => ({
  type,
  props,
  children: [],
  text,
  scrollIntoView: () => {},
  focus: () => {},
})
const remove = (parent: Drawn, child: Drawn) => {
  const at = parent.children.indexOf(child)
  if (at !== -1) parent.children.splice(at, 1)
}
const add = (parent: Drawn, child: Drawn) => {
  remove(parent, child)
  parent.children.push(child)
}
const createRenderer = Reconciler as unknown as (host: Record<string, unknown>) => {
  createContainer: (root: Drawn) => unknown
  updateContainer: (page: ReactNode, container: unknown, parent: null, done?: () => void) => void
}
const renderer = createRenderer({
  createInstance: (type: string, props: Drawn['props']) => node(type, props),
  createTextInstance: (text: string) => node('#text', {}, text),
  appendChild: add,
  appendChildToContainer: add,
  insertBefore: (parent: Drawn, child: Drawn, before: Drawn) => {
    remove(parent, child)
    parent.children.splice(parent.children.indexOf(before), 0, child)
  },
  removeChild: remove,
  removeChildFromContainer: remove,
  commitTextUpdate: (instance: Drawn, _old: string, text: string) => {
    instance.text = text
  },
  commitUpdate: (instance: Drawn, _payload: unknown, _type: string, _old: unknown, props: Drawn['props']) => {
    instance.props = props
  },
  resetAfterCommit: () => {},
})

export function renderPage(page: ReactNode) {
  const root = node('root')
  const container = renderer.createContainer(root)
  renderer.updateContainer(page, container, null)

  const textOf = (n: Drawn): string => n.text ?? n.children.map(textOf).join('')
  const all = (n: Drawn = root): Drawn[] => [n, ...n.children.flatMap(all)]
  const button = (label: string) => {
    const found = all().find((n) => n.type === 'button' && textOf(n).trim().startsWith(label))
    if (!found) throw new Error(`No button "${label}"`)
    return found
  }
  return {
    text: () => textOf(root),
    all,
    textOf,
    button,
    press: (label: string) => {
      const found = button(label)
      if (found.props.disabled) throw new Error(`"${label}" is disabled`)
      found.props.onClick?.()
    },
    type: (placeholder: string, value: string) => {
      const field = all().find((n) => n.props.placeholder === placeholder)
      if (!field) throw new Error(`No field "${placeholder}"`)
      field.props.onChange?.({ target: { value } })
    },
    close: () => renderer.updateContainer(null, container, null),
  }
}
