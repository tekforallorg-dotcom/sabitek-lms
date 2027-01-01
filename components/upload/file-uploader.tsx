'use client'
import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { toast } from '@/components/ui/toast'
import { COVERS, MAX_COVER_MB, SIZED_COVERS, SMALL_ENDING, coverAddress, makeSmallCover } from '@/lib/course-covers'
import { unguessableName } from '@/lib/upload-name'

const EXTENSION_FOR_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

/** A stored picture never changes (a new one gets a new name), so a browser may keep it for a year. */
const FOR_GOOD = { cacheControl: '31536000' }

interface FileUploaderProps {
  label: string
  accept: string
  folder: string
  currentUrl?: string
  onUpload: (url: string) => void
  /** A page that saves waits for the file. */
  onUploading?: (busy: boolean) => void
}

export default function FileUploader({
  label,
  accept,
  folder,
  currentUrl,
  onUpload,
  onUploading,
}: FileUploaderProps) {
  const [uploading, setUploading] = useState(false)
  const [fileUrl, setFileUrl] = useState(currentUrl || '')
  const [fileName, setFileName] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  // An upload can take minutes. By then the page may show something else, and
  // the file of one lesson is not to land in another.
  const latest = useRef({ here: true, onUpload, onUploading })
  useEffect(() => {
    latest.current = { here: true, onUpload, onUploading }
  })
  useEffect(() => () => {
    latest.current.here = false
    latest.current.onUploading?.(false)
  }, [])

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      setUploading(true)
      onUploading?.(true)
      setFileName(file.name)

      const isCover = folder === COVERS
      const maxMb = isCover ? MAX_COVER_MB : 50
      if (file.size > maxMb * 1024 * 1024) {
        throw new Error(
          isCover ? `Choose a picture smaller than ${maxMb} MB.` : `Choose a file smaller than ${maxMb} MB.`
        )
      }

      // The bucket serves a file to anyone who has its exact address, so the
      // name is the only thing standing between a course file and a stranger.
      // The upload rule checks the extension, so it follows the file's real
      // type where that is known (a JPEG saved as ".jfif", or with no
      // extension at all, is still stored as ".jpg").
      const nameExt = file.name.includes('.') ? (file.name.split('.').pop() || '').toLowerCase() : ''
      const fileExt = EXTENSION_FOR_TYPE[file.type] || nameExt || 'bin'
      const uniqueFileName = `${unguessableName()}.${fileExt}`
      let filePath = `${folder}/${uniqueFileName}`

      // A cover goes with a small copy for the cards. The copy is stored first:
      // an address in that folder promises there is one.
      const small = isCover ? await makeSmallCover(file) : null
      if (small) {
        const { error: smallError } = await supabase.storage
          .from('course-materials')
          .upload(`${SIZED_COVERS}/${uniqueFileName}${SMALL_ENDING}`, small, FOR_GOOD)
        if (!smallError) filePath = `${SIZED_COVERS}/${uniqueFileName}`
      }

      const { error: uploadError } = await supabase.storage
        .from('course-materials')
        .upload(filePath, file, isCover ? FOR_GOOD : undefined)

      if (uploadError) throw uploadError

      const { data: { publicUrl } } = supabase.storage
        .from('course-materials')
        .getPublicUrl(filePath)

      if (!latest.current.here) return
      setFileUrl(publicUrl)
      latest.current.onUpload(publicUrl)
    } catch (error) {
      console.error('Upload error:', error)
      const why = error instanceof Error ? error.message : ''
      toast.error(why.startsWith('Choose a') ? why : `The file was not uploaded. Check your connection, then try again.${why ? ` (${why})` : ''}`)
    } finally {
      // The same file can be chosen again after a failure.
      if (fileInputRef.current) fileInputRef.current.value = ''
      setUploading(false)
      latest.current.onUploading?.(false)
    }
  }

  const removeFile = () => {
    setFileUrl('')
    setFileName('')
    onUpload('')
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const button = 'inline-flex min-h-12 items-center rounded-full border border-gray-300 bg-white px-6 text-base font-medium text-gray-900 hover:border-gray-400 disabled:opacity-50 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600'
  const quiet = 'inline-flex min-h-12 items-center text-base text-gray-600 underline-offset-4 hover:text-gray-900 hover:underline cursor-pointer'
  const choose = () => fileInputRef.current?.click()

  return (
    <div>
      <input ref={fileInputRef} type="file" accept={accept} onChange={handleFileUpload} disabled={uploading} className="hidden" id={`file-upload-${folder}`} />
      {!fileUrl || uploading ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <button type="button" onClick={choose} disabled={uploading} className={button}>{uploading ? 'Uploading...' : label}</button>
          {uploading && <span role="status" className="min-w-0 break-words text-base text-gray-600">{fileName}</span>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {folder === COVERS && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={coverAddress(fileUrl, 320)} alt="" loading="lazy" className="aspect-video w-32 rounded-lg border border-gray-200 object-cover" />
          )}
          <span className="min-w-0 break-words text-base text-gray-900">{fileName || (folder === COVERS ? 'Your cover' : 'Your file')}</span>
          <a href={fileUrl} target="_blank" rel="noopener noreferrer" className={quiet}>View</a>
          <button type="button" onClick={choose} className={quiet}>Replace</button>
          <button type="button" onClick={removeFile} className={quiet}>Remove</button>
        </div>
      )}
    </div>
  )
}
