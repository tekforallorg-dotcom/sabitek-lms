-- =============================================================================
-- Certificates: a secret in each one's own link. SabiBot: old shared answers go.
-- =============================================================================
-- RUN THIS AFTER THE NEW CODE IS LIVE, and after the last of the old code has
-- stopped answering (a few minutes). Before that, old code is still keeping
-- SabiBot answers, and would put back what step 2 takes away. The new code is
-- right without this file: until it runs, every certificate link shows initials.
-- Can be run again at any time. Undo with 20270102_privacy_rollback.sql.
--
-- 1. A certificate's number can be guessed, so the number alone no longer shows
--    the pupil's name. Its own link and QR code carry this secret as well.
--    Links shared or printed before today have no secret and show initials.
--    (Adding the column fills it for the certificates there are. That runs no
--    trigger, so the instructor names from 20270101_role_access.sql stay as they
--    are. The browser's roles have rights on the whole table, and its row rules
--    decide: the owner, the course's instructor, and platform admins.)
-- 2. Questions pupils typed to SabiBot, and the answers, were kept to be given to
--    the next one who asked the same. They can have a child's name or trouble in
--    them. The new code neither keeps nor reads any; this takes away all there
--    are, whichever version of the code kept them. The table stays, empty.
begin;
-- Waits for nobody longer than this. "lock timeout" means nothing was changed:
-- run the file again.
set local lock_timeout = '3s';

-- 1 ---------------------------------------------------------------------------
alter table public.certificates add column if not exists verify_token uuid not null default gen_random_uuid();
comment on column public.certificates.verify_token is
  'The secret in the certificate''s own link. With it the public page shows the full name, without it initials.';

-- 2 ---------------------------------------------------------------------------
delete from public.qa_cache;

commit;

-- Before running, how many answers will go:
--   select count(*) from public.qa_cache;
-- Check afterwards:
--   select count(*) = count(distinct verify_token) from public.certificates;   -> true
--   select count(*) from public.qa_cache;   -> 0, now and an hour later. If not, old code is still running.
