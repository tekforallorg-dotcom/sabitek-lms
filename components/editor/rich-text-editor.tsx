'use client'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Underline from '@tiptap/extension-underline'
import TextAlign from '@tiptap/extension-text-align'
import Color from '@tiptap/extension-color'
import { TextStyle } from '@tiptap/extension-text-style'
import Image from '@tiptap/extension-image'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import Highlight from '@tiptap/extension-highlight'
import CharacterCount from '@tiptap/extension-character-count'
import FontFamily from '@tiptap/extension-font-family'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, NodeSelection } from '@tiptap/pm/state'
import { DOMParser as ProseMirrorDOMParser, Slice } from '@tiptap/pm/model'
import { Callout, Columns, Column, CtaButton } from './lesson-blocks'
import { Choice, Menu, Tool } from './toolbar'
import {
  AlertTriangle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  Columns2,
  FlaskConical,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Info,
  Italic,
  Key,
  Lightbulb,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  MousePointerClick,
  Quote,
  Redo,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo,
} from 'lucide-react'
import { useState, useRef, useEffect, useCallback } from 'react'
import DOMPurify from 'dompurify'
import { toast } from '@/components/ui/toast'
import { uploadLessonImage } from '@/lib/lesson-images'
import { cleanLessonHtml } from '@/lib/lessons/clean-html'
import '@/styles/lesson-content.css'

// Custom FontSize extension
const FontSize = Extension.create({
  name: 'fontSize',
  
  addOptions() {
    return {
      types: ['textStyle'],
    }
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: element => element.style.fontSize?.replace(/['"]+/g, ''),
            renderHTML: attributes => {
              if (!attributes.fontSize) {
                return {}
              }
              return {
                style: `font-size: ${attributes.fontSize}`,
              }
            },
          },
        },
      },
    ]
  },

  addCommands() {
    return {
      setFontSize: (fontSize: string) => ({ chain }) => {
        return chain()
          .setMark('textStyle', { fontSize })
          .run()
      },
      unsetFontSize: () => ({ chain }) => {
        return chain()
          .setMark('textStyle', { fontSize: null })
          .removeEmptyTextStyle()
          .run()
      },
    }
  },
})


/**
 * Image with PERSISTENT alignment/width. The previous controls mutated the
 * live DOM only, so styling silently vanished on save; these are real
 * document attributes serialized into the lesson HTML and rendered by the
 * shared lesson-content stylesheet on the learner side.
 */
const LessonImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: 'center',
        parseHTML: (element: HTMLElement) => {
          const cls = element.getAttribute('class') || ''
          const m = cls.match(/img-(left|center|right|full)/)
          if (m) return m[1]
          const style = element.getAttribute('style') || ''
          if (style.includes('float: left')) return 'left'
          if (style.includes('float: right')) return 'right'
          return 'center'
        },
        renderHTML: (attributes: { align?: string }) => ({
          class: `img-${attributes.align || 'center'}`,
        }),
      },
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const style = element.getAttribute('style') || ''
          const m = style.match(/width:\s*([\d.]+%)/)
          return m ? m[1] : null
        },
        renderHTML: (attributes: { width?: string | null }) =>
          attributes.width ? { style: `width: ${attributes.width}` } : {},
      },
    }
  },
})

// FIXED: Working HTML Paste Handler with correct ProseMirror API
const CustomPaste = Extension.create({
  name: 'customPaste',
  
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('customPaste'),
        props: {
          handlePaste: (view, event) => {
            const clipboardData = event.clipboardData
            if (!clipboardData) return false

            // Handle HTML content with proper ProseMirror API
            const htmlContent = clipboardData.getData('text/html')
            if (htmlContent) {
              // FIXED: Removed ALLOWED_STYLES - not supported in DOMPurify TypeScript
              const cleanHtml = DOMPurify.sanitize(htmlContent, {
                ALLOWED_TAGS: [
                  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'mark',
                  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li',
                  'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
                  'pre', 'code', 'span', 'div', 'sub', 'sup', 'hr'
                ],
                ALLOWED_ATTR: [
                  'href', 'src', 'alt', 'title', 'style', 'class', 'target', 'rel',
                  'width', 'height', 'colspan', 'rowspan', 'align', 'valign'
                ],
                KEEP_CONTENT: true,
                ADD_ATTR: ['target']
              })

              // Create DOM element from cleaned HTML
              const parser = new window.DOMParser()
              const doc = parser.parseFromString(cleanHtml, 'text/html')
              
              // FIXED: Use correct ProseMirror DOMParser API
              const proseMirrorParser = ProseMirrorDOMParser.fromSchema(view.state.schema)
              const pmDoc = proseMirrorParser.parse(doc.body)
              
              // FIXED: Create proper Slice from parsed content
              const slice = new Slice(pmDoc.content, 0, 0)
              
              // Insert the content at current selection
              const { tr } = view.state
              tr.replaceSelection(slice)
              view.dispatch(tr)
              
              return true
            }

            return false
          }
        }
      })
    ]
  }
})

interface RichTextEditorProps {
  content: string
  onChange: (content: string) => void
  placeholder?: string
  editable?: boolean
  /** When set, drafts are debounced to localStorage under this key and can be restored on reload. */
  autosaveKey?: string
  /** After each draft: what was kept on this device, or that it could not be. */
  onDraft?: (html: string, kept: boolean) => void
}

// Human-friendly "x minutes ago" for the draft-restore bar.
function relativeTime(ts: number): string {
  const diff = Date.now() - ts
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} minute${mins > 1 ? 's' : ''} ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} hour${hrs > 1 ? 's' : ''} ago`
  const days = Math.floor(hrs / 24)
  return `${days} day${days > 1 ? 's' : ''} ago`
}

interface SlashMenuState {
  open: boolean
  query: string
  from: number
  index: number
  left: number
  top: number
}

export default function RichTextEditor({
  content,
  onChange,
  placeholder = 'Start writing your lesson content... (Paste formatted text from Word, Google Docs, or any webpage)',
  editable = true,
  autosaveKey,
  onDraft
}: RichTextEditorProps) {
  const [menu, setMenu] = useState<'insert' | 'link' | 'colour' | 'highlight' | null>(null)
  const [more, setMore] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  // The toolbar shows what the text at the caret is, so it is drawn again when the caret moves.
  const [, redraw] = useState(0)
  const [linkUrl, setLinkUrl] = useState('')
  const [uploadingImage, setUploadingImage] = useState(false)
  const [selectedImage, setSelectedImage] = useState(false)
  const [imageCaption, setImageCaption] = useState('')
  const [imageAlt, setImageAlt] = useState('')
  // CTA button selection (mirrors the image control-strip pattern).
  const [selectedCta, setSelectedCta] = useState(false)
  const [ctaText, setCtaText] = useState('')
  const [ctaHref, setCtaHref] = useState('')
  // Hand-rolled slash menu (no @tiptap/suggestion / tippy dependency).
  const [slashMenu, setSlashMenu] = useState<SlashMenuState>({
    open: false, query: '', from: 0, index: 0, left: 0, top: 0,
  })
  // localStorage draft-restore bar (Phase 4a).
  const [draftBar, setDraftBar] = useState<{ html: string; ts: number } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  // Bridge so editorProps (created before insertImageFile) can call it.
  const insertImageFileRef = useRef<((file: File) => Promise<void>) | null>(null)
  // Bridges so the editorProps.handleKeyDown closure (created once) can read
  // live slash-menu state and invoke handlers defined later in the component.
  const slashRef = useRef<{ open: boolean; index: number; count: number }>({ open: false, index: 0, count: 0 })
  const slashNavRef = useRef<((dir: 1 | -1) => void) | null>(null)
  const slashExecRef = useRef<(() => void) | null>(null)
  const slashCloseRef = useRef<(() => void) | null>(null)
  // Autosave debounce + a ref so the once-created onUpdate reads the live key.
  const autosaveKeyRef = useRef<string | undefined>(autosaveKey)
  autosaveKeyRef.current = autosaveKey
  const onDraftRef = useRef(onDraft)
  onDraftRef.current = onDraft
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3]
        },
        // Exclude these from StarterKit since we add them separately
        underline: false,
      }),
      CustomPaste,
      Underline,
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      Color,
      TextStyle,
      FontSize,
      FontFamily.configure({
        types: ['textStyle'],
      }),
      Highlight.configure({
        multicolor: true,
      }),
      CharacterCount.configure({
        limit: null,
      }),
      LessonImage.configure({
        inline: false,
        allowBase64: false,
      }),
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          class: 'text-blue-500 underline hover:text-blue-600',
          target: '_blank',
          rel: 'noopener noreferrer'
        },
      }),
      Table.configure({
        resizable: true,
      }),
      TableRow,
      TableHeader,
      TableCell,
      // Phase 3 — Notion-style blocks.
      Callout,
      Columns,
      Column,
      CtaButton,
      Placeholder.configure({
        placeholder,
      }),
    ],
    editorProps: {
      attributes: {
        // Same stylesheet as the learner reader = true WYSIWYG.
        class: 'lesson-content',
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
          f.type.startsWith('image/')
        )
        if (files.length === 0) return false
        event.preventDefault()
        files.forEach((f) => void insertImageFileRef.current?.(f))
        return true
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files || []).filter((f) =>
          f.type.startsWith('image/')
        )
        if (files.length === 0) return false // let the HTML paste handler run
        event.preventDefault()
        files.forEach((f) => void insertImageFileRef.current?.(f))
        return true
      },
      // Slash-menu keyboard driving. When the menu is open we swallow the
      // navigation keys so ProseMirror never sees them.
      handleKeyDown: (_view, event) => {
        if (!slashRef.current.open) return false
        if (event.key === 'ArrowDown') {
          slashNavRef.current?.(1)
          return true
        }
        if (event.key === 'ArrowUp') {
          slashNavRef.current?.(-1)
          return true
        }
        if (event.key === 'Enter') {
          slashExecRef.current?.()
          return true
        }
        if (event.key === 'Escape') {
          slashCloseRef.current?.()
          return true
        }
        return false
      },
      // The CTA atom renders an <a>; select it instead of following the link.
      handleClickOn: (view, _pos, node, nodePos) => {
        if (node.type.name === 'ctaButton') {
          const tr = view.state.tr.setSelection(
            NodeSelection.create(view.state.doc, nodePos)
          )
          view.dispatch(tr)
          return true
        }
        return false
      },
    },
    content,
    editable,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML())

      // Phase 4a autosave: debounce a draft snapshot to localStorage.
      const key = autosaveKeyRef.current
      if (key && typeof window !== 'undefined') {
        if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
        autosaveTimer.current = setTimeout(() => {
          const html = editor.getHTML()
          let kept = false
          try {
            localStorage.setItem(
              key,
              JSON.stringify({ html, ts: Date.now() })
            )
            kept = true
          } catch {
            /* storage full / disabled — non-fatal */
          }
          onDraftRef.current?.(html, kept)
        }, 1000)
      }
    },
  })

  // Image selection detection (clean, no console spam)
  const checkImageSelection = useCallback(() => {
    if (!editor) return
    
    const { state } = editor
    const { from } = state.selection
    const node = state.doc.nodeAt(from)
    
    // Check if we're directly on an image
    if (node && node.type.name === 'image') {
      setSelectedImage(true)
      const attrs = editor?.getAttributes('image') || {}
      setImageCaption(attrs.title || '')
      setImageAlt(attrs.alt || '')
      return
    }
    
    // Check nearby for an image
    let foundImage = false
    state.doc.nodesBetween(Math.max(0, from - 1), Math.min(state.doc.content.size, from + 1), (n) => {
      if (n.type.name === 'image') {
        foundImage = true
        return false
      }
    })
    
    setSelectedImage(foundImage)
  }, [editor])

  // CTA button selection detection (mirrors the image control strip): a
  // NodeSelection on a ctaButton opens the edit strip under the toolbar.
  const checkCtaSelection = useCallback(() => {
    if (!editor) return
    const node = (editor.state.selection as any).node
    if (node && node.type?.name === 'ctaButton') {
      setSelectedCta(true)
      setCtaText(node.attrs.text || '')
      setCtaHref(node.attrs.href || '')
    } else {
      setSelectedCta(false)
    }
  }, [editor])

  // Slash-menu open/close/filter detection. Runs on every selection/content
  // change: opens when the caret sits after "/word" in an otherwise-empty
  // paragraph, and remembers the "/" position so the query can be deleted.
  const updateSlashMenu = useCallback(() => {
    if (!editor) return
    const { selection } = editor.state
    if (!selection.empty || (selection as any).node) {
      setSlashMenu((p) => (p.open ? { ...p, open: false } : p))
      return
    }
    const { $from } = selection
    if ($from.parent.type.name !== 'paragraph') {
      setSlashMenu((p) => (p.open ? { ...p, open: false } : p))
      return
    }
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '￼')
    const textAfter = $from.parent.textBetween(
      $from.parentOffset,
      $from.parent.content.size,
      '\n',
      '￼'
    )
    const match = /^\s*\/(\w*)$/.exec(textBefore)
    if (match && textAfter.trim() === '') {
      const query = match[1]
      const from = $from.pos - query.length - 1
      const coords = editor.view.coordsAtPos($from.pos)
      setSlashMenu({
        open: true,
        query,
        from,
        index: 0,
        left: coords.left,
        top: coords.bottom + 6,
      })
    } else {
      setSlashMenu((p) => (p.open ? { ...p, open: false } : p))
    }
  }, [editor])

  useEffect(() => {
    if (!editor) return

    const onSelect = () => {
      checkImageSelection()
      checkCtaSelection()
      updateSlashMenu()
      redraw((n) => n + 1)
    }
    editor.on('selectionUpdate', onSelect)
    editor.on('transaction', onSelect)
    // Close the slash menu when focus leaves the editor.
    const onBlur = () => setSlashMenu((p) => (p.open ? { ...p, open: false } : p))
    editor.on('blur', onBlur)

    // Add click handler to images
    const handleEditorClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'IMG') {
        // Image was clicked, check selection on next tick
        setTimeout(checkImageSelection, 10)
      }
    }

    const editorElement = editor.view.dom
    editorElement.addEventListener('click', handleEditorClick)

    return () => {
      editor.off('selectionUpdate', onSelect)
      editor.off('transaction', onSelect)
      editor.off('blur', onBlur)
      editorElement.removeEventListener('click', handleEditorClick)
    }
  }, [editor, checkImageSelection, checkCtaSelection, updateSlashMenu])

  // Draft-restore bar: once the editor is ready, surface a recent (<7d) draft
  // that differs from the loaded content.
  useEffect(() => {
    if (!editor || !autosaveKey || typeof window === 'undefined') return
    try {
      const raw = localStorage.getItem(autosaveKey)
      if (!raw) return
      const saved = JSON.parse(raw)
      const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000
      if (
        saved &&
        typeof saved.html === 'string' &&
        typeof saved.ts === 'number' &&
        Date.now() - saved.ts < SEVEN_DAYS &&
        saved.html !== editor.getHTML()
      ) {
        setDraftBar({ html: saved.html, ts: saved.ts })
      }
    } catch {
      /* corrupt draft — ignore */
    }
    // Intentionally run once when the editor becomes available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  // Cleanup editor on unmount
  useEffect(() => {
    return () => {
      if (editor) {
        editor.destroy()
      }
    }
  }, [editor])

  // Insert an image file: compress -> upload to storage -> insert node.
  // Shared by the toolbar button, drag-drop, and clipboard paste.
  const insertImageFile = async (file: File) => {
    try {
      setUploadingImage(true)
      const publicUrl = await uploadLessonImage(file)
      if (editor && !editor.isDestroyed) {
        editor.chain().focus().setImage({ src: publicUrl }).run()
      }
      toast.success('Image added')
    } catch (error: any) {
      toast.error(error.message || 'Image upload failed')
    } finally {
      setUploadingImage(false)
    }
  }

  insertImageFileRef.current = insertImageFile

  const uploadImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) await insertImageFile(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const setLink = () => {
    if (linkUrl && editor) {
      // "example.com" alone would be looked for inside Sabitek.
      const href = /^([a-z]+:|[/#])/i.test(linkUrl.trim()) ? linkUrl.trim() : `https://${linkUrl.trim()}`
      editor.chain().focus().setLink({ href }).run()
      setMenu(null)
      setLinkUrl('')
    }
  }

  const handleSetFontSize = (size: string) => {
    if (editor) {
      (editor.chain().focus() as any).setFontSize(size).run()
    }
  }

  const handleSetFontFamily = (font: string) => {
    if (editor) {
      editor.chain().focus().setFontFamily(font).run()
    }
  }

  const insertTable = () => {
    if (editor) {
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    }
  }

  // Apply the CTA control-strip inputs back onto the selected ctaButton node.
  const applyCta = () => {
    if (!editor) return
    editor
      .chain()
      .focus()
      .updateAttributes('ctaButton', {
        text: ctaText.trim() || 'Open link',
        href: ctaHref.trim() || '#',
      })
      .run()
  }

  // ── Slash menu (Phase 3) ──────────────────────────────────────────────
  type SlashItem = {
    label: string
    description: string
    Icon: typeof Bold
    run: () => void
  }

  const chain = () => (editor!.chain().focus() as any)

  const slashItems: SlashItem[] = editor
    ? [
        { label: 'Heading 1', description: 'The title of a part', Icon: Heading1, run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
        { label: 'Heading 2', description: 'A smaller title', Icon: Heading2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
        { label: 'Heading 3', description: 'The smallest title', Icon: Heading3, run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
        { label: 'Key point', description: 'Worth remembering', Icon: Key, run: () => chain().insertCallout('key').run() },
        { label: 'Tip', description: 'Something that helps', Icon: Lightbulb, run: () => chain().insertCallout('tip').run() },
        { label: 'Warning', description: 'Something to be careful with', Icon: AlertTriangle, run: () => chain().insertCallout('warning').run() },
        { label: 'Example', description: 'Shows how it is done', Icon: FlaskConical, run: () => chain().insertCallout('example').run() },
        { label: 'Info', description: 'Good to know', Icon: Info, run: () => chain().insertCallout('info').run() },
        { label: 'Two columns', description: 'Text side by side', Icon: Columns2, run: () => chain().insertColumns().run() },
        { label: 'Button', description: 'A link that stands out', Icon: MousePointerClick, run: () => chain().insertCtaButton().run() },
        { label: 'Picture', description: 'From this device', Icon: ImageIcon, run: () => fileInputRef.current?.click() },
        { label: 'Line', description: 'Between two parts', Icon: Minus, run: () => editor.chain().focus().setHorizontalRule().run() },
        { label: 'Quote', description: 'Somebody’s words', Icon: Quote, run: () => editor.chain().focus().toggleBlockquote().run() },
        { label: 'Table', description: 'Three rows and columns', Icon: TableIcon, run: () => insertTable() },
      ]
    : []

  const filteredSlashItems = slashMenu.query
    ? slashItems.filter((i) =>
        i.label.toLowerCase().includes(slashMenu.query.toLowerCase())
      )
    : slashItems

  // Mirror live slash state into refs so the once-created editorProps
  // handleKeyDown closure can read them without stale captures.
  const filteredItemsRef = useRef<SlashItem[]>([])
  filteredItemsRef.current = filteredSlashItems
  slashRef.current.open = slashMenu.open
  slashRef.current.index = slashMenu.index
  slashRef.current.count = filteredSlashItems.length

  const closeSlash = () =>
    setSlashMenu((p) => (p.open ? { ...p, open: false } : p))

  const executeSlashItem = (item: SlashItem) => {
    if (!editor) return
    const to = editor.state.selection.from
    editor.chain().focus().deleteRange({ from: slashMenu.from, to }).run()
    item.run()
    closeSlash()
  }

  slashCloseRef.current = closeSlash
  slashNavRef.current = (dir) => {
    const n = filteredItemsRef.current.length
    if (n === 0) return
    setSlashMenu((p) => ({ ...p, index: (p.index + dir + n) % n }))
  }
  slashExecRef.current = () => {
    const item = filteredItemsRef.current[slashRef.current.index]
    if (item) executeSlashItem(item)
  }

  // ── Draft restore (Phase 4a) ──────────────────────────────────────────
  const restoreDraft = () => {
    if (!editor || !draftBar) return
    // emitUpdate=true so the parent form's onChange picks up the restored HTML.
    editor.commands.setContent(draftBar.html, { emitUpdate: true })
    toast.success('Draft restored')
    setDraftBar(null)
  }

  const discardDraft = () => {
    if (autosaveKey && typeof window !== 'undefined') {
      try {
        localStorage.removeItem(autosaveKey)
      } catch {
        /* ignore */
      }
    }
    setDraftBar(null)
  }

  // ULTIMATE FIX: Direct DOM manipulation + force update
  // Persistent image controls: write real node attributes (serialized into
  // the saved HTML) instead of mutating the rendered DOM.
  const setImageSize = (size: 'small' | 'medium' | 'large' | 'full') => {
    if (!editor) return
    const sizeMap = { small: '25%', medium: '50%', large: '75%', full: '100%' }
    editor.chain().focus().updateAttributes('image', { width: sizeMap[size] }).run()
  }

  const setImageAlignment = (align: 'left' | 'center' | 'right' | 'full') => {
    if (!editor) return
    editor
      .chain()
      .focus()
      .updateAttributes('image', { align, ...(align === 'full' ? { width: '100%' } : {}) })
      .run()
  }

  const setImageMeta = (caption: string, alt: string) => {
    if (!editor) return
    editor
      .chain()
      .focus()
      .updateAttributes('image', { title: caption.trim() || null, alt: alt.trim() || null })
      .run()
  }

  const colors = [
    '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', 
    '#FFFF00', '#FF00FF', '#00FFFF', '#FFA500', '#800080', 
    '#FFC0CB', '#A52A2A', '#808080', '#008000', '#000080',
    '#FFF700', '#FF1493', '#00CED1', '#FFD700', '#8B008B'
  ]

  const backgroundColors = [
    '#FFFF00', '#00FF00', '#00FFFF', '#FFC0CB', '#FFE4B5',
    '#E6E6FA', '#FFB6C1', '#98FB98', '#F0E68C', '#87CEEB',
    '#DDA0DD', '#F5DEB3', '#FFDAB9', '#B0E0E6', '#D3D3D3'
  ]

  const fontSizes = [
    { label: 'Size', value: '' },
    { label: 'Tiny', value: '10px' },
    { label: 'Small', value: '12px' },
    { label: 'Normal', value: '16px' },
    { label: 'Medium', value: '20px' },
    { label: 'Large', value: '24px' },
    { label: 'Extra large', value: '32px' },
    { label: 'Huge', value: '48px' },
    { label: 'Massive', value: '64px' }
  ]

  const fontFamilies = [
    { label: 'Font', value: '' },
    { label: 'Arial', value: 'Arial, sans-serif' },
    { label: 'Times New Roman', value: '"Times New Roman", serif' },
    { label: 'Georgia', value: 'Georgia, serif' },
    { label: 'Courier New', value: '"Courier New", monospace' },
    { label: 'Verdana', value: 'Verdana, sans-serif' },
    { label: 'Comic Sans', value: '"Comic Sans MS", cursive' },
    { label: 'Impact', value: 'Impact, sans-serif' },
    { label: 'Trebuchet', value: '"Trebuchet MS", sans-serif' },
    { label: 'Helvetica', value: 'Helvetica, sans-serif' }
  ]

  if (!editor) {
    return null
  }

  const style = ([1, 2, 3] as const).find((level) => editor.isActive('heading', { level }))
  const setStyle = (value: string) => {
    if (value === '') editor.chain().focus().setParagraph().run()
    else editor.chain().focus().setHeading({ level: Number(value) as 1 | 2 | 3 }).run()
  }
  const { fontFamily = '', fontSize = '' } = editor.getAttributes('textStyle')
  /** A font or size somebody pasted is shown as it is, and not as the first of the list. */
  const among = (options: { label: string; value: string }[], value: string) =>
    !value || options.some((option) => option.value === value) ? options : [...options, { label: value.split(',')[0].replace(/"/g, ''), value }]
  const words = editor.storage.characterCount.words()
  const characters = editor.storage.characterCount.characters()
  const toggle = (which: NonNullable<typeof menu>) => setMenu((open) => (open === which ? null : which))
  const closeMenu = () => setMenu(null)
  const openLink = () => {
    setLinkUrl(editor.getAttributes('link').href ?? '')
    toggle('link')
  }
  const choosePicture = () => fileInputRef.current?.click()

  const line = <span aria-hidden="true" className="mx-1 hidden h-6 w-px shrink-0 bg-gray-200 sm:block" />
  const small = 'h-12 min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-base text-gray-900 placeholder:text-gray-500 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600'
  const apply = 'inline-flex h-12 items-center rounded-full border border-gray-300 bg-white px-5 text-base font-medium text-gray-900 hover:border-gray-400 cursor-pointer'
  const swatches = (list: string[], name: string, onChoose: (color: string) => void, none: string, onNone: () => void) => (
    <>
      <div className="grid w-56 grid-cols-5 gap-1">
        {list.map((color) => (
          <button key={color} type="button" aria-label={`${name} ${color}`} title={color} onMouseDown={(e) => e.preventDefault()} onClick={() => { onChoose(color); closeMenu() }} className="h-10 w-10 cursor-pointer rounded-lg border border-gray-300" style={{ backgroundColor: color }} />
        ))}
      </div>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onNone(); closeMenu() }} className="mt-1 min-h-11 w-full cursor-pointer rounded-lg px-2 text-left text-base text-gray-700 hover:bg-gray-100">{none}</button>
    </>
  )

  return (
    <div className="border-y border-gray-200 bg-white max-sm:-mx-4 sm:rounded-xl sm:border sm:focus-within:border-gray-400">
      {/* Draft-restore bar (Phase 4a) */}
      {editable && draftBar && (
        <div className="flex flex-wrap items-center gap-x-5 border-b border-gray-200 px-4 py-1 text-base text-gray-700">
          <span className="min-w-0 py-2">A draft from {relativeTime(draftBar.ts)} is on this device. It is not in the course.</span>
          <button type="button" onClick={restoreDraft} className="min-h-12 cursor-pointer font-medium text-red-600 underline-offset-4 hover:underline">
            Bring it back
          </button>
          <button type="button" onClick={discardDraft} className="min-h-12 cursor-pointer text-gray-600 underline-offset-4 hover:text-gray-900 hover:underline">
            Delete it
          </button>
        </div>
      )}
      {editable && (
        <div role="toolbar" aria-label="Text tools" className="sticky top-16 z-20 border-b sm:rounded-t-xl border-gray-200 bg-white p-1">
          <input ref={fileInputRef} type="file" accept="image/*" onChange={uploadImage} disabled={uploadingImage} className="hidden" id="image-upload-input" />
          <div className="flex flex-wrap items-center">
            <Tool label="Undo" icon={Undo} disabled={!editor.can().undo()} onPress={() => editor.chain().focus().undo().run()} className="hidden sm:inline-flex" />
            <Tool label="Redo" icon={Redo} disabled={!editor.can().redo()} onPress={() => editor.chain().focus().redo().run()} className="hidden sm:inline-flex" />
            {line}
            <Choice label="Style" value={style ? String(style) : ''} onChoose={setStyle} options={[{ label: 'Normal', value: '' }, { label: 'Title', value: '1' }, { label: 'Heading', value: '2' }, { label: 'Small heading', value: '3' }]} className="w-[6.5rem] sm:w-40" />
            {line}
            <Tool label="Bold" icon={Bold} active={editor.isActive('bold')} onPress={() => editor.chain().focus().toggleBold().run()} />
            <Tool label="Italic" icon={Italic} active={editor.isActive('italic')} onPress={() => editor.chain().focus().toggleItalic().run()} className="hidden sm:inline-flex" />
            <Tool label="Underline" icon={UnderlineIcon} active={editor.isActive('underline')} onPress={() => editor.chain().focus().toggleUnderline().run()} className="hidden sm:inline-flex" />
            {line}
            <Tool label="Bullets" icon={List} active={editor.isActive('bulletList')} onPress={() => editor.chain().focus().toggleBulletList().run()} />
            <Tool label="Numbers" icon={ListOrdered} active={editor.isActive('orderedList')} onPress={() => editor.chain().focus().toggleOrderedList().run()} className="hidden sm:inline-flex" />
            {line}
            <Tool label="Link" icon={LinkIcon} active={editor.isActive('link')} expanded={menu === 'link'} onPress={openLink} className="hidden sm:inline-flex" />
            <Tool label={uploadingImage ? 'Adding the picture' : 'Add a picture'} icon={ImageIcon} disabled={uploadingImage} onPress={choosePicture} className="hidden sm:inline-flex" />
            <div className="relative">
              <Tool label="Insert" text={uploadingImage ? 'Adding...' : 'Insert'} expanded={menu === 'insert'} onPress={() => toggle('insert')} />
              <Menu open={menu === 'insert'} onClose={closeMenu} className="right-0 max-h-96 w-72 overflow-y-auto sm:left-0 sm:right-auto">
                {slashItems.filter((item) => !item.label.startsWith('Heading')).map((item) => (
                  <button key={item.label} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { closeMenu(); item.run() }} className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-1 text-left hover:bg-gray-100">
                    <item.Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-gray-600" />
                    <span><span className="block text-base text-gray-900">{item.label}</span><span className="block text-sm text-gray-600">{item.description}</span></span>
                  </button>
                ))}
              </Menu>
            </div>
            <Tool label="More text tools" text="More" expanded={more} onPress={() => { setMenu(null); setMore(!more) }} className="sm:ml-auto" />
          </div>

          {more && (
            <div className="mt-1 flex flex-wrap items-center border-t border-gray-200 pt-1">
              <Tool label="Undo" icon={Undo} disabled={!editor.can().undo()} onPress={() => editor.chain().focus().undo().run()} className="sm:hidden" />
              <Tool label="Redo" icon={Redo} disabled={!editor.can().redo()} onPress={() => editor.chain().focus().redo().run()} className="sm:hidden" />
              <Tool label="Italic" icon={Italic} active={editor.isActive('italic')} onPress={() => editor.chain().focus().toggleItalic().run()} className="sm:hidden" />
              <Tool label="Underline" icon={UnderlineIcon} active={editor.isActive('underline')} onPress={() => editor.chain().focus().toggleUnderline().run()} className="sm:hidden" />
              <Tool label="Numbers" icon={ListOrdered} active={editor.isActive('orderedList')} onPress={() => editor.chain().focus().toggleOrderedList().run()} className="sm:hidden" />
              <Tool label="Link" icon={LinkIcon} active={editor.isActive('link')} expanded={menu === 'link'} onPress={openLink} className="sm:hidden" />
              <Choice label="Font" value={fontFamily ?? ''} options={among(fontFamilies, fontFamily ?? '')} onChoose={(font) => (font ? handleSetFontFamily(font) : editor.chain().focus().unsetFontFamily().run())} className="w-32" />
              <Choice label="Text size" value={fontSize ?? ''} options={among(fontSizes, fontSize ?? '')} onChoose={(size) => (size ? handleSetFontSize(size) : chain().unsetFontSize().run())} className="w-28" />
              <div className="relative">
                <Tool label="Text colour" text="Colour" expanded={menu === 'colour'} onPress={() => toggle('colour')} />
                <Menu open={menu === 'colour'} onClose={closeMenu} className="left-0">
                  {swatches(colors, 'Text colour', (color) => editor.chain().focus().setColor(color).run(), 'Usual colour', () => editor.chain().focus().unsetColor().run())}
                </Menu>
              </div>
              <div className="relative">
                <Tool label="Highlight colour" text="Highlight" active={editor.isActive('highlight')} expanded={menu === 'highlight'} onPress={() => toggle('highlight')} />
                <Menu open={menu === 'highlight'} onClose={closeMenu} className="right-0 sm:left-0 sm:right-auto">
                  {swatches(backgroundColors, 'Highlight', (color) => editor.chain().focus().toggleHighlight({ color }).run(), 'No highlight', () => editor.chain().focus().unsetHighlight().run())}
                </Menu>
              </div>
              {line}
              {([['left', 'Align left', AlignLeft], ['center', 'Centre', AlignCenter], ['right', 'Align right', AlignRight], ['justify', 'Justify', AlignJustify]] as const).map(([align, label, icon]) => (
                <Tool key={align} label={label} icon={icon} active={editor.isActive({ textAlign: align })} onPress={() => editor.chain().focus().setTextAlign(align).run()} />
              ))}
              {line}
              <Tool label="Computer code" icon={Code} active={editor.isActive('codeBlock')} onPress={() => editor.chain().focus().toggleCodeBlock().run()} />
              <Tool label={showPreview ? 'Hide the preview' : 'Show how learners see it, beside the text'} text={showPreview ? 'Hide preview' : 'Preview'} active={showPreview} onPress={() => setShowPreview(!showPreview)} />
            </div>
          )}

          {menu === 'link' && (
            <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-gray-200 px-2 py-2">
              <input type="url" aria-label="Address of the link" placeholder="https://example.com" value={linkUrl} autoFocus onChange={(e) => setLinkUrl(e.target.value)} className={`${small} w-full sm:w-80`}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    closeMenu()
                    editor.commands.focus()
                  }
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  setLink()
                }}
              />
              <button type="button" onClick={setLink} className={apply}>Link the chosen words</button>
              {editor.isActive('link') && (
                <button type="button" onClick={() => { editor.chain().focus().extendMarkRange('link').unsetLink().run(); closeMenu() }} className="min-h-12 cursor-pointer px-2 text-base text-gray-600 underline-offset-4 hover:underline">Remove the link</button>
              )}
            </div>
          )}

          {editor.isActive('table') && (
            <div className="mt-1 flex flex-wrap items-center gap-x-1 border-t border-gray-200 pt-1">
              <span className="px-3 text-base text-gray-600">Table</span>
              <Tool label="Add a column" text="Add a column" onPress={() => editor.chain().focus().addColumnAfter().run()} />
              <Tool label="Add a row" text="Add a row" onPress={() => editor.chain().focus().addRowAfter().run()} />
              <Tool label="Delete the table" text="Delete the table" onPress={() => editor.chain().focus().deleteTable().run()} />
            </div>
          )}

          {/* Image controls (persistent attributes; only when image selected) */}
          {selectedImage && (
            <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-gray-200 px-2 py-2">
              <span className="text-base text-gray-600">Picture</span>
              <div className="flex">
                {([['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['full', 'Full width']] as const).map(([key, label]) => (
                  <Tool key={key} label={`${label} picture`} text={label} onPress={() => setImageSize(key)} />
                ))}
              </div>
              <div className="flex">
                {([['left', 'Left', AlignLeft], ['center', 'Middle', AlignCenter], ['right', 'Right', AlignRight], ['full', 'Edge to edge', AlignJustify]] as const).map(([key, label, icon]) => (
                  <Tool key={key} label={`Picture: ${label.toLowerCase()}`} icon={icon} active={editor.isActive('image', { align: key })} onPress={() => setImageAlignment(key)} />
                ))}
              </div>
              <input type="text" aria-label="Words under the picture" value={imageCaption} onChange={(e) => setImageCaption(e.target.value)} placeholder="Words under the picture" className={`${small} w-full sm:w-56`} />
              <input type="text" aria-label="What the picture shows, for people who cannot see it" value={imageAlt} onChange={(e) => setImageAlt(e.target.value)} placeholder="What it shows, for people who cannot see it" className={`${small} w-full sm:w-80`} />
              <button type="button" onClick={() => setImageMeta(imageCaption, imageAlt)} className={apply}>Use these words</button>
            </div>
          )}

          {/* CTA button controls (mirrors the image strip; only when a CTA node is selected) */}
          {selectedCta && (
            <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-gray-200 px-2 py-2">
              <span className="text-base text-gray-600">Button</span>
              <input type="text" aria-label="Words on the button" value={ctaText} onChange={(e) => setCtaText(e.target.value)} placeholder="Words on the button" className={`${small} w-full sm:w-48`} />
              <input type="url" aria-label="Where the button goes" value={ctaHref} onChange={(e) => setCtaHref(e.target.value)} placeholder="https://example.com" className={`${small} w-full sm:w-72`} />
              <button type="button" onClick={applyCta} className={apply}>Use these</button>
            </div>
          )}
        </div>
      )}

      {/* Editor/Preview Area */}
      <div className={showPreview ? 'grid divide-gray-200 max-lg:divide-y lg:grid-cols-2 lg:divide-x' : ''}>
        <EditorContent
          editor={editor}
          className="min-w-0 px-4 py-5 focus:outline-none sm:px-8 sm:py-7 [&_.ProseMirror]:mx-auto [&_.ProseMirror]:min-h-96 [&_.ProseMirror]:max-w-[44rem] [&_.ProseMirror]:outline-none"
        />

        {showPreview && (
          <div className="min-w-0 overflow-auto bg-gray-50 px-4 py-5 sm:px-8">
            <h3 className="mb-3 text-base text-gray-600">As learners see it</h3>
            <div className="lesson-content" dangerouslySetInnerHTML={{ __html: cleanLessonHtml(content) }} />
          </div>
        )}
      </div>
      <p className="px-4 pb-3 text-right text-sm text-gray-600 sm:px-8" title={`${characters.toLocaleString('en')} characters`}>
        {words.toLocaleString('en')} {words === 1 ? 'word' : 'words'}
      </p>

      {/* Slash command menu (hand-rolled, no @tiptap/suggestion / tippy) */}
      {editable && slashMenu.open && filteredSlashItems.length > 0 && (
        <div
          className="fixed z-50 max-h-72 w-72 overflow-y-auto rounded-xl border border-gray-200 bg-white p-2 shadow-sm"
          style={{ left: slashMenu.left, top: slashMenu.top }}
        >
          {filteredSlashItems.map((item, i) => {
            const Icon = item.Icon
            return (
              <button
                key={item.label}
                type="button"
                // Keep the editor focused so the caret/range stays intact.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => executeSlashItem(item)}
                onMouseEnter={() => setSlashMenu((p) => ({ ...p, index: i }))}
                className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-1 text-left ${
                  i === slashMenu.index ? 'bg-gray-100' : ''
                }`}
              >
                <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-gray-600" />
                <span className="min-w-0">
                  <span className="block truncate text-base text-gray-900">{item.label}</span>
                  <span className="block truncate text-sm text-gray-600">{item.description}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}