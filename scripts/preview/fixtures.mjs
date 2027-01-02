/**
 * Made-up instructors, courses and learners for looking at the instructor
 * pages on a developer's machine. Everything here is invented and the same on
 * every run. Used by fake-supabase.mjs; never part of the app or its build.
 */

const uuid = (kind, n) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`

/** Small seeded generator, so screenshots can be compared between runs. */
function seeded(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FIRST = ['Ọlámidé', 'Chidị', 'Àmínà', 'Ẹ̀gbọ́n', 'Aisha', 'Daniel', 'Fatima', 'Hassan', 'Ifeanyi', 'Kabiru', 'Ngozi', 'Musa', 'Blessing', 'Tunde', 'Zainab', 'Emeka', 'Ruth', 'Sadiq', 'Uchenna', 'Halima', 'Bitrus', 'Oyindamola', 'Grace', 'Yakubu', 'Ebiere', 'Ɗanladi']
const LAST = ['Adéyẹmí', 'Ọkáfọ̀r', 'Ibrahim', 'Bello', 'Eze', 'Yusuf', 'Okonkwo', 'Gyang', 'Suleiman', 'Edet', 'Nwosu', 'Akpan', 'Lawal', 'James', 'Danjuma', 'Obi', 'Emmanuel', 'Abubakar', 'Tarfa']
const nameOf = (i) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7 + Math.floor(i / FIRST.length) * 3) % LAST.length]}`

const FRACTIONS = [
  ['Understanding fractions', ['Equal parts', 'What a fraction means', 'Who gets more bread?', 'Fractions on a number line']],
  ['Using fractions', ['Sharing equally', 'Adding like fractions', 'Measuring ingredients', 'Fractions at the market']],
]
const NLP_TITLE = 'Natural Language Processing (NLP) - How AI Understands Human Language'
const NLP = [
  ['Foundations', ['What is language to a computer?', 'Tokenisation: how sentences are broken into the pieces a model can count', 'Stop words and stemming', 'Bag of words', 'Meaning as numbers: word embeddings']],
  ['Working with text', ['Finding names and places', 'Sentiment', 'Classifying messages', 'Translation between English, Hausa, Yoruba and Igbo']],
  ['Language models', ['Predicting the next word', 'Attention, explained slowly', 'Prompting', 'What these systems get wrong']],
]
const modulesOf = (moduleCount, lessonCount, noun) =>
  Array.from({ length: moduleCount }, (_, m) => {
    const from = Math.round((m * lessonCount) / moduleCount)
    const to = Math.round(((m + 1) * lessonCount) / moduleCount)
    return [`${noun} ${m + 1}`, Array.from({ length: to - from }, (_, i) => `${noun} ${m + 1}, part ${i + 1}`)]
  })

export function buildWorld() {
  const db = {
    users: [], institutions: [], institution_members: [], courses: [], modules: [], lessons: [], quizzes: [],
    course_enrollments: [], user_progress: [], quiz_attempts: [], lesson_questions: [], notifications: [],
    cohorts: [], cohort_facilitators: [], cohort_today: [], cohort_today_opens: [], lesson_notes: [], study_streaks: [], cohort_members: [], programs: [], program_courses: [], course_purchases: [], certificates: [],
  }
  let nextId = 1
  const id = (kind) => uuid(kind, nextId++)
  const day = 86_400_000
  const now = Date.now()
  const ago = (days) => new Date(now - days * day).toISOString()
  const people = Array.from({ length: 460 }, (_, i) => {
    const person = { id: uuid(9, i + 1), full_name: nameOf(i), role: 'learner', is_super_admin: false, status: 'active' }
    db.users.push(person)
    return person
  })
  db.institutions.push({ id: uuid(5, 1), type: 'school', terminology_pack: { learner: 'Pupil', learner_plural: 'Pupils' }, name: 'Unity Model School', status: 'approved' })

  function course({ instructor, title, modules, learners = 0, stops, status = 'published', org = false, seed = 1, createdDaysAgo = 60, quizEvery = 1, loose = 0 }) {
    const random = seeded(seed)
    const row = {
      id: id(1), title, slug: `course-${nextId}`, status, instructor_id: instructor, created_at: ago(createdDaysAgo),
      institution_id: org ? uuid(5, 1) : null,
    }
    db.courses.push(row)
    const lessons = []
    modules.forEach(([name, titles], m) => {
      const mod = { id: id(2), course_id: row.id, title: name, order_index: m }
      db.modules.push(mod)
      titles.forEach((lessonTitle, i) => {
        const lesson = { id: id(3), course_id: row.id, title: lessonTitle, slug: `lesson-${nextId}`, lesson_order: i, module_id: m < modules.length - loose ? mod.id : null }
        db.lessons.push(lesson)
        lessons.push(lesson)
        if (lessons.length % quizEvery === 0) {
          db.quizzes.push({
            id: id(4), lesson_id: lesson.id, pass_percentage: 70, created_at: row.created_at, updated_at: row.created_at,
            questions: Array.from({ length: 5 }, (_, q) => ({ id: `q${q}`, question: ['Which fraction is greater?', 'How many equal parts make a quarter?', 'Amina takes half a loaf. What fraction is left?', 'Which of these two slices is smaller, if both loaves are the same size?', 'What does the bottom number tell you?'][q] })),
          })
        }
      })
    })
    const attempt = (user, lesson, passed, at) =>
      db.quiz_attempts.push({
        id: id(6), user_id: user, lesson_id: lesson.id, course_id: row.id, passed, score_percentage: passed ? (random() < 0.4 ? 100 : 80) : random() < 0.5 ? 60 : 40,
        created_at: at, answers: Array.from({ length: 5 }, (_, q) => ({ question_id: `q${q}`, is_correct: passed ? q !== 3 || random() < 0.4 : random() < 0.45 - (q === 3 ? 0.3 : 0) })),
      })
    for (let i = 0; i < learners; i++) {
      const user = people[i].id
      db.course_enrollments.push({ id: id(7), course_id: row.id, user_id: user, enrolled_at: ago(i % 9 === 0 ? 2 : 40) })
      const { done, retry } = stops(i, random, lessons.length)
      lessons.slice(0, done).forEach((lesson, l) => {
        const at = ago(Math.max(0.05, 30 - (l * 28) / lessons.length - random() * 3))
        const hasQuiz = db.quizzes.some((q) => q.lesson_id === lesson.id)
        if (hasQuiz && random() < 0.25) attempt(user, lesson, false, at)
        if (hasQuiz) attempt(user, lesson, true, at)
        db.user_progress.push({ id: id(8), user_id: user, lesson_id: lesson.id, course_id: row.id, completed_at: at })
      })
      if (retry && done < lessons.length) attempt(user, lessons[done], false, ago(1 + random()))
    }
    return { row, lessons }
  }
  const instructor = (key, extra = {}) => {
    const user = { id: uuid(8, nextId++), full_name: 'Mariam Bello', role: 'instructor', is_super_admin: false, status: 'active', email: `${key}@preview.test`, ...extra }
    db.users.push(user)
    people_by_key[key] = user
    return user.id
  }
  const people_by_key = {}

  // 45 pupils who stop at lesson 3, as on the concept board: 29 / 6 / 4 / 6.
  const board = (i) => {
    if (i < 8) return { done: 8 }
    if (i < 29) return { done: 3 + ((i * 3) % 5), retry: i % 7 === 0 }
    if (i < 35) return { done: 2, retry: true }
    if (i < 39) return { done: 2 }
    return { done: i % 2 }
  }
  const spread = (i, random, n) => ({ done: Math.min(n, Math.floor(random() ** 0.8 * (n + 2))), retry: random() < 0.25 })

  const c45 = instructor('class45')
  course({ instructor: c45, title: 'Fractions in everyday life', modules: FRACTIONS, learners: 45, stops: board, org: true, seed: 3 })
  course({ instructor: c45, title: NLP_TITLE, modules: NLP, learners: 13, stops: spread, seed: 5, createdDaysAgo: 90 })
  course({ instructor: c45, title: 'Basic science', modules: modulesOf(2, 6, 'Living things'), status: 'draft', createdDaysAgo: 12 })
  course({ instructor: c45, title: 'Basic science', modules: modulesOf(2, 5, 'Matter'), createdDaysAgo: 200 })
  // A picture on an address the site does not load from: the drawn cover stands in.
  Object.assign(db.courses[1], { cover_image_url: 'https://pictures.example.test/not-ours.png' })
  db.notifications.push(
    { id: id(10), user_id: c45, type: 'cohort', title: '12 pupils joined JSS 1B', body: 'They can start Fractions in everyday life.', href: '/instructor', read_at: null, created_at: ago(0.1) },
    { id: id(10), user_id: c45, type: 'system', title: 'Your course was published', body: null, href: '/instructor/courses', read_at: ago(3), created_at: ago(4) }
  )

  course({ instructor: instructor('nlp13', { full_name: 'Ọlámidé Adéyẹmí-Ọkáfọ̀r' }), title: NLP_TITLE, modules: NLP, learners: 13, stops: spread, seed: 11, loose: 1 })
  course({ instructor: instructor('one'), title: 'Hand washing', modules: [['Start', ['Why we wash our hands']]], learners: 1, stops: () => ({ done: 0 }) })
  course({ instructor: instructor('big400'), title: 'Computer studies for JSS 2', modules: modulesOf(5, 24, 'Unit'), learners: 400, stops: (i, r, n) => (r() < 0.22 ? { done: 14, retry: r() < 0.5 } : spread(i, r, n)), seed: 21 })
  course({ instructor: instructor('long55'), title: 'English language, first year', modules: modulesOf(8, 55, 'Module'), learners: 45, stops: spread, seed: 8 })
  course({ instructor: instructor('empty'), title: 'Fractions in everyday life', modules: FRACTIONS })
  course({ instructor: instructor('draft'), title: NLP_TITLE, modules: NLP.slice(0, 1), status: 'draft' })
  course({ instructor: instructor('blank'), title: 'Basic science', modules: [], status: 'draft' })
  instructor('none')
  course({ instructor: instructor('finished'), title: 'Hand washing', modules: [['Start', ['Why we wash our hands', 'When to wash', 'How to wash']]], learners: 13, stops: () => ({ done: 3 }) })
  // Three questions each. The second and third are for pictures that answer one.
  for (const [n, who] of ['questions', 'sending', 'overtaken', 'early', 'late', 'leaving', 'going', 'lost'].entries()) {
    const asked = course({ instructor: instructor(who), title: 'Fractions in everyday life', modules: FRACTIONS, learners: 13, stops: spread, seed: 2 })
  ;['Is a half always bigger than a third?', 'Why do both loaves have to be the same size?', 'Can a fraction be more than 1?'].forEach((question, i) =>
    db.lesson_questions.push({ id: id(11), course_id: asked.row.id, lesson_id: asked.lessons[i].id, user_id: people[i].id, question, answer: null, answered_at: null, created_at: ago(i + 0.2 + n / 100) })
  )
  }
  // An inbox with more than one page of each kind.
  const busy = course({ instructor: instructor('inbox'), title: 'Fractions in everyday life', modules: FRACTIONS, learners: 45, stops: board, seed: 4 })
  course({ instructor: people_by_key.inbox.id, title: NLP_TITLE, modules: NLP, learners: 5, stops: spread, seed: 6 })
  const WORDS = ['Is a half always bigger than a third?', 'Why do both loaves have to be the same size?', 'Can a fraction be more than 1?', 'My phone does not show the picture of the loaves. Is there another way to see it, or can I do the quiz without it? I have tried two times and it is still loading.', 'What is the difference between a quarter and 25 percent?']
  for (let i = 0; i < 75; i++) {
    const answered = i >= 45
    db.lesson_questions.push({
      id: id(11), course_id: busy.row.id, lesson_id: busy.lessons[i % 8].id, user_id: people[i % 45].id, question: WORDS[i % WORDS.length], created_at: ago(20 - i / 5),
      answer: answered ? 'Yes. Draw two loaves of the same length, cut one in two and the other in three, and compare one piece of each.' : null, answered_at: answered ? ago(1 + (i - 45) / 10) : null,
    })
  }

  // One learner, eight lessons done, then quizzes added to the first three.
  const later = course({ instructor: instructor('gaps'), title: 'Computer studies', modules: modulesOf(1, 5, 'Part'), learners: 3, stops: (i) => ({ done: i === 2 ? 1 : 5 }), quizEvery: 99 })
  later.lessons.slice(0, 3).forEach((lesson) =>
    db.quizzes.push({ id: id(4), lesson_id: lesson.id, pass_percentage: 70, created_at: ago(1), updated_at: ago(1), questions: [{ id: 'q0', question: 'What is a file?' }] })
  )
  // The second learner has since passed all three, so finished then and not before.
  later.lessons.slice(0, 3).forEach((lesson, i) =>
    db.quiz_attempts.push({ id: id(6), user_id: people[1].id, lesson_id: lesson.id, course_id: later.row.id, passed: true, score_percentage: 100, created_at: ago(0.5 - i / 10), answers: [{ question_id: 'q0', is_correct: true }] })
  )

  for (const status of ['unpublished', 'archived']) {
    course({ instructor: instructor(status), title: 'Hand washing', modules: [['Start', ['Why we wash our hands', 'When to wash']]], learners: 3, stops: () => ({ done: 2 }), status })
  }

  // A course reached through a programme, behind one that is not finished.
  const first = course({ instructor: instructor('programme'), title: 'Reading with care', modules: [['Start', ['Slow reading']]] })
  const second = course({ instructor: people_by_key.programme.id, title: 'Writing with care', modules: [['Start', ['A first sentence', 'A paragraph']]], learners: 2, stops: () => ({ done: 0 }) })
  Object.assign(second.row, { is_free: false, price: 5000 })
  db.programs.push({ id: uuid(13, 1), name: 'English', institution_id: uuid(5, 1) })
  db.cohorts.push({ id: uuid(14, 1), name: 'JSS 1B', program_id: uuid(13, 1), status: 'active' })
  db.cohort_members.push({ id: uuid(15, 1), cohort_id: uuid(14, 1), user_id: people[0].id, status: 'active' })
  ;[first, second].forEach(({ row }, position) =>
    db.program_courses.push({ id: uuid(16, position + 1), program_id: uuid(13, 1), course_id: row.id, position, is_required: true, unlock_rules: null })
  )

  course({ instructor: instructor('failing'), title: 'Fractions in everyday life', modules: FRACTIONS, learners: 13, stops: spread })
  course({ instructor: instructor('halfway'), title: 'Fractions in everyday life', modules: FRACTIONS, learners: 13, stops: spread, createdDaysAgo: 1 })
  course({ instructor: people_by_key.halfway.id, title: 'Basic science', modules: modulesOf(1, 4, 'Part'), learners: 5, stops: spread })
  course({ instructor: instructor('slow'), title: 'Fractions in everyday life', modules: FRACTIONS, learners: 13, stops: spread })
  const dean = instructor('dean', { full_name: 'Bola Adeniran' })
  db.institution_members.push({ id: id(12), user_id: dean, institution_id: uuid(5, 1), role: 'institution_admin', status: 'active' })
  course({ instructor: dean, title: 'School rules', modules: [['Start', ['Being on time', 'Looking after books']]], learners: 3, stops: spread, org: true })

  // 400 people, one of them alone at lesson 5, and nobody at lesson 6.
  course({ instructor: instructor('alone'), title: 'Computer studies for JSS 2', modules: FRACTIONS, learners: 400, stops: (i) => ({ done: i === 0 ? 4 : i < 150 ? 8 : i < 330 ? 2 : i % 2, retry: i % 5 === 0 }), seed: 13 })

  instructor('suspended')
  course({ instructor: people_by_key.suspended.id, title: 'Basic science', modules: modulesOf(1, 3, 'Part'), learners: 3, stops: spread })
  people_by_key.suspended.status = 'suspended'

  // One school's people, each with one job, and its two classes: see
  // tests/role-access.test.ts. "writer" teaches there; "outsider" teaches at
  // another school; "leaver" was taken off the class.
  const school = uuid(5, 2), other = uuid(5, 3)
  for (const [where, name] of [[school, 'Hilltop College'], [other, 'Riverside College']]) {
    db.institutions.push({ id: where, type: 'school', terminology_pack: null, name, slug: name.split(' ')[0].toLowerCase(), status: 'approved', contact_email: 'office@preview.test', contact_phone: '0800', review_notes: 'Ours only', created_by: null })
  }
  const joins = (key, where, role, extra = {}) => {
    const user = instructor(key, { role: role === 'instructor' ? 'instructor' : 'learner', full_name: `${key[0].toUpperCase()}${key.slice(1)} Ade`, ...extra })
    db.institution_members.push({ id: id(12), user_id: user, institution_id: where, role, status: 'active', created_at: ago(5) })
    return user
  }
  joins('principal', school, 'institution_admin')
  joins('manager', school, 'program_manager')
  joins('facilitator', school, 'facilitator')
  joins('viewer', school, 'viewer')
  joins('outsider', other, 'instructor')
  joins('gonestaff', school, 'facilitator', { status: 'suspended' })
  const ours = course({ instructor: joins('writer', school, 'instructor'), title: 'Our own biology', modules: FRACTIONS, learners: 0 })
  const unfinished = course({ instructor: people_by_key.writer.id, title: 'Biology, second term', modules: FRACTIONS, status: 'draft' })
  for (const { row } of [ours, unfinished]) row.institution_id = school
  const shared = db.courses.find((row) => row.title === 'Basic science' && row.status === 'published')
  db.programs.push({ id: uuid(13, 2), name: 'Science', institution_id: school, status: 'active', visibility: 'private', created_at: ago(9) })
  ;[ours.row, unfinished.row, shared].forEach((row, position) =>
    db.program_courses.push({ id: uuid(16, 10 + position), program_id: uuid(13, 2), course_id: row.id, position, is_required: true, unlock_rules: null }))
  db.cohorts.push(
    { id: uuid(14, 2), name: 'SS 1A', slug: 'ss-1a', program_id: uuid(13, 2), status: 'active', enrollment_mode: 'open', access_code: 'SECRET1', created_at: ago(8) },
    { id: uuid(14, 3), name: 'SS 1B', slug: 'ss-1b', program_id: uuid(13, 2), status: 'draft', enrollment_mode: 'open', access_code: 'SECRET2', created_at: ago(7) },
  )
  // Runs SS 1A, and not SS 1B.
  db.cohort_facilitators.push({ cohort_id: uuid(14, 2), user_id: people_by_key.facilitator.id, added_by: people_by_key.manager.id, created_at: ago(5) })
  const learner = (key, extra) => instructor(key, { role: 'learner', full_name: `${key[0].toUpperCase()}${key.slice(1)} Musa`, created_at: ago(90), ...extra })
  const inClass = (user, status) => {
    db.cohort_members.push({ id: id(15), cohort_id: uuid(14, 2), user_id: user, status, created_at: ago(6), joined_at: ago(6) })
    db.course_enrollments.push({ id: id(7), course_id: ours.row.id, user_id: user, enrolled_at: ago(6) })
  }
  inClass(learner('classmate'), 'active')
  inClass(learner('leaver'), 'removed')
  db.cohort_members.push({ id: id(15), cohort_id: uuid(14, 2), user_id: learner('waiting'), status: 'pending_approval', created_at: ago(1), applied_at: ago(1) })
  learner('oldsolo', { created_at: '2026-03-01T00:00:00Z' })
  learner('newsolo', { created_at: '2027-02-01T00:00:00Z' })

  // A training centre on the new home page (docs: adaptive/README.md): one cohort
  // going well, one with people waiting, and one to come that nobody runs.
  const centre = uuid(5, 9)
  instructor('trainer', { full_name: 'Trainer Obi' })
  db.institutions.push({ id: centre, type: 'training_center', terminology_pack: null, name: 'Lagos Digital Skills Centre', slug: 'lagos-skills', status: 'approved' })
  // And one that has just been approved: nothing made yet.
  const newCentre = uuid(5, 77)
  db.institutions.push({ id: newCentre, type: 'training_center', terminology_pack: null, name: 'Kaduna Skills Hub', slug: 'kaduna-skills', status: 'approved' })
  db.platform_settings = [{ key: 'adaptive_home', value: [centre, newCentre], is_public: false }]
  Object.assign(db, { class_accounts: [], adaptive_preferences: [], adaptive_defaults: [], adaptive_answers: [], institution_invites: [] })
  for (const [key, role, full_name] of [['organiser', 'institution_admin', 'Ngozi Okafor'], ['coordinator', 'program_manager', 'Tunde Bello'], ['runner', 'facilitator', 'Amina Sule']])
    db.institution_members.push({ id: id(12), user_id: instructor(key, { role: 'learner', full_name }), institution_id: centre, role, status: 'active', created_at: ago(40) })
  db.institution_members.push({ id: id(12), user_id: instructor('starter', { role: 'learner', full_name: 'Halima Yusuf' }), institution_id: newCentre, role: 'institution_admin', status: 'active', created_at: ago(1) })
  db.institution_invites.push({ id: id(24), institution_id: centre, role: 'facilitator', email: 'new@preview.test', token: 'made-up', status: 'ACTIVE', expires_at: null, use_count: 0, max_uses: 1, created_at: ago(1) })
  for (const [n, name, programme, places, learned, asked] of [[3, 'Cohort 3', 'AI for Work', 40, 30, 0], [4, 'Cohort 4', 'Digital Marketing Basics', 40, 22, 6], [5, 'Cohort 5', 'Data Basics', 40, 0, 0]]) {
    const { row, lessons } = course({ instructor: people_by_key.trainer.id, title: programme, modules: modulesOf(2, 6, 'Part') })
    const program = uuid(13, 30 + n), cohort = uuid(14, 30 + n)
    db.programs.push({ id: program, name: programme, institution_id: centre, status: 'active', visibility: 'private', created_at: ago(30), start_date: ago(20).slice(0, 10), end_date: ago(-60).slice(0, 10) })
    db.program_courses.push({ id: uuid(16, 30 + n), program_id: program, course_id: row.id, position: 0, is_required: true, unlock_rules: null })
    db.cohorts.push({ id: cohort, name, slug: `cohort-${n}`, program_id: program, status: 'active', enrollment_mode: 'approval_required', created_at: ago(30), start_date: ago(n === 5 ? -12 : 40 - n).slice(0, 10), end_date: null })
    if (n !== 5) db.cohort_facilitators.push({ cohort_id: cohort, user_id: people_by_key.runner.id, added_by: people_by_key.organiser.id, created_at: ago(5) })
    for (let i = 0; i < places + asked; i++) {
      const user = people[(n - 3) * 50 + 200 + i].id
      const waits = i >= places
      db.cohort_members.push({ id: id(15), cohort_id: cohort, user_id: user, status: waits ? 'pending_approval' : 'active', created_at: ago(waits ? 3 - i % 3 : 20), joined_at: waits ? null : ago(20), applied_at: waits ? ago(3 - i % 3) : null })
      if (i < learned) db.user_progress.push({ id: id(8), user_id: user, lesson_id: lessons[i % 6].id, course_id: row.id, completed_at: ago(1 + i % 5) })
    }
  }

  // ── Learners on the new home page (adaptive/README.md): each in another situation ──
  db.platform_settings.push({ key: 'adaptive_home_learners', value: true, is_public: false })
  {
    const AI = [
      ['First steps', ['What Is Artificial Intelligence?', 'A Short History of AI', 'AI in Our Daily Lives - Everyday Examples of AI', 'What AI Can and Cannot Do']],
      ['How it works', ['Understanding Data - The Fuel of AI', 'How Machines Learn from Examples', 'Training and Testing', 'When a Model Gets It Wrong', 'Talking to AI: Writing a Good Prompt']],
      ['Using it well', ['AI at Work', 'Checking What AI Tells You', 'Privacy and Your Data', 'Where to Go from Here']],
    ]
    const MARKETING = [['Start', ['What Marketing Is For', 'Writing Posts with AI', 'Planning a Week of Posts']]]
    const ESSENTIALS = [['Start', ['Meet the Tools', 'Everyday Tasks', 'Working Safely', 'Ideas to Try', 'Your Own Plan']]]
    const teacher = people_by_key.trainer.id
    // Of the same name as the one above, and another: that one's own home stays as it is drawn.
    const theirs = uuid(5, 10)
    db.institutions.push({ id: theirs, type: 'training_center', terminology_pack: null, name: 'Lagos Digital Skills Centre', slug: 'lagos-skills-2', status: 'approved' })
    const set = ({ row, lessons }, more) => {
      Object.assign(row, { cover_image_url: '/made-up-cover.jpg', ...more })
      lessons.forEach((lesson, i) => Object.assign(lesson, { duration_minutes: [5, 9, 18, 6, 7][i % 5] }))
      return { row, lessons }
    }
    // Free, for anybody; and the centre's own, which only its cohorts open and in its order.
    const open = [['AI for Beginners: Understanding Artificial Intelligence', AI], ['Digital Marketing with AI', MARKETING], ['Google AI Essentials', ESSENTIALS]]
      .map(([title, modules]) => set(course({ instructor: teacher, title, modules, quizEvery: 99 }), {}))
    const owned = [['AI for Beginners', AI], ['Digital Marketing with AI', MARKETING], ['Google AI Essentials', ESSENTIALS]]
      .map(([title, modules], i) => set(course({ instructor: teacher, title, modules, quizEvery: i === 0 ? 2 : 99 }), { institution_id: theirs, is_free: false, price: 5000 }))
    const programs = [['Digital Skills programme', owned], ['Evening programme', [owned[2]]], ['Spring programme', []]].map(([name, courses], n) => {
      const program = uuid(13, 50 + n)
      db.programs.push({ id: program, name, institution_id: theirs, status: 'active', visibility: 'private', created_at: ago(40) })
      courses.forEach(({ row }, position) => db.program_courses.push({ id: uuid(16, 500 + n * 10 + position), program_id: program, course_id: row.id, position, is_required: true, unlock_rules: null }))
      return program
    })
    const cohort = (n, name, program) => {
      db.cohorts.push({ id: uuid(14, n), name, slug: `learners-${n}`, program_id: program, status: 'active', enrollment_mode: 'open', created_at: ago(40), start_date: ago(30).slice(0, 10), end_date: null })
      return uuid(14, n)
    }
    const morning = cohort(50, 'Morning group', programs[0]), later = cohort(51, 'Afternoon group', programs[0]), evening = cohort(52, 'Evening group', programs[1]), spring = cohort(53, 'Spring group', programs[2])
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(now))
    for (const [where, lesson] of [[morning, owned[0].lessons[2]], [evening, owned[2].lessons[0]]])
      db.cohort_today.push({ id: id(17), cohort_id: where, day: today, lesson_id: lesson.id, course_id: lesson.course_id })

    const person = (key, full_name, more = {}) => instructor(key, { role: 'learner', full_name, created_at: ago(90), ...more })
    const joins = (user, where, status = 'active') =>
      db.cohort_members.push({ id: id(15), cohort_id: where, user_id: user, status, created_at: ago(20), joined_at: status === 'active' ? ago(20) : null, applied_at: ago(21) })
    /** `done` lessons, one a day up to today; the quiz of each passed, but for the last when it is left. */
    const learns = (user, { row, lessons }, done, { quizLeft = false, upTo = 0.01 } = {}) => {
      db.course_enrollments.push({ id: id(7), course_id: row.id, user_id: user, enrolled_at: ago(20), progress_percentage: 0 })
      lessons.slice(0, done).forEach((lesson, i) => {
        const at = ago(upTo + done - 1 - i)
        db.user_progress.push({ id: id(8), user_id: user, lesson_id: lesson.id, course_id: row.id, completed_at: at })
        const quiz = db.quizzes.find((one) => one.lesson_id === lesson.id)
        if (quiz && !(quizLeft && i === done - 1)) db.quiz_attempts.push({ id: id(6), user_id: user, lesson_id: lesson.id, course_id: row.id, passed: true, score_percentage: 100, created_at: at, answers: quiz.questions.map((q) => ({ question_id: q.id, is_correct: true })) })
      })
    }
    const certificate = (user, { row }, number) =>
      db.certificates.push({ id: id(21), user_id: user, course_id: row.id, kind: 'course', program_id: null, certificate_number: number, grade_percentage: 90, issued_at: '2026-12-12T09:00:00Z', completion_date: '2026-12-12', revoked_at: null, instructor_name: 'Trainer Obi', verify_token: uuid(25, nextId) })

    // On their own: part way, nothing yet, and one who came after the library was closed to newcomers.
    const amina = person('amina', 'Amina Yusuf')
    learns(amina, open[0], 4)
    learns(amina, open[1], 0)
    certificate(amina, open[2], 'SABITEK-MADE-UP-1')
    person('tunde', 'Tunde Ajayi')
    person('zara', 'Zara Idris', { created_at: '2027-02-01T00:00:00Z' })
    const bisi = person('bisi', 'Bisi Alade')
    learns(bisi, open[1], 3)
    learns(bisi, open[2], 5)
    certificate(bisi, open[1], 'SABITEK-MADE-UP-2')
    // In a cohort with a lesson for today: open, done, and behind an earlier lesson or its quiz.
    const musa = person('musa', 'Musa Bello', { email: 'musa.bello@lagos-skills.class.sabitek.app' })
    joins(musa, morning)
    db.cohort_members.at(-1).sponsorship = 'institution_sponsored'
    learns(musa, owned[0], 2)
    const femi = person('femi', 'Femi Okoro')
    joins(femi, morning)
    learns(femi, owned[0], 3)
    joins(person('kola', 'Kola Eze'), morning)
    const gozi = person('gozi', 'Gozi Umeh')
    joins(gozi, morning)
    learns(gozi, owned[0], 2, { quizLeft: true })
    const both = person('both', 'Lola Danjuma')
    joins(both, morning)
    joins(both, evening)
    learns(both, owned[0], 2)
    // In a cohort without one: nobody has chosen a lesson, no course yet, and not let in yet.
    joins(person('sade', 'Sade Balogun'), later)
    joins(person('ife', 'Ife Nnamdi'), spring)
    joins(person('hauwa', 'Hauwa Sani'), later, 'pending_approval')
    const dayo = person('dayo', 'Dayo Martins')
    joins(dayo, later)
    learns(dayo, owned[0], 5)
    db.lesson_questions.push({ id: id(11), course_id: owned[0].row.id, lesson_id: owned[0].lessons[4].id, user_id: dayo, question: 'Is a photo also data?', answer: 'Yes. A computer keeps a photo as many small numbers, one for the colour of each point.', answered_at: ago(0.5), answered_by: teacher, created_at: ago(1) })
    db.notifications.push({ id: id(10), user_id: dayo, type: 'system', title: 'Your instructor answered your question', body: null, href: `/courses/${owned[0].row.slug}/lessons/${owned[0].lessons[4].slug}`, read_at: null, created_at: ago(0.5) })
  }

  // Platform admins: one as it should be, one whose account was suspended, and
  // one whose own record the browser can read only once (see fake-supabase.mjs).
  instructor('boss', { role: 'learner', is_super_admin: true })
  instructor('bosssuspended', { role: 'learner', is_super_admin: true, status: 'suspended' })
  instructor('bossteacher', { is_super_admin: true, status: 'suspended' })
  instructor('bossonce', { role: 'learner', is_super_admin: true })
  // Suspended by walk.mjs while signed in.
  instructor('bosslater', { role: 'learner', is_super_admin: true })
  instructor('pupil', { role: 'learner' })
  // Runs a school and teaches nothing: the instructor's pages are closed to this one.
  db.institution_members.push({ id: id(12), user_id: instructor('head', { role: 'learner', full_name: 'Joy Okoro' }), institution_id: uuid(5, 1), role: 'institution_admin', status: 'active' })

  // Never seen on any page: a deleted pupil who had finished and asked a
  // question, and the instructor trying the course out.
  const gone = { id: uuid(9, 9001), full_name: 'Deleted Pupil', role: 'learner', is_super_admin: false, status: 'soft_deleted' }
  db.users.push(gone)
  const fractions = db.courses[0]
  const itsLessons = db.lessons.filter((lesson) => lesson.course_id === fractions.id)
  for (const user of [gone.id, c45]) {
    db.course_enrollments.push({ id: id(7), course_id: fractions.id, user_id: user, enrolled_at: ago(0.01) })
    db.lesson_questions.push({ id: id(11), course_id: fractions.id, lesson_id: itsLessons[0].id, user_id: user, question: 'Not for the inbox', answer: null, answered_at: null, created_at: ago(0.01) })
    for (const lesson of itsLessons) {
      db.quiz_attempts.push({ id: id(6), user_id: user, lesson_id: lesson.id, course_id: fractions.id, passed: false, score_percentage: 0, created_at: ago(0.01), answers: [{ question_id: 'q0', is_correct: false }] })
      db.user_progress.push({ id: id(8), user_id: user, lesson_id: lesson.id, course_id: fractions.id, completed_at: ago(0.01) })
    }
  }

  {
  // --- Instructor home, questions and course results (redesign/instructor) ---
  // Nothing waiting; somebody with two courses in use; a course of three people;
  // and one whose quizzes were saved again yesterday, after most tries.
  const going = (i) => ({ done: 1 + (i % 4) })
  course({ instructor: instructor('steady', { full_name: 'Tunde Bello' }), title: 'Digital Marketing Basics', modules: modulesOf(2, 6, 'Part'), learners: 24, stops: going, seed: 31 })
  course({ instructor: instructor('pair', { full_name: 'Tunde Bello' }), title: 'Digital Marketing Basics', modules: modulesOf(2, 6, 'Part'), learners: 24, stops: going, seed: 31 })
  course({ instructor: people_by_key.pair.id, title: 'Data Basics', modules: modulesOf(1, 4, 'Part'), learners: 9, stops: going, seed: 32 })
  course({ instructor: instructor('few', { full_name: 'Tunde Bello' }), title: 'Data Basics', modules: modulesOf(1, 4, 'Part'), learners: 3, stops: going, seed: 33 })
  const edited = course({ instructor: instructor('edited', { full_name: 'Tunde Bello' }), title: 'Data Basics', modules: modulesOf(1, 4, 'Part'), learners: 30, stops: going, seed: 34 })
  for (const quiz of db.quizzes) if (edited.lessons.some((lesson) => lesson.id === quiz.lesson_id)) quiz.updated_at = ago(1)
  // An instructor of a training organisation, for the pictures: once with learners who
  // need help ("academy"), and once with questions waiting ("academyasked").
  const academy = uuid(5, 20)
  // A learner without an email address, whose messages are in the bell only.
  const reader = instructor('academylearner', { role: 'learner', full_name: 'Bola Adewale', email: 'bola.adewale@abuja-academy.class.sabitek.app' })
  const told = (hours, type, title, body, href, read) => db.notifications.push({ id: id(10), user_id: reader, type, title, body, href, read_at: read ? ago(hours / 24) : null, created_at: ago(hours / 24) })
  told(1, 'announcement', 'Announcement: AI for Beginners', 'Dear all,\n\nWe meet online on Monday at 10 in the morning, not at 9.\n\nBefore we meet:\n1. Finish lesson 3, “Asking a good question”.\n2. Write down one thing at work that you would like to do faster.\n3. Bring an email you had to write this week. Take out any names and figures first.\n\nIf the quiz in lesson 3 gives you trouble, look at question 4 again. Most of us missed it the first time.\n\nSee you on Monday.\nAmara', '/dashboard', false)
  told(20, 'system', 'Your instructor answered your question', 'On "Checking what it tells you"', '/courses', false)
  told(50, 'announcement', 'Announcement: Digital Marketing with AI', 'The recording of Thursday is in lesson 2.', '/dashboard', true)
  for (let n = 0; n < 16; n++) told(80 + n * 30, 'completion', `You finished lesson ${16 - n}`, null, '/dashboard', true)
  db.institutions.push({ id: academy, type: 'training_center', terminology_pack: null, name: 'Abuja Digital Academy', slug: 'abuja-academy', status: 'approved' })
  const AI = [
    ['Getting to know AI', ['What AI is, and what it is not', 'Where you already use it', 'Asking a good question']],
    ['Using AI at work', ['Writing emails and reports', 'Checking what it tells you', 'Keeping customer details private']],
  ]
  const MARKETING = [['Your customers', ['Who you are selling to', 'What they search for']], ['Content with AI', ['Posts for a week in an hour', 'Pictures and captions', 'What worked last month']]]
  const asks = ['What should you do with a figure an AI tool gives you?', 'Which of these tasks suits an AI tool best?', 'What makes a question to an AI tool clear?', 'Which of these should you never paste into an AI tool?', 'Why can two answers to one question differ?']
  for (const who of ['academy', 'academyasked']) {
    const id_ = instructor(who, { full_name: 'Amara Nwosu' })
    db.institution_members.push({ id: id(12), user_id: id_, institution_id: academy, role: 'instructor', status: 'active', created_at: ago(40) })
    const stop = (i) => (i < 11 ? { done: 6 } : i < 24 ? { done: 3 + (i % 3) } : i < 31 ? { done: 2, retry: true } : i < 33 ? { done: 4, retry: true } : { done: i % 3 })
    const made = [
      course({ instructor: id_, title: 'AI for Beginners', modules: AI, learners: 42, stops: stop, seed: 41 }),
      course({ instructor: id_, title: 'Digital Marketing with AI', modules: MARKETING, learners: 28, stops: going, seed: 42, createdDaysAgo: 80 }),
      course({ instructor: id_, title: 'Data Basics', modules: modulesOf(1, 4, 'Part'), status: 'draft', createdDaysAgo: 6 }),
    ]
    for (const { row, lessons } of made) {
      row.institution_id = academy
      for (const quiz of db.quizzes) if (lessons.some((lesson) => lesson.id === quiz.lesson_id)) quiz.questions.forEach((question, i) => { question.question = asks[i] })
      // They joined over the last two months, and not all on two days.
      db.course_enrollments.filter((one) => one.course_id === row.id).forEach((one, i) => { one.enrolled_at = ago(3 + ((i * i) % 62)) })
    }
    if (who === 'academyasked') {
      ;[['Can I use these tools on my phone?', 1], ['My manager asks where a figure came from. What do I say?', 4], ['Is it safe to paste a customer’s message into it?', 5]].forEach(([question, at], i) =>
        db.lesson_questions.push({ id: id(11), course_id: made[0].row.id, lesson_id: made[0].lessons[at].id, user_id: people[i + 3].id, question, answer: null, answered_at: null, created_at: ago(i + 0.2) }))
    }
  }
  }
  {
  // The course and lesson pages in each of their states (redesign/lessons-and-quizzes).
  // "at3" has done three of its thirteen lessons, "at13" all of them, and "guide"
  // teaches it. "behind" is enrolled in a course after one that is not finished.
  const guide = instructor('guide', { full_name: 'Ọlámidé Adéyẹmí' })
  const guided = course({ instructor: guide, title: 'Working with language AI', modules: NLP, quizEvery: 99 })
  Object.assign(guided.row, { is_free: true, description: 'How a computer reads a sentence, what it makes of the words, and where it goes wrong. For people who use these tools at work and want to know what they can trust.' })
  const files = `http://127.0.0.1:${process.env.PREVIEW_DB_PORT || 54399}/storage/v1/object/public/course-materials`
  const READING = '<h2>Words become numbers</h2><p>A computer does not read. It counts. Before it can do anything with a sentence, the sentence has to be cut into pieces, and each piece has to be given a number.</p><p>Take <strong>“The market opens at seven.”</strong> You see a place, a time and a habit. The computer sees five pieces and a full stop.</p><h2>Why the order matters</h2><p>“The dog chased the goat” and “The goat chased the dog” have the same pieces. Only the order tells them apart, so the order is kept too.</p><ul><li>Each piece has its number.</li><li>Each number has its place.</li><li>Meaning comes from both.</li></ul><blockquote><p>A model that loses the order loses the story.</p></blockquote><h2>Try it yourself</h2><p>Write a sentence of six words. Move one word. Does it still say the same thing?</p><table><tbody><tr><th>Sentence</th><th>Pieces</th></tr><tr><td>Good morning</td><td>2</td></tr><tr><td>Where is the bus stop?</td><td>6</td></tr></tbody></table>'
  const FIVE = [
    ['What does a computer do first with a sentence?', ['It looks the sentence up in a dictionary', 'It cuts the sentence into pieces', 'It translates the sentence into English'], 1],
    ['Why is the order of the pieces kept?', ['To save space', 'Because the same pieces in another order can mean something else, as in “The dog chased the goat” and “The goat chased the dog”', 'It is not kept'], 1],
    ['What does each piece get?', ['A number', 'A colour', 'A picture'], 0],
    ['Which of these has two pieces?', ['Good morning', 'Where is the bus stop?'], 0],
    ['What happens when the order is lost?', ['Nothing', 'The story is lost'], 1],
  ].map(([question, options, correct_answer], q) => ({ id: `q${q}`, question, options, correct_answer, explanation: q === 1 ? 'The order is what tells the two sentences apart.' : null }))
  const asks = (lesson) => db.quizzes.push({ id: id(4), lesson_id: lesson.id, title: 'Check what you remember', pass_percentage: 70, time_limit_minutes: 10, created_at: ago(50), updated_at: ago(50), questions: FIVE })
  guided.lessons.forEach((lesson, i) => Object.assign(lesson, { content_type: 'text', content: READING, duration_minutes: 5 + i }))
  // One long lesson, and one that nobody has written yet.
  guided.lessons[7].content = ['How a message is sorted', 'What the machine looks for', 'When it is unsure', 'Checking its work', 'Words it has never seen'].map((heading) => `<h2>${heading}</h2>${'<p>A message comes in and the machine has to choose a box for it. It looks at each piece, asks how often that piece was in each box before, and adds the answers up. The box with the most behind it is chosen. Most of the time that is right, and some of the time it is not.</p>'.repeat(4)}`).join('')
  guided.lessons[8].content = '<p></p>'
  Object.assign(guided.lessons[1], { content_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
  Object.assign(guided.lessons[2], { content_type: 'pdf', pdf_url: `${files}/a.pdf` })
  Object.assign(guided.lessons[3], { title: NLP_TITLE })
  Object.assign(guided.lessons[4], { content_type: 'quiz', title: 'Foundations: quiz', content: '' })
  Object.assign(guided.lessons[5], { content_type: 'powerpoint', powerpoint_url: `${files}/a.pptx` })
  Object.assign(guided.lessons[6], { content_type: 'video', video_url: `${files}/a.mp4` })
  for (const at of [3, 4, 12]) asks(guided.lessons[at])
  const tries = (user, lesson, passed, days) => db.quiz_attempts.push({ id: id(6), user_id: user, lesson_id: lesson.id, course_id: guided.row.id, passed, score_percentage: passed ? 80 : 60, created_at: ago(days), answers: [] })
  for (const done of [0, 1, 2, 3, 4, 5, 6, 12, 13]) {
    const user = instructor(`at${done}`, { role: 'learner', full_name: 'Amina Yusuf', created_at: ago(90) })
    db.course_enrollments.push({ id: id(7), course_id: guided.row.id, user_id: user, enrolled_at: ago(20) })
    guided.lessons.slice(0, done).forEach((lesson, i) => {
      db.user_progress.push({ id: id(8), user_id: user, lesson_id: lesson.id, course_id: guided.row.id, completed_at: ago(15 - i) })
      if ([3, 4, 12].includes(i)) tries(user, lesson, true, 15 - i)
    })
    if (done === 4) tries(user, guided.lessons[4], false, 1)
  }
  // "lateQuiz" had done everything and has the certificate, and then a quiz was added.
  const lateQuiz = instructor('lateQuiz', { role: 'learner', full_name: 'Amina Yusuf', created_at: ago(90) })
  db.course_enrollments.push({ id: id(7), course_id: guided.row.id, user_id: lateQuiz, enrolled_at: ago(20) })
  guided.lessons.forEach((lesson, i) => {
    db.user_progress.push({ id: id(8), user_id: lateQuiz, lesson_id: lesson.id, course_id: guided.row.id, completed_at: ago(15 - i) })
    if (i === 4 || i === 12) tries(lateQuiz, lesson, true, 15 - i)
  })
  // A paid course: "ended" was taken off the cohort that gave it, and "graduate"
  // finished with a cohort that is over, and may still go on.
  db.cohorts.push({ id: uuid(14, 9), name: 'JSS 1A, last year', program_id: uuid(13, 1), status: 'completed' })
  for (const [key, cohort, status] of [['ended', uuid(14, 1), 'removed'], ['graduate', uuid(14, 9), 'completed']]) {
    const user = instructor(key, { role: 'learner', full_name: 'Amina Yusuf', created_at: ago(90) })
    db.cohort_members.push({ id: id(15), cohort_id: cohort, user_id: user, status, created_at: ago(50), joined_at: ago(50) })
    db.course_enrollments.push({ id: id(7), course_id: second.row.id, user_id: user, enrolled_at: ago(50) })
  }
  const behind = instructor('behind', { role: 'learner', full_name: 'Amina Yusuf', created_at: ago(90) })
  db.cohort_members.push({ id: id(15), cohort_id: uuid(14, 1), user_id: behind, status: 'active', created_at: ago(5), joined_at: ago(5) })
  db.course_enrollments.push({ id: id(7), course_id: second.row.id, user_id: behind, enrolled_at: ago(5) })
  }
  {
  // The course builder: a course being written, one that is ready, one that
  // learners have already, and a second person to edit with in two tabs.
  const TEXT = '<h2>What is data?</h2><p>Data is what you write down about something, so that you can look at it later. The price of rice each Saturday is data. So is the number of people who came to a meeting.</p><p>One number on its own says little. A row of them, kept the same way each time, can answer a question.</p><ul><li><p>What do we want to know?</p></li><li><p>What can we count or measure?</p></li><li><p>Who will write it down, and when?</p></li></ul><p>In this lesson you choose one question from your own work and write down the first five numbers.</p>'
  const written = (key, title, status) => {
    const { row, lessons } = course({
      instructor: instructor(key, { full_name: 'Amaka Obi' }), title, status, quizEvery: 99,
      modules: [['Getting started', ['Understanding data', 'Asking a good question', 'Writing it down']], ['Looking at what you have', ['Putting numbers in order', 'A chart on paper', 'What the chart does not say']]],
    })
    Object.assign(row, { slug: `using-data-${key}`, description: 'Use the numbers you already have at work: collect them, put them in order, and show somebody else what they say.', category: 'Data Science & Analytics', difficulty_level: 'beginner', is_free: true, price: 0 })
    lessons.forEach((lesson, i) => Object.assign(lesson, { content: TEXT, content_type: 'text', lesson_order: (i + 1) * 10, duration_minutes: 10, updated_at: '2026-12-20T09:00:00.000Z' }))
    Object.assign(lessons[4], { content: '', content_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=made-up' })
    const questions = [
      ['Which of these is data?', ['The price of rice each Saturday', 'A good idea', 'A promise', 'A song'], 0, 'It is written down the same way each time, so it can be compared.'],
      ['What makes a row of numbers useful?', ['They are large', 'They are kept the same way each time', 'They are in red', 'There is only one'], 1, ''],
      ['What comes first?', ['The chart', 'The report', 'The question', 'The meeting'], 2, 'Without a question you do not know what to count.'],
    ].map(([question, options, correct_answer, explanation], n) => ({ id: `w${n}`, question, options, correct_answer, explanation }))
    const quiz = (lesson, of) => db.quizzes.push({ id: id(4), lesson_id: lesson.id, title: `${lesson.title}: quiz`, pass_percentage: 70, time_limit_minutes: null, questions: of, created_at: row.created_at, updated_at: '2026-12-20T09:00:00.000Z' })
    quiz(lessons[0], questions)
    const last = { id: id(3), course_id: row.id, title: 'Looking at what you have: quiz', slug: `lesson-${nextId}`, lesson_order: 70, module_id: lessons[3].module_id, content: '', content_type: 'quiz', updated_at: '2026-12-20T09:00:00.000Z' }
    db.lessons.push(last)
    return { row, lessons, last, fill: () => quiz(last, questions) }
  }
  written('builder', 'Using data at work', 'draft')
  written('builderready', 'Using data at work', 'draft').fill()
  written('builderlive', 'Using data at work', 'published').fill()
  }

  return { db, people: people_by_key }
}
