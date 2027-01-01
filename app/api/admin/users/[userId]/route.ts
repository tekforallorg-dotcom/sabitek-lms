import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { matchSignIn } from '@/lib/account-sign-in'
import { requireSuperAdmin } from '@/lib/api-auth'
import { schoolsThatNeed } from '@/lib/institutions/admins.server'
import { createAuditLog } from '@/lib/audit-logger'
import type { TablesUpdate } from '@/types/supabase'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    // Await params (Next.js 15 requirement)
    const { userId } = await params

    const auth = await requireSuperAdmin(request)
    if ('error' in auth) return auth.error

    // Prevent self-modification
    if (userId === auth.userId) {
      return NextResponse.json({ error: 'Cannot modify your own account' }, { status: 400 })
    }

    const body = await request.json()
    const { action, reason, confirmed } = body

    // Get current user data
    const { data: targetUser, error: fetchError } = await supabaseAdmin
      .from('users')
      .select('*')
      .eq('id', userId)
      .single()

    if (fetchError || !targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    let updates: Record<string, unknown> = {}
    let auditAction = ''

    switch (action) {
      case 'suspend':
        updates = { status: 'suspended' }
        auditAction = 'USER_SUSPENDED'
        break
      case 'activate':
        updates = { status: 'active' }
        auditAction = 'USER_ACTIVATED'
        break
      case 'deactivate':
        updates = { status: 'deactivated' }
        auditAction = 'USER_DEACTIVATED'
        break
      case 'delete':
        updates = { status: 'soft_deleted' }
        auditAction = 'USER_DELETED'
        break
      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }

    // Not stopped, but not done by surprise either: the school is then run by nobody.
    if (action !== 'activate' && targetUser.status === 'active' && confirmed !== true) {
      const schools = await schoolsThatNeed(userId)
      if (schools.length > 0) {
        return NextResponse.json({ error: 'This leaves a school without an admin.', schools }, { status: 409 })
      }
    }

    const setStatus = (status: unknown) =>
      supabaseAdmin.from('users').update({ status } as TablesUpdate<'users'>).eq('id', userId)
    const { error: updateError } = await setStatus(updates.status)
    if (updateError) {
      console.error('Error updating user:', updateError)
      return NextResponse.json({ error: 'Failed to update user' }, { status: 500 })
    }

    try {
      await matchSignIn({
        status: async () => {
          const { data, error } = await supabaseAdmin.from('users').select('status').eq('id', userId).single()
          if (error) throw new Error(error.message)
          return data.status
        },
        setSignIn: async (open) => {
          const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: open ? 'none' : '876000h' })
          if (error) throw new Error(error.message)
        },
      })
    } catch (error) {
      console.error('Sign-in does not match the account:', error)
      // A closed account is refused at every request all the same (lib/account-gate.ts).
      // One that is opened and still cannot sign in is not open: back, and say so.
      if (action === 'activate') {
        await setStatus(targetUser.status)
        return NextResponse.json({ error: 'The account was not opened. Try again.' }, { status: 500 })
      }
    }

    // Create audit log
    await createAuditLog({
      actor_user_id: auth.userId,
      action: auditAction,
      entity_type: 'user',
      entity_id: userId,
      before: { status: targetUser.status },
      after: updates,
      reason,
      ip_address: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || undefined,
      user_agent: request.headers.get('user-agent') || undefined,
    })

    return NextResponse.json({ success: true })

  } catch (error) {
    console.error('API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}