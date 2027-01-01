-- Undo 20270107_adaptive.sql. Every page is its default again; only the choices are lost.
begin;
delete from public.platform_settings where key in ('adaptive_home', 'adaptive_ai');
drop function if exists public.organisation_home(uuid, timestamptz, uuid);
drop table if exists public.adaptive_answers;
drop table if exists public.adaptive_defaults;
drop table if exists public.adaptive_preferences;
commit;
