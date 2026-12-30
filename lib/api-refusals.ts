/**
 * Two ways the server says 403, told apart by a code in the answer's body. The
 * browser does different things about them, and message texts are for people:
 * they change.
 *
 *   ACCOUNT_CLOSED  the person: nothing of theirs may stay on screen
 *   COURSE_REFUSED  one course: its records go, the rest is still theirs
 *
 * Shared by the routes, the pages and the tests.
 */
export const ACCOUNT_CLOSED = 'account_closed'
export const COURSE_REFUSED = 'course_refused'
/** With a 409: somebody has already answered this question. */
export const ALREADY_ANSWERED = 'already_answered'
