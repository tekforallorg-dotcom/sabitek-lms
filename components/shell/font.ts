import { Source_Sans_3 } from 'next/font/google'

/**
 * The one typeface of the shell, a variable font, so all four weights are one
 * file. Downloaded at build time and served from this site.
 *
 * Only the latin file is preloaded. The latin-ext and vietnamese files carry
 * the letters of Nigerian names (Hausa ɓ ɗ ƙ, Yoruba and Igbo ẹ ị ọ ụ with
 * their tone marks); the browser fetches them only when such a letter is on
 * the page. Imported by the shell alone, so no other page pays for it.
 */
export const shellFont = Source_Sans_3({
  subsets: ['latin'],
  variable: '--font-shell',
  display: 'swap',
})
