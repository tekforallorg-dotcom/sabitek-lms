/** A drawn cover for a course that has no picture of its own, by what its title is about. */
const SUBJECTS: [RegExp, string][] = [
  [/\b(ai|artificial intelligence|machine learning|chatgpt|prompt\w*|robot\w*|nlp)\b/i, 'ai'],
  [/\b(math\w*|fraction\w*|number\w*|algebra|geometry|arithmetic|statistics|accounting)\b/i, 'maths'],
  [/\b(computer\w*|digital|ict|coding|programming|web|cyber\w*|data|excel|internet)\b/i, 'computer'],
  [/\b(science|biology|chemistry|physics|health|hygiene|washing|agric\w*|environment\w*)\b/i, 'science'],
  [/\b(english|reading|writing|literacy|literature|language\w*|hausa|yoruba|igbo|french)\b/i, 'reading'],
]

export const coverFor = (title: string): string =>
  `/illustrations/cover-${SUBJECTS.find(([words]) => words.test(title))?.[1] ?? 'general'}.webp`
