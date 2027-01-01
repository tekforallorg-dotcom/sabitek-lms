'use client'
import { useState, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { supabase } from '@/lib/supabase'
import { Upload, X, File } from 'lucide-react'
import { toast } from '@/components/ui/toast'
import { COVERS, MAX_COVER_MB, SIZED_COVERS, SMALL_ENDING, makeSmallCover } from '@/lib/course-covers'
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
}

export default function FileUploader({
  label,
  accept,
  folder,
  currentUrl,
  onUpload
}: FileUploaderProps) {
  const [uploading, setUploading] = useState(false)
  const [fileUrl, setFileUrl] = useState(currentUrl || '')
  const [fileName, setFileName] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    try {
      console.log('Upload started')
      setUploading(true)

      if (!event.target.files || event.target.files.length === 0) {
        console.log('No file selected')
        throw new Error('You must select a file to upload.')
      }

      const file = event.target.files[0]
      console.log('File selected:', file.name, file.type, file.size)
      setFileName(file.name)

      const isCover = folder === COVERS
      const maxMb = isCover ? MAX_COVER_MB : 50
      if (file.size > maxMb * 1024 * 1024) {
        console.log('File too large')
        throw new Error(
          isCover ? `Choose a picture smaller than ${maxMb} MB.` : `File size must be less than ${maxMb}MB.`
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
      
      console.log('Uploading to:', filePath)

      const { error: uploadError } = await supabase.storage
        .from('course-materials')
        .upload(filePath, file, isCover ? FOR_GOOD : undefined)

      console.log('Upload response, error:', uploadError)

      if (uploadError) {
        console.error('Upload error:', uploadError)
        throw uploadError
      }

      console.log('Getting public URL...')
      const { data: { publicUrl } } = supabase.storage
        .from('course-materials')
        .getPublicUrl(filePath)

      console.log('Public URL:', publicUrl)

      setFileUrl(publicUrl)
      onUpload(publicUrl)

      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }

      console.log('Upload complete!')
    } catch (error: any) {
      console.error('Upload error:', error)
      toast.error(`Error uploading file: ${error.message}`)
    } finally {
      console.log('Setting uploading to false')
      setUploading(false)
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

  return (
    <div className="space-y-2">
      <input
        ref={fileInputRef}
        type="file"
        accept={accept}
        onChange={handleFileUpload}
        disabled={uploading}
        className="hidden"
        id={`file-upload-${folder}`}
      />
      
      {!fileUrl ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          className="w-full border-dashed border-2 h-24 flex flex-col gap-2"
        >
          <Upload className="h-6 w-6" />
          <span>{uploading ? 'Uploading...' : label}</span>
        </Button>
      ) : (
        <div className="border rounded-lg p-4 flex items-center justify-between bg-gray-50">
          <div className="flex items-center gap-3">
            <File className="h-8 w-8 text-gray-600" />
            <div>
              <p className="text-sm font-medium">{fileName || 'Uploaded file'}</p>
              <a 
                href={fileUrl} 
                target="_blank" 
                rel="noopener noreferrer"
                className="text-xs text-blue-600 hover:underline"
              >
                View file
              </a>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={removeFile}
            className="text-red-500 hover:text-red-600"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  )
}