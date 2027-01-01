'use client'
import Link from 'next/link'
import type { View } from '@/adaptive/blocks/views'
import { Block, Empty, plainLink } from '@/adaptive/ui/parts'
import { supabase } from '@/lib/supabase'

const LatestReply: View<'latest_reply'> = ({ figures: { reply }, title }) => {
  /** As the bell does: opened is read, and the block is gone the next time. */
  const seen = () => {
    if (!reply?.notification) return
    void supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', reply.notification).then(() => {})
  }
  return (
    <Block id="latest_reply" title={title}>
      {reply ? (
        <div className="px-5 py-5 sm:px-8">
          <h3 className="line-clamp-2 break-words text-lg font-medium text-gray-900">{reply.question}</h3>
          <p className="mt-1 line-clamp-3 break-words text-base text-gray-600">{reply.answer}</p>
          <Link href={reply.href} onClick={seen} className={`${plainLink} mt-1 min-h-12`}>Read it in the lesson<span className="sr-only">: {reply.lesson}</span></Link>
        </div>
      ) : (
        <Empty>No new answers.</Empty>
      )}
    </Block>
  )
}
export default LatestReply
