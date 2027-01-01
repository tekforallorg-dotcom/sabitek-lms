/**
 * The live database in memory: every table, constraint, index, trigger, policy
 * and privilege in supabase/schema/schema_snapshot.sql, then the migrations run
 * since it was taken. A migration tested against it meets the rules it will meet.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const folder = join(__dirname, '..', 'supabase')
export const migration = (file: string) => readFileSync(join(folder, 'migrations', file), 'utf8')

/** What Supabase itself brings, as far as the public schema leans on it. */
const PLATFORM = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema storage; create schema extensions;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select current_user::text $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  create function public.uuid_generate_v4() returns uuid language sql as $$ select gen_random_uuid() $$;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, email_change text, encrypted_password text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, last_sign_in_at timestamptz, created_at timestamptz);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
  create function storage.extension(name text) returns text language sql as $$ select split_part(name, '.', 2) $$;
  grant usage on schema auth, storage, public to anon, authenticated, service_role;
  grant all on storage.objects to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  set check_function_bodies = off;
`

/** The snapshot lists its privileges as comments; here they are given. */
function privileges(snapshot: string): string {
  return [...snapshot.matchAll(/^-- (anon|authenticated) on public\.(\w+): ([a-z, ]+)$/gm)]
    .map(([, role, table, rights]) => `grant ${rights} on public.${table} to ${role};`)
    .join('\n')
}

/** The live database as it stood before `next` was run. */
export async function liveDatabase(next: string): Promise<PGlite> {
  const snapshot = readFileSync(join(folder, 'schema', 'schema_snapshot.sql'), 'utf8')
  const pg = new PGlite()
  await pg.exec(PLATFORM)
  await pg.exec(snapshot)
  await pg.exec(privileges(snapshot))
  const since = readdirSync(join(folder, 'migrations'))
    .filter((file) => file > '20261219' && file < next && !file.includes('rollback'))
    // By name, as they were run. The seats file says what it needs by itself.
    .sort()
  for (const file of since) await pg.exec(migration(file))
  return pg
}
