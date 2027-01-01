import type { ChatMessage } from '@/lib/ai'

/** As much of a conversation as is sent on, in characters, newest first. */
export const HISTORY_CHARS = 12_000
const HISTORY_MESSAGES = 8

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
