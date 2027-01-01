# Pages that fit the person

Every home page and every report is put together for whoever opens it: their
role, the kind of organisation they are in, how far along they are, their
device, and what they chose themselves. This folder is that system.

**The one rule everything follows from: an AI never draws a page.** People write
the blocks. Rules put them in order, free and in under a millisecond. An AI is
asked only to understand a sentence the rules did not, and it can answer only
with a handful of small changes that are checked before they count.

> **Built and tested:** the rules, the words, saving, and two pages: the home of
> organisation admins and programme managers, with "Change this page", its menu and
> the team page; and the learner's home. **Designed, not built:** the other roles' pages, the reports, what an
> organisation sets for its people, suggestions, evening summaries. On since
> 1 January 2027 for the organisations in `platform_settings.adaptive_home`; the learner's
> home has a switch of its own, `adaptive_home_learners`, and is off until that is set. The real
> DeepSeek got 32 of 32 wishes right, in 0.7 seconds each; it is switched off all the same.

## What moves and what never does

People find things because they are where they were. Pages that rearrange
themselves slow people down unless the guess is nearly always right, so:

| Never moves | Fits the role and organisation | The person decides |
|---|---|---|
| The menu: same items, same order, five at most | Which blocks there are | Which block is first |
| The next step: always at the top | The order they start in | What is hidden or added |
| The main button: one on a page, same place | The words: learner, trainee, staff, pupil | Text size, fewer things |
| Lessons, quizzes, forms, settings, sign-in | How much is shown in the first week | Going back to the start |

1. **Nothing moves while somebody is looking.** A page changes between visits or
   because they asked, never by itself under their finger.
2. **Use alone changes nothing.** It can lead to one quiet suggestion ("You open
   {Cohorts} first. Put it at the top?"), and only when they did the same in at
   least 8 of their last 10 visits. No is remembered for good.
3. **Every change says what it did, with Undo beside it.**
4. **The same facts are always reachable.** Hiding a block never hides the page
   behind it: the menu still goes there.
5. **Neutral unless told otherwise.** Learner, cohort, programme, organisation.
   School words appear only in a school. No cartoons; pictures are a course's own cover.

## The layers

`engine/compose.ts` puts them over each other, in this order. Each one is small
and holds only what differs, so a better default still reaches everybody.

```
5  limits            1 block while there is nothing to show, 3 in week one, 4 after, 6 when busy; with what they added 8 at most, 6 on a phone
4  the person        "cohorts first", "hide my team", "bigger text"
3  the organisation  what its admin set for everybody with a role
2  the type          what an NGO, a company or a school opens on
1  the role          the blocks it has a right to, in the catalogue's order
```

Same question, same page: it is a pure function, so a page can be explained,
tested and repeated.

## The folders

```
adaptive/
  contract/types.ts        the words all of it is written in; depends on nothing
  blocks/
    catalogue.ts           every block: what it answers, for whom, which right, where
    <id>/view.tsx          how it looks: loaded, empty, loading, failed
    <id>/data.server.ts    its figures; asks for the right again
  packs/                   what differs by organisation: 14 ready-made ways of speaking, openings. And the menus
  screens/                 the pages people see, and "Change this page"
  ui/parts.tsx             the few pieces every block is made of
  home.server.ts           who is asking, and the page put together for them
  reading.server.ts        which figures an organisation's page and a learner's page are made of
  learner.server.ts        who a learner is here: their cohorts, and the organisation they give the page its words from
  ask.ts                   asking from the browser, as the person the page is about or not at all
  head-start.ts            the page's figures asked for while the guard still finds out who it is
  belongs.ts               whose an answer is: one person, one role, one organisation, or it is not shown
  engine/                  the rules. No React, no database, no AI
  ai/
    instructions/          what DeepSeek is told, in numbered files (its own README)
    gate.ts                the one door its answers come through
    ladder.ts              rules, then a saved answer, then DeepSeek, then a list
    evals/                 real wishes with the right answers
  store.server.ts          what was chosen, kept
```

Imports go one way: blocks and ai use engine and packs, those use contract.

**A new block** is a line in the catalogue and a folder. **A new role or kind of
organisation** is a line in `packs/`. Neither touches the engine, and the tests go
through every combination by themselves.

## The learner's home

The lead is one of these, the first that is true (`blocks/next_step/learner.server.ts`):
today's lesson, or what comes before it while it is locked, or the lesson itself again
when it is done; the next lesson of the course they worked in last; the first lesson of
a new one; everything finished; a cohort without courses; no course at all.

- **No button leads to a closed door.** Which lesson is open, which course waits for
  another and what counts as finished is asked of the rules the lesson page, the
  programmes and the certificates use. `tests/learner-home.test.ts` presses every button
  of every made-up learner and asks the lesson page whether it would let them in.
- **A block with nothing in it is not there**, and not offered under "Change this page"
  either (`nothing` in the context). A new answer takes the place of the week until it is opened.
- **Nobody is newly enrolled for a cohort that is over**, or that they are no longer in, and
  the page does not offer it. What somebody enrolled in before stays as open as it was.
- **Fifteen calls to the database at the most** for a cohort learner, however many courses they
  have; counted in the same test. What one rule needs is read once and given to all of them.
- **Could not be read is not none.** The block stays and says so, with "Try again".
- Checklist, daily goal, badges, points and the leaderboard are on the old page only.

## When an AI works on a block

Hand it these and nothing more: `contract/types.ts`, the block's line in the
catalogue, `docs/design-rules.md`, and one finished block as the example. It
writes inside `blocks/<id>/` only. What it writes goes through the same pull
request, tests and review as everything else. No AI writes code or layouts on
the live site.

A block is finished when it:

- answers its one question in a sentence, before any chart;
- has one button at most, named after what it does;
- is right when empty, loading, failed, and with one person or ten thousand;
- works at 360 pixels, with a keyboard, and read aloud (a chart has its table);
- moves only with transform and opacity, and not at all for who asked for less motion.

## Safety

| What could go wrong | What stops it |
|---|---|
| Somebody sees a block that is not theirs | Rights are asked in the engine, and again where the figures are read (`facts.server.ts`), for the person asking. A facilitator gets their own cohorts only |
| A saved page is tampered with | It holds ids and settings only, and is read strictly; anything else is the default page |
| A wish contains instructions for the AI | The answer can only be one of six changes to blocks they already may have. At worst the order is odd |
| One person's wish affects another | A saved answer is made from that sentence alone, and is held against the rights of whoever asks |
| Names end up with the AI or on the shelf | Who is asking is never sent. A wish with an address, a link or a long number is not sent either. The shelf keeps a fingerprint, not the sentence |
| An answer is from before somebody's role or organisation changed | There is one record of who this is, in which role and organisation, kept by `lib/auth-store.ts` from everybody who hears it of the server. Figures are held against that alone (`belongs.ts`), and leave the screen the moment it changes |
| Who somebody is cannot be settled, or not in time | All of it has one limit of thirty seconds, then the page says so, with "Try again". `belongs.ts` only finds out; a page that is still on the screen does something about it |
| An account is closed while a page is open | resolve-route says so, the record becomes nobody, and the guards see them out to where closed accounts go |
| A list comes back cut short | The database says how many rows there are beside those it sent (`allOf` in `lib/read-all.ts`). Fewer is a failed read: what is open is then not known, and never taken for open |
| A browser reads the tables | It has no rights on them; only the server does |
| DeepSeek is down, slow or over its limit | The person picks from a list. No page waits for an AI |

**DeepSeek is off** (`platform_settings.adaptive_ai`). Somebody can type a learner's
name, and no notice above a box prevents that. Until that is settled, a wish the
rules do not understand leads to the list: nothing typed leaves the site or is kept.

## What it costs

| Step | Price | Meant for |
|---|---|---|
| Opening any page | nothing | always |
| A wish the rules know | nothing | the usual ones |
| A wish anybody typed before | nothing | most of the rest |
| A new wish | three hundredths of a cent at the very most, a tenth of that in the evening | 10 a day for a learner, 20 for staff |
| A report's written summary | one request an evening for each organisation that had activity | never when somebody opens it |

What keeps it there:

- **The fixed part of a request comes first and never varies.** DeepSeek charges a
  fiftieth for a beginning it has just seen. So no dates, names or organisations in it.
- **Answers are short.** `{"changes":[{"do":"first","block":"my_cohorts"}]}`, not a page.
- **Summaries are written in the evening**, outside DeepSeek's dear hours (2 to 5
  and 7 to 11 in the morning, Nigerian time, on weekdays), and only if the figures changed.
- **A page's figures are one question to the database**, counted there: a fifth of a second for
  ten thousand learners in 250 cohorts.
- **Figures are worked out by the database, never by an AI.** It is given totals
  and words them; a number in its text that was not in what it got is refused.
- All of it goes through `lib/ai`, which sets the cost aside first and keeps the limits.

## Keeping it good

- `tests/adaptive.test.ts`: every role, organisation, stage and device, with
  random choices on top. Never a page without its next step, a block that is not
  theirs, or a half row.
- `tests/adaptive-store.test.ts`: the tables, against the live schema.
- `tests/adaptive-evals.test.ts`: the real DeepSeek, when asked to.
- Counted, without names: wishes by rules, shelf, AI and nobody; changes undone;
  suggestions accepted. A suggestion undone or refused more than one time in five is switched off.

## In what order it is built

1. This foundation, with nobody seeing a difference.
2. One page, the organisation's home, behind a switch, next to the old one.
3. The other homes, then the reports.
4. "Change this page": the list first, then the sentence.
5. What an organisation sets for its people.
6. Suggestions, once there are weeks of real use to judge them by.

## Going back

- **One person:** "Use the old page" at the bottom of the page, and "Use the new page" to return.
- **Everybody, or one organisation:** `platform_settings.adaptive_home` is `false`, `true`, or a
  list of organisation ids. `platform_settings.adaptive_home_learners` is the same for learners;
  who learns without an organisation is in no list, so only `true` is for them.
  Both work within half a minute, without a release.
- **If the new page cannot be worked out at all,** the old one opens by itself.
- **The database:** `20270107_adaptive_rollback.sql`. Only what people chose is lost.

The old pages are kept whole, in `components/institution/OldDashboard.tsx` and
`components/dashboard/OldDashboard.tsx`, until the owner says they can go.

## Taken from others, and not

The idea of a list of blocks that is all an AI may choose from is json-render's
(Apache-2.0). Its code is not used: it lets a model write the page's structure,
which is slower, costs more and goes wrong more often than one line of changes.
Nothing was installed for this folder.
