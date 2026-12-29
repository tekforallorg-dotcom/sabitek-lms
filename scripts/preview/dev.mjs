/**
 * The app in development, pointed at scripts/preview/fake-supabase.mjs instead
 * of the real project. Every address and key below is made up; values set here
 * win over .env.local.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const port = process.env.PREVIEW_PORT || '3199'
spawn(process.execPath, [fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url)), 'dev', '--turbopack', '-p', port], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'preview',
    SUPABASE_SERVICE_ROLE_KEY: 'preview',
    NEXT_PUBLIC_APP_URL: `http://localhost:${port}`,
    RESEND_API_KEY: 're_preview',
    PAYSTACK_SECRET_KEY: 'preview',
    PAYSTACK_PUBLIC_KEY: 'preview',
    CRON_SECRET: 'preview',
  },
})
