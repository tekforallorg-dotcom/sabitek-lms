-- Undo 20270107_adaptive.sql. Every page is its default again; only the choices are lost.
begin;
drop table if exists public.adaptive_answers;
drop table if exists public.adaptive_defaults;
drop table if exists public.adaptive_preferences;
commit;
