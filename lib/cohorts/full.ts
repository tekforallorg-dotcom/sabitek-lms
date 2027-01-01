/** The database refused a place because the class is full: see cohort_keeps_its_seats in 20270103_classes_and_invites.sql. */
export const isClassFull = (error: { message?: string } | null | undefined) => !!error?.message?.includes('class_full')

export const CLASS_FULL = 'This class is full. Ask your teacher.'
