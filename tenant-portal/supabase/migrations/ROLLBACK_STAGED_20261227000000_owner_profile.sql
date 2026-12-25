-- Removes the function added by STAGED_20261227000000_owner_profile.sql. Roll the website back first. Saved names and phones stay.
begin;
drop function if exists public.save_my_owner_profile(text, text);
commit;
