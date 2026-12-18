/**
 * Fields of an institution that only its creator and platform admins see.
 *
 * Review notes, rejection reasons, who reviewed, contact details (the contact
 * email is usually the applicant's own address) and the allowed email domains.
 * Everyone else, signed in or not, gets the public profile. Used by both the
 * institutions list and the single-institution route so the two cannot drift.
 */
export const INSTITUTION_PRIVATE_FIELDS = [
  'review_notes',
  'rejection_reason',
  'reviewed_by',
  'created_by',
  'email_domain_allowlist',
  'contact_email',
  'contact_phone',
  'address',
  'kpi_pack',
  'onboarding_pack',
  'reporting_pack',
  'required_fields_pack',
  'vertical_metadata',
  'creator',
] as const
