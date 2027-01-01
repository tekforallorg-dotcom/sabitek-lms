# What DeepSeek is told

These files ARE the instructions. They are joined in the order of their numbers
and sent word for word, so a change here is a change of behaviour: run
`npx vitest run tests/adaptive` after one, with ADAPTIVE_EVALS=1 and a DeepSeek key
to ask the real model as well.

| Part | File | Changes | Price |
|---|---|---|---|
| 1 | `10-who-you-are.md` | almost never | cached, 1/50 |
| 2 | `20-what-you-may-do.md` | with a new kind of change | cached |
| 3 | `30-how-to-answer.md` | almost never | cached |
| 4 | `40-examples.md` | when it gets something wrong | cached |
| 5 | the blocks of this page for this role | with the catalogue | cached, once for each role |
| 6 | the wish | every time | full price |

The order is the saving: DeepSeek charges a fiftieth for the beginning of a
request it has seen before, and only for an unbroken beginning. So what is the
same for everybody comes first, what is the same for a role next, and what
somebody typed last. Never put a date, a name or an organisation above part 6.

What is never here: names, addresses, figures about people, or anything a person
may not see. The blocks listed are already only the ones they have a right to.
