/**
 * Give the covers that are already on the site their small copies. Run by hand,
 * once the release that uses them is live:
 *
 *   node --env-file=.env.local scripts/make-small-covers.mjs            (only says what it would do)
 *   node --env-file=.env.local scripts/make-small-covers.mjs --write
 *
 * For each cover: the small copy and a copy of the original are stored under a
 * new name in `course-covers/sized/`, then the course points to it. The old file
 * stays where it is, so the address printed for each course puts it back.
 * Safe to run again: a cover that has its copy is left alone.
 */
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { COVERS, SIZED_COVERS, SMALL_ENDING, SMALL_QUALITY, SMALL_SIDE } from '../lib/course-covers.ts'

const write = process.argv.includes('--write')
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env
if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed')

const supabase = createClient(url, key, { auth: { persistSession: false } })
const bucket = supabase.storage.from('course-materials')
const started = `${url}/storage/v1/object/public/course-materials/`
const kb = (bytes) => `${Math.round(bytes / 1024)} KB`
/** A stored picture never changes, so a browser may keep it for a year. */
const upload = async (path, body, contentType) => {
  const { error } = await bucket.upload(path, body, { contentType, cacheControl: '31536000' })
  if (error) throw error
}

const { data: courses, error } = await supabase
  .from('courses')
  .select('id, title, cover_image_url')
  .like('cover_image_url', `${started}${COVERS}/%`)
  .not('cover_image_url', 'like', `${started}${SIZED_COVERS}/%`)
  .order('id')
if (error) throw error
console.log(`${courses.length} covers without a small copy${write ? '' : ' (nothing is written without --write)'}`)

for (const { id, title, cover_image_url: old } of courses) {
  try {
    const path = decodeURIComponent(old.slice(started.length))
    const { data: file, error: missing } = await bucket.download(path)
    if (missing) throw missing
    const original = Buffer.from(await file.arrayBuffer())
    const small = await sharp(original)
      .rotate()
      .resize(SMALL_SIDE, SMALL_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: Math.round(SMALL_QUALITY * 100) })
      .toBuffer()
    if (small.length >= original.length) {
      console.log(`- ${title}: small already (${kb(original.length)})`)
      continue
    }
    console.log(`- ${title}: ${kb(original.length)} to ${kb(small.length)}. Before: ${old}`)
    if (!write) continue

    const name = `${SIZED_COVERS}/${randomUUID()}.${path.split('.').pop()}`
    await upload(name + SMALL_ENDING, small, 'image/webp')
    await upload(name, original, file.type)
    // Only if the teacher has not chosen another picture meanwhile.
    const { error: notSaved } = await supabase
      .from('courses')
      .update({ cover_image_url: started + name })
      .eq('id', id)
      .eq('cover_image_url', old)
    if (notSaved) throw notSaved
  } catch (problem) {
    console.error(`- ${title}: left as it is. ${problem.message}`)
    process.exitCode = 1
  }
}
