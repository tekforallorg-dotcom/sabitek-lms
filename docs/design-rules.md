# Sabitek design rules

These rules are what make every screen look like one product. They are
enforced by `tests/design-rules.test.ts`, which runs in CI, so a change that
breaks one fails before it can merge.

There are two sets while the product moves from one design to the next. Pages
in the new shell follow **The shell**, below. Every other page follows the
rules that come first, unchanged. A page is never half of each: move it into
the shell, then hold it to the shell's rules.

## Who this is for

Sabitek is a training platform for institutions, instructors and learners in
Africa. Many learners are on mid-range phones and slow connections. The
interface should be quick to load, easy to read, and stay out of the way of
the lesson.

## What is distinctive, and kept

- **One accent colour: the brand red** (`red-600`). It marks the primary
  action on a screen and little else.
- **The serif italic phrase in headlines** ("Prove real outcomes."). It gives
  the product the feel of a credential, which is what it issues.

## The rules

1. **No gradients.** Each surface is one flat colour, and that includes SVG
   strokes and chart fills. The only exception is a black fade over a photo
   so text on it stays readable.
2. **No blur and no glow.** Cards are white with a 1px gray border. Shadows are
   at most `shadow-sm`.
3. **Five colours.** Gray for surfaces and text, red for the brand, and green,
   amber and blue for status only (success, warning, information). Nothing
   else exists in the Tailwind theme, so a class outside it produces no CSS.
   Hex codes in charts and inline SVG come from the same five.
4. **Two font weights: 400 and 500.** Hierarchy comes from size, colour and
   space, not from boldness.
5. **Spacing on a 4px grid.** Padding, margin and gap use whole steps of the
   Tailwind scale (`1` = 4px). No `0.5`, `1.5`, `2.5` or `3.5`.
6. **Corners at most 12px** (`rounded-xl`). Pills and avatars (`rounded-full`)
   are the exception.
7. **Motion only when it tells the user something.** Loading spinners and
   skeletons are fine, and so is content fading or sliding in once. No
   bouncing, pinging, floating or zoom-on-hover. People who ask their device
   for reduced motion get none.
8. **Icons, not emojis.** Use `lucide-react`.

## Where the theme lives

- `tailwind.config.js`: the palette, the two weights and the typefaces.
- `app/globals.css`: the colour tokens (`--primary`, `--border`, ...).
- `app/layout.tsx`: the two typefaces, self-hosted at build time.
- `components/ui/*`: shared button, card, input. Prefer these to restyling an
  element by hand.

## Exceptions

- **SabiQuiz** keeps its emoji racers and the race progress bar. They are the
  game's content, not decoration.
- **Certificate artwork and social preview images** are documents, not
  interface, and use their own inline styles.
- **QR codes** are printed and photographed, so they are documents too. Their
  shapes are free (dots, hearts, stars, a robot in the middle), but they keep
  rule 1 and rule 3: flat colours from the five, dark on white. Every look is
  decoded again in `tests/qr.test.ts`; add a shape or colour there before
  offering it.

---

# The shell

The new design, "The open line". It covers `components/shell/`,
`components/instructor-home/` and the pages in `app/instructor/(shell)/`.

**The idea.** A course is a line of strokes, one for each lesson, that opens at
the place where there is work to do. Stack the lines of a course's
learners and an instructor can see where they stopped.

## The marks

| Mark | Meaning |
|---|---|
| Solid dark stroke | Lesson completed, and its quiz passed if it has one |
| Open U | Next lesson, not completed yet |
| Open U with an amber dot | Quiz tried, needs another try |
| Hairline | Not open yet |
| Red U | The one lesson the page is about |

Which mark a learner gets is decided once, in `lib/instructor-home/states.ts`,
from the same `lib/lesson-gating.ts` the lesson pages use. Every mark also says
what it means in words to a screen reader, and is never colour alone.

The register measures the course's own lessons, not access. No word on it says
that a learner is ready or that a lesson is open to them: a programme can still
keep a course closed, and only the learner's own record knows.

## The rules

1. **Red is a place, never a person.** One filled red button per view, and the
   red opening. Nothing else is red: not the menu, a count, a link or an error.
   A learner who needs another try is amber, with words.
2. **Colours come from `components/shell/tokens.module.css`** and are written
   nowhere else.
3. **One typeface, Source Sans 3, upright,** in 400, 600 and 700. No italic
   word in a heading, no small capitals over one.
4. **The page is the surface.** A table or a list sits on it directly, with
   rules between rows. No cards, no gradients, no blur. The one shadow is under
   a layer that really covers something.
5. **Words, not pictures.** Eight symbols exist, in `components/shell/icons.tsx`
   (search, bell, down, back, plus, tick, lock, close). A course, a learner or
   a setting is named, never drawn.
6. **Every destination once.** One menu entry, no repeats as a button or a tile.
7. **Only true numbers.** A figure is counted from recorded rows, says what it
   counts, and leads to them. A request that failed says so; it never shows 0.
8. **The work stays still, your place moves.** Only `transform` and `opacity`
   are animated, for 220 ms at most. Nothing moves when the page opens.
9. **Text is 13px or larger** and controls are 44px high. The two exceptions
   are the class shape's rows and a laptop's register rows (36px): everything
   they do can also be done with a full-size control.
10. **It holds at 0, 1, 45 and 400 learners, and at 1 and 55 lessons.** Look at
    it there before merging: see `scripts/preview/`.

## Looking at it without an account

```
node scripts/preview/fake-supabase.mjs     # made-up people, in memory
node scripts/preview/dev.mjs               # the app, pointed at them
node scripts/preview/shoot.mjs <folder>    # every size and data case
```

The app runs for real, with its middleware, guards and API routes, against a
database that exists only in that terminal. Nothing in `app/` knows about it,
so nothing of it can reach production.
