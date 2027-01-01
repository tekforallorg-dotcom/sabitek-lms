import { NextRequest, NextResponse } from 'next/server'
import { Resend } from 'resend'
import { SUPPORT_EMAIL } from '@/lib/support-address'

const LONGEST = { name: 200, email: 320, subject: 200, message: 10_000 }

/**
 * The contact form. "Sent" is said only when the mail provider has taken the
 * message. What somebody wrote, and who they are, never goes into the logs:
 * these can be parents writing about a child.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const field = (name: keyof typeof LONGEST) => {
    const value = body?.[name]
    return typeof value === 'string' && value.length <= LONGEST[name] ? value.trim() : ''
  }
  const [name, email, subject, message] = [field('name'), field('email'), field('subject'), field('message')]

  if (!name || !subject || !message || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 })
  }

  try {
    // Made here: without a key it throws, and that is a message not sent.
    const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: 'Sabitek <noreply@sabitek.app>',
      to: SUPPORT_EMAIL,
      replyTo: email,
      subject: `Sabitek contact: ${subject.replace(/\s+/g, ' ')}`,
      text: `From: ${name} (${email})\nAbout: ${subject}\n\n${message}`,
    })
    if (error) {
      console.error('Contact form not sent:', error.name)
      return NextResponse.json({ error: 'not_sent' }, { status: 502 })
    }
    return NextResponse.json({ success: true })
  } catch {
    console.error('Contact form not sent: the mail provider was not reached')
    return NextResponse.json({ error: 'not_sent' }, { status: 502 })
  }
}
