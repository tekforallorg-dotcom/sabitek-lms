/**
 * The app in development, pointed at scripts/preview/fake-supabase.mjs instead
 * of the real project, and open to this machine only. Every address and key below is made up; values set here
 * win over .env.local.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const port = process.env.PREVIEW_PORT || '3199'
// "build", then "start": the same as what goes live. Nothing: development.
const command = process.argv[2] === 'build' ? ['build', '--turbopack'] : [process.argv[2] === 'start' ? 'start' : 'dev', '-H', '127.0.0.1', '-p', port]
spawn(process.execPath, [fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url)), ...command], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'preview',
    SUPABASE_SERVICE_ROLE_KEY: 'preview',
    // Both names for the site's own address: neither may point at the real one.
    NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${port}`,
    NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${port}`,
    // No AI provider: SabiBot answers here with its own error message.
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    DEEPSEEK_API_KEY: '',
    RESEND_API_KEY: 're_preview',
    PAYSTACK_SECRET_KEY: 'preview',
    PAYSTACK_PUBLIC_KEY: 'preview',
    CRON_SECRET: 'preview',
  },
})
