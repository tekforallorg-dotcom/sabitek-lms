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

type Answer = { data: any; count?: number; error: { code?: string; message: string } | null }

/** The Supabase client, as far as the server routes under test use it, answered by this database with its own rules. */
export function clientFor(pg: PGlite, signedIn: () => string | null) {
  const ask = async (sql: string, values: unknown[]): Promise<Answer> => {
    try {
      // As the real one answers: times are text.
      return { data: JSON.parse(JSON.stringify((await pg.query(sql, values)).rows)), error: null }
    } catch (error) {
      const { code, message } = error as { code: string; message: string }
      return { data: null, error: { code, message } }
    }
  }
  /** `table.*`, and the person and organisation the routes ask for beside a place on a team. */
  const rowsOf = (table: string) =>
    table === 'institution_members' ? `(select m.*, jsonb_build_object('status', u.status, 'full_name', u.full_name) as "user", to_jsonb(i) as institution from public.${table} m join public.users u on u.id = m.user_id left join public.institutions i on i.id = m.institution_id)` : `public.${table}`

  const from = (table: string) => {
    const values: unknown[] = []
    const filters: string[] = []
    let order = ''
    let limit = ''
    let write: null | ((where: string) => string) = null
    let one: 'single' | 'maybe' | null = null
    const put = (value: unknown) => `$${values.push(value !== null && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : value)}`
    const filter = (sql: string) => (filters.push(sql), chain)
    const insert = (row: Record<string, unknown>, conflict = '') => {
      const columns = Object.keys(row)
      write = () => `insert into public.${table} (${columns.join(', ')}) values (${columns.map((c) => put(row[c])).join(', ')}) ${conflict} returning *`
      return chain
    }
    const chain: any = {
      select: () => chain,
      insert,
      upsert: (row: Record<string, unknown>, { onConflict }: { onConflict: string }) =>
        insert(row, `on conflict (${onConflict}) do update set ${Object.keys(row).map((c) => `${c} = excluded.${c}`).join(', ')}`),
      update: (row: Record<string, unknown>) => {
        write = (where) => `update public.${table} set ${Object.keys(row).map((c) => `${c} = ${put(row[c])}`).join(', ')} ${where} returning *`
        return chain
      },
      delete: () => ((write = (where) => `delete from public.${table} ${where} returning *`), chain),
      eq: (c: string, v: unknown) => filter(`${c} = ${put(v)}`),
      is: (c: string, _null: null) => filter(`${c} is null`),
      ilike: (c: string, v: string) => filter(`${c} ilike ${put(v)}`),
      gt: (c: string, v: unknown) => filter(`${c} > ${put(v)}`),
      gte: (c: string, v: unknown) => filter(`${c} >= ${put(v)}`),
      /** "a.is.null,b.gt.value" */
      or: (any: string) =>
        filter(`(${any.split(',').map((one) => {
          const [, column, how, value] = one.match(/^(\w+)\.(is|gt|eq)\.(.*)$/)!
          return how === 'is' ? `${column} is null` : `${column} ${how === 'gt' ? '>' : '='} ${put(value)}`
        }).join(' or ')})`),
      in: (c: string, v: unknown[]) => filter(`${c}::text = any (${put(v)}::text[])`),
      order: (c: string) => ((order = `order by ${c}`), chain),
      range: (start: number, end: number) => ((limit = `limit ${end - start + 1} offset ${start}`), chain),
      limit: (n: number) => ((limit = `limit ${n}`), chain),
      single: () => ((one = 'single'), chain),
      maybeSingle: () => ((one = 'maybe'), chain),
      then: async (resolve: (answer: Answer) => unknown, reject: (error: unknown) => unknown) => {
        const where = filters.length ? `where ${filters.join(' and ')}` : ''
        const answer = await ask(write ? write(where) : `select * from ${rowsOf(table)} t ${where} ${order} ${limit}`, values)
        // Every row that fits: right as long as a test stays under the limit it asks for.
        if (answer.data) answer.count = answer.data.length
        if (answer.data && one) {
          const [row] = answer.data
          if (one === 'single' && !row) return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'no row' } }).then(resolve, reject)
          answer.data = row ?? null
        }
        return Promise.resolve(answer).then(resolve, reject)
      },
    }
    return chain
  }

  const rpc = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
    const names = Object.keys(args)
    const { data, error } = await ask(`select public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as answer`, Object.values(args))
    return { data: data?.[0].answer ?? null, error }
  }
  const account = async (sql: string, values: unknown[]) => {
    const { data, error } = await ask(`${sql}`, values)
    const row = data?.[0]
    return { data: { user: row ? { ...row, app_metadata: row.raw_app_meta_data ?? {} } : null }, error: error ?? (row ? null : { message: 'User not found', status: 404 }) }
  }
  const auth = {
    getUser: async () => (signedIn() ? { data: { user: { id: signedIn() } }, error: null } : { data: { user: null }, error: { message: 'no session' } }),
    admin: {
      createUser: (user: any) =>
        account('insert into auth.users (id, email, encrypted_password, raw_user_meta_data, raw_app_meta_data) values ($1, $2, $3, $4, $5) returning *', [
          user.id, user.email, user.password, JSON.stringify(user.user_metadata), JSON.stringify(user.app_metadata),
        ]),
      getUserById: (id: string) => account('select * from auth.users where id = $1', [id]),
      // As the real one: for whoever has the address now, and it takes the place of an earlier link.
      generateLink: async ({ email }: { email: string }) => {
        const { data, error } = await account('select * from auth.users where lower(email) = lower($1)', [email])
        return { data: { user: data.user, properties: { hashed_token: `link+for/${data.user?.id}` } }, error }
      },
      updateUserById: (id: string, { password }: { password?: string }) =>
        account('update auth.users set encrypted_password = coalesce($2, encrypted_password) where id = $1 returning *', [id, password ?? null]),
    },
  }
  return { from, rpc, auth }
}
