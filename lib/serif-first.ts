import { Instrument_Serif } from 'next/font/google'

/**
 * Asks for the serif together with the page that imports this, for the pages
 * people arrive at: the front page and sign-in. The others fetch it when they
 * show it (app/layout.tsx), and by then it is usually here.
 */
export const serifFirst = Instrument_Serif({ subsets: ['latin'], weight: '400', style: 'italic', display: 'swap' })
