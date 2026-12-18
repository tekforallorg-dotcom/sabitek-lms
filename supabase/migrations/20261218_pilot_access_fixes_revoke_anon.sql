-- Follow-up to 20261218_pilot_access_fixes.sql, applied to production the same
-- day (2026-12-18).
--
-- The three helpers that migration added were meant for signed-in requests and
-- the server only, and it revoked execute from public. Supabase also grants
-- execute on every new function in the public schema to anon directly, so the
-- schema snapshot still listed anon. They only answer yes or no for ids the
-- caller already knows, but signed-out visitors have no use for them.
--
-- To undo: grant execute on the three functions to anon.

revoke execute on function public.can_open_lesson(uuid, uuid) from anon;
revoke execute on function public.is_course_program_locked(uuid, uuid) from anon;
revoke execute on function public.can_sponsor_course(uuid, uuid, uuid) from anon;
