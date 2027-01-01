// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { cleanLessonHtml } from '@/lib/lessons/clean-html'
import { videoEmbed, videoLink, webAddress } from '@/lib/lessons/video-embed'
import { previewAddress } from '@/components/viewer/LessonMedia'

const ID = 'dQw4w9WgXcQ'
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://ours.supabase.co')

/** The same HTML, whatever order its attributes and style rules are written in. */
const shape = (html: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return Array.from(box.querySelectorAll('*'), (el) => [
    el.tagName,
    ...Array.from(el.attributes, (a) => `${a.name}=${a.value.replace(/;\s*$/, '').replace(/\s/g, '')}`).sort(),
  ]).concat([[box.textContent ?? '']])
}

describe('everything the lesson editor can make is kept', () => {
  const made: Record<string, string> = {
    headings: '<h1>One</h1><h2 style="text-align: center">Two</h2><h3>Three</h3>',
    text: '<p><strong>a</strong> <em>b</em> <u>c</u> <s>d</s> <code>e</code> x<sub>2</sub> y<sup>2</sup><br>z</p>',
    colours: '<p><span style="color: #e11d48; font-size: 18px; font-family: Georgia, serif">a</span><mark data-color="#fef08a" style="background-color: #fef08a; color: inherit">b</mark></p>',
    lists: '<ul><li><p>a</p></li></ul><ol start="3"><li><p>b</p></li></ol>',
    quote: '<blockquote><p>a</p></blockquote><hr>',
    code: '<pre><code class="language-python">if a &lt; b: print("x")</code></pre>',
    link: '<p><a target="_blank" rel="noopener noreferrer" class="text-blue-500 underline hover:text-blue-600" href="https://example.com/a?b=1&amp;c=2">a</a></p>',
    picture: '<img src="https://example.com/a.webp" alt="A leaf" title="Cassava leaf" class="img-left" style="width: 50%">',
    table: '<table style="min-width: 75px"><colgroup><col style="min-width: 25px"><col style="width: 50px"></colgroup><tbody><tr><th colspan="2" rowspan="1" colwidth="100,50"><p>a</p></th></tr><tr><td colspan="1" rowspan="2"><p>b</p></td></tr></tbody></table>',
    callouts: ['info', 'tip', 'warning', 'example', 'key'].map((kind) => `<div data-callout="${kind}"><p>a</p></div>`).join(''),
    columns: '<div class="lesson-columns"><div class="lesson-column"><p>a</p></div><div class="lesson-column"><p>b</p></div></div>',
    button: '<a class="lesson-cta" href="https://example.com">Open link</a>',
    figure: '<figure class="img-full"><img src="data:image/png;base64,iVBORw0KGgo=" alt=""><figcaption>a</figcaption></figure>',
  }
  for (const [what, html] of Object.entries(made)) {
    it(what, () => expect(shape(cleanLessonHtml(html))).toEqual(shape(html)))
  }
})

describe('nothing in a lesson can run, cover the page or send something', () => {
  const box = (html: string) => {
    const div = document.createElement('div')
    div.innerHTML = cleanLessonHtml(html)
    return div
  }

  it('code is taken out and the words around it stay', () => {
    const bad = [
      '<script>alert(1)</script>', '<img src="x" onerror="alert(1)">', '<svg onload="alert(1)"><script>alert(1)</script></svg>',
      '<a href="javascript:alert(1)">a</a>', '<a href=" java\nscript:alert(1)">a</a>', '<iframe src="https://evil.example"></iframe>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>', '<object data="x"></object>', '<embed src="x">', '<base href="https://evil.example">',
      '<style>body{display:none}</style>', '<link rel="stylesheet" href="https://evil.example">', '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      '<math><mi><mglyph><style><img src=x onerror=alert(1)></style></mglyph></mi></math>', '<details open ontoggle="alert(1)">a</details>',
    ]
    for (const html of bad) {
      const clean = box(`<p>before</p>${html}<p>after</p>`)
      expect(clean.innerHTML, html).not.toMatch(/alert|evil|script|\son\w+=/i)
      expect(clean.querySelector('script, iframe, object, embed, style, link, meta, base, svg, math'), html).toBeNull()
      expect(clean.textContent, html).toMatch(/^before[^]*after$/)
    }
  })

  it('no false sign-in box: no form fields, no placing over the page, no classes of the site', () => {
    const clean = box(
      '<form action="https://evil.example"><input name="password"><button>Sign in</button></form>' +
        '<div class="fixed inset-0 z-50 bg-white img-left" style="position: fixed; top: 0; inset: 0; z-index: 99; margin-top: -900px; margin: 0 -50px; color: red">a</div>'
    )
    expect(clean.querySelector('form, input, button')).toBeNull()
    const div = clean.querySelector('div')!
    expect(div.className).toBe('img-left')
    expect(div.getAttribute('style')).toBe('color: red')
  })

  it('a style cannot fetch anything, however it is written', () => {
    for (const value of ['url(https://evil.example/x)', 'u\\72l(https://evil.example/x)', 'URL (https://evil.example)', 'image-set("https://evil.example/x" 1x)', 'var(--x)']) {
      expect(box(`<p style="background: ${value.replace(/"/g, '&quot;')}">a</p>`).querySelector('p')!.hasAttribute('style'), value).toBe(false)
    }
  })

  it("Word's own first-line indent is harmless and stays", () => {
    expect(box('<p style="margin-left: 36pt; text-indent: -18pt; mso-list: l0">a</p>').querySelector('p')!.getAttribute('style')).toBe('margin-left: 36pt; text-indent: -18pt')
  })

  it('a link that opens a new tab cannot steer this one', () => {
    expect(box('<a href="https://example.com" target="_blank" rel="opener">a</a>').querySelector('a')!.rel).toBe('noopener noreferrer')
  })

  it('nothing saved is nothing shown', () => {
    expect([cleanLessonHtml(null), cleanLessonHtml(undefined), cleanLessonHtml('')]).toEqual(['', '', ''])
  })
})

describe('a video is built from an id, never from what was saved', () => {
  it('reads every kind of YouTube link teachers paste', () => {
    for (const link of [
      `https://www.youtube.com/watch?v=${ID}`, `https://www.youtube.com/watch?app=desktop&v=${ID}&list=PL1`, `https://youtu.be/${ID}?si=abc`,
      `https://m.youtube.com/watch?v=${ID}`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}?feature=share`,
      `https://www.youtube.com/embed/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}`, `youtube.com/watch?v=${ID}`, ` https://youtu.be/${ID} `,
      `<iframe width="560" height="315" src="https://www.youtube.com/embed/${ID}?si=x" title="YouTube video player" allowfullscreen></iframe>`,
      `<iframe src='//www.youtube.com/embed/${ID}'></iframe>`,
    ]) {
      expect(videoEmbed(link), link).toEqual({
        service: 'YouTube', src: `https://www.youtube.com/embed/${ID}?autoplay=1`, page: `https://www.youtube.com/watch?v=${ID}`,
      })
    }
  })

  it('keeps where the video starts', () => {
    expect(videoEmbed(`https://youtu.be/${ID}?t=1m30s`)?.src).toContain('&start=90')
    expect(videoEmbed(`<iframe src="https://www.youtube.com/embed/${ID}?rel=0&amp;start=42"></iframe>`)?.src).toContain('&start=42')
  })

  it('reads Vimeo, and the second code of an unlisted video', () => {
    expect(videoEmbed('https://vimeo.com/76979871')?.src).toBe('https://player.vimeo.com/video/76979871?autoplay=1')
    expect(videoEmbed('https://vimeo.com/76979871/8272103f6e')?.src).toBe('https://player.vimeo.com/video/76979871?autoplay=1&h=8272103f6e')
    expect(videoEmbed('<iframe src="https://player.vimeo.com/video/76979871?h=8272103f6e&amp;badge=0"></iframe>')?.page).toBe('https://vimeo.com/76979871/8272103f6e')
  })

  it('anything else is a link to open, and what is not a web address is nothing', () => {
    for (const saved of [
      'https://drive.google.com/file/d/1/preview', `https://youtube.com.evil.example/watch?v=${ID}`, `https://evil.example/?u=youtube.com/embed/${ID}`,
      'https://www.youtube.com/embed/videoseries?list=PL1', 'https://www.youtube.com/watch?v=short', `https://www.youtube.com/watch?v=${ID}"onload="x`,
    ]) {
      expect(videoEmbed(saved), saved).toBeNull()
      expect(videoLink(saved), saved).toMatch(/^https:\/\//)
    }
    for (const saved of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', '<iframe srcdoc="x"></iframe>', 'my video', '', null]) {
      expect([saved, videoEmbed(saved), videoLink(saved)]).toEqual([saved, null, null])
    }
    expect(webAddress('java\nscript:alert(1)')).toBeNull()
  })

  it('slides are shown from Google, Microsoft or a PowerPoint file, and nowhere else', () => {
    expect(previewAddress('slides', 'https://docs.google.com/presentation/d/1/edit#slide=id.p')).toBe('https://docs.google.com/presentation/d/1/embed#slide=id.p')
    expect(previewAddress('slides', 'https://files.example/a.pptx?token=1')).toBe('https://view.officeapps.live.com/op/embed.aspx?src=https%3A%2F%2Ffiles.example%2Fa.pptx%3Ftoken%3D1')
    expect(previewAddress('slides', 'https://evil.example/?docs.google.com/presentation')).toBeNull()
    expect(previewAddress('slides', 'https://onedrive.live.com/edit.aspx?resid=1')).toBe('https://onedrive.live.com/embed?resid=1')
    for (const file of [
      'https://notoffice.com/a', 'https://forms.office.com/r/1', 'https://docs.google.com/forms/d/1/viewform', 'https://docs.google.com.evil.example/presentation/d/1/edit',
      'http://docs.google.com/presentation/d/1/edit', 'https://onedrive.live.com/redir?url=x', 'https://view.officeapps.live.com/other', 'http://files.example/a.pptx',
    ]) expect(previewAddress('slides', file), file).toBeNull()
  })

  it('a PDF is shown inside the page only from our own storage', () => {
    const ours = 'https://ours.supabase.co/storage/v1/object/public/course-materials/pdfs/a.pdf'
    expect(previewAddress('PDF', ours)).toBe(`${ours}#toolbar=1&navpanes=0&scrollbar=1&view=FitH`)
    for (const file of [
      'https://files.example/a.pdf', 'https://ours.supabase.co/storage/v1/object/public/avatars/a.pdf', 'https://ours.supabase.co.evil.example/storage/v1/object/public/a.pdf', 'http://ours.supabase.co/storage/v1/object/public/a.pdf',
      'https://evil.example/?https://ours.supabase.co/storage/v1/object/a.pdf', 'https://ours.supabase.co/functions/v1/a.pdf',
      'https://ours.supabase.co/storage/v1/object/../../../functions/v1/a.pdf', 'https://ours.supabase.co/storage/v1/object/public/a.html', 'https://ours.supabase.co@evil.example/storage/v1/object/a.pdf',
    ]) expect(previewAddress('PDF', file), file).toBeNull()
  })
})

describe('where lesson HTML is drawn', () => {
  it('it is cleaned first, in every component', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? files(`${dir}/${entry.name}`) : /\.tsx$/.test(entry.name) ? [`${dir}/${entry.name}`] : []
      )
    const raw = [...files('app'), ...files('components')].flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/dangerouslySetInnerHTML=\{\{ __html: (.+?) \}\}/g)].map((match) => `${file}: ${match[1]}`)
    )
    expect(raw.sort()).toEqual([
      // Escaped before its own tags are added.
      'app/sabibot/chat/page.tsx: formatMarkdown(message.content)',
      "components/ai/lesson-summary.tsx: cleanLessonHtml(summary.replace(/\\n/g, '<br />'))",
      'components/editor/rich-text-editor.tsx: cleanLessonHtml(content)',
      'components/viewer/LessonReader.tsx: html',
    ])
    expect(readFileSync('components/viewer/LessonReader.tsx', 'utf8')).toMatch(/const clean = cleanLessonHtml\(content\)\s+return lowData \? holdPictures\(clean\) : clean/)
  })
})
