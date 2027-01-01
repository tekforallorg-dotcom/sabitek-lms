-- =============================================================================
-- Certificates: a secret in each one's own link. SabiBot: old shared answers go.
-- =============================================================================
-- Can be run again. Undo with 20270102_privacy_rollback.sql. Works before or
-- after the new code goes live.
--
-- 1. A certificate's number can be guessed, so the number alone no longer shows
--    the pupil's name. Its own link and QR code carry this secret as well.
--    Links shared or printed before today have no secret and show initials.
--    (Adding the column fills it for the certificates there are. That runs no
--    trigger, so the instructor names from 20270101_role_access.sql stay as they
--    are. The browser's roles have rights on the whole table, and its row rules
--    decide: the owner, the course's instructor, and platform admins.)
-- 2. Answers SabiBot kept for the next pupil could carry the first one's name.
--    The new code never finds them (their keys do not start with "v2:"); this
--    takes them away.
begin;
-- Waits for nobody longer than this. "lock timeout" means nothing was changed:
-- run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
alter table public.certificates add column if not exists verify_token uuid not null default gen_random_uuid();
comment on column public.certificates.verify_token is
  'The secret in the certificate''s own link. With it the public page shows the full name, without it initials.';

-- 2 ---------------------------------------------------------------------------
delete from public.qa_cache where question_hash not like 'v2:%';

commit;

-- Before running, how many answers will go:
--   select count(*) from public.qa_cache where question_hash not like 'v2:%';
-- Check afterwards:
--   select count(*) = count(distinct verify_token) from public.certificates;   -> true
