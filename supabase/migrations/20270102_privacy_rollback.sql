-- Undo of 20270102_privacy.sql. Certificate links shared since then keep working
-- and show initials. If it is run again later, the secrets are new ones: links
-- and QR codes printed in between keep showing initials only.
-- The answers taken away are written again as pupils ask.
begin;
set local lock_timeout = '3s';
alter table public.certificates drop column if exists verify_token;
commit;
