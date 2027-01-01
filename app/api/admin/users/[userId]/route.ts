import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { requireSuperAdmin } from '@/lib/api-auth'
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
    const { action, reason } = body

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

    // Sign-in is a setting of its own. An account is opened only once sign-in
    // works again. One that is closed is closed whatever happens here: every
    // request of theirs is refused (lib/account-gate.ts).
    const setSignIn = (ban_duration: string) => supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration })
    if (action === 'activate') {
      const { error } = await setSignIn('none')
      if (error) {
        console.error('Sign-in not opened for the account:', error.message)
        return NextResponse.json({ error: 'The account was not opened. Try again.' }, { status: 500 })
      }
    }

    // Update user
    const { error: updateError } = await supabaseAdmin
      .from('users')
      .update(updates as TablesUpdate<'users'>)
      .eq('id', userId)

    if (updateError) {
      console.error('Error updating user:', updateError)
      if (action === 'activate') {
        const { error } = await setSignIn('876000h')
        if (error) console.error('Sign-in left open for a closed account:', error.message)
      }
      return NextResponse.json({ error: 'Failed to update user' }, { status: 500 })
    }

    if (action !== 'activate') {
      const { error } = await setSignIn('876000h')
      if (error) console.error('Sign-in not closed for the account:', error.message)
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