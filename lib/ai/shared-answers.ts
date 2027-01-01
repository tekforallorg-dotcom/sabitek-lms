import { createHash } from 'crypto'
import type { ChatMessage } from '@/lib/ai'

/**
 * Answers kept for the next pupil who asks the same thing about the same lesson
 * (table qa_cache), and what a conversation may cost.
 *
 * Only an answer written without knowing who asked is ever kept: no name, no
 * progress, no earlier messages, and no course that only some people may see.
 * The route decides that before it asks, not afterwards.
 */

/** In the key. Answers kept before this, which could name a pupil, are never found again. */
export const ANSWERS_VERSION = 'v2'

/** As much of the conversation as is sent on, in characters, newest first. */
export const HISTORY_CHARS = 12_000
const HISTORY_MESSAGES = 8

/** Letters and digits of every alphabet count: two different questions are two keys. */
export function questionKey(question: string): string {
  const plain = question.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()
  return `${ANSWERS_VERSION}:${createHash('sha256').update(plain).digest('hex').slice(0, 32)}`
}

/** A question with the learner's own name in it gets an answer that is about them. */
export function mentions(question: string, name: string | null | undefined): boolean {
  const asked = question.normalize('NFC').toLowerCase()
  return (name ?? '').normalize('NFC').toLowerCase().split(/\s+/).some((part) => part.length > 2 && asked.includes(part))
}

/** The last messages, within both limits. The newest is always there, shortened if it alone is too long. */
export function recentMessages(messages: unknown[]): ChatMessage[] {
  const kept: ChatMessage[] = []
  let left = HISTORY_CHARS
  for (const message of messages.slice(-HISTORY_MESSAGES).reverse()) {
    const { role, content } = (message ?? {}) as { role?: unknown; content?: unknown }
    const text = String(content || '')
    if (kept.length > 0 && text.length > left) break
    kept.unshift({ role: role === 'assistant' ? 'assistant' : 'user', content: text.slice(0, left) })
    left -= text.length
    if (left <= 0) break
  }
  return kept
}
