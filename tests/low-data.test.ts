// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { holdPictures, showPicture } from '@/lib/lessons/low-data'

const PICTURE = '<img src="https://files.example/leaf.png" alt="A leaf" class="img-left">'

describe('low-data mode', () => {
  it('holds each picture back, says what it is, and brings back exactly that one', () => {
    document.body.innerHTML = holdPictures(`<p>Words</p>${PICTURE}<img src="/b.png">`)
    expect(document.querySelectorAll('img')).toHaveLength(0)
    const [first, second] = Array.from(document.querySelectorAll('button'))
    expect([first.textContent, second.textContent]).toEqual(['Show picture: A leaf', 'Show picture'])
    expect(showPicture(first)).toBe(true)
    expect(document.body.innerHTML).toContain(PICTURE)
    expect(document.querySelectorAll('button')).toHaveLength(1)
    expect(showPicture(document.querySelector('p')!)).toBe(false)
  })

  it('does not turn a description into markup', () => {
    document.body.innerHTML = holdPictures('<img src="/a.png" alt="&lt;b onclick=x&gt;hi">')
    expect(document.querySelector('b')).toBeNull()
  })
})
