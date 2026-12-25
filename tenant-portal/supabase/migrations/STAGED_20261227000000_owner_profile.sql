-- STAGED (NOT APPLIED until the owner approves). Rollback: ROLLBACK_STAGED_20261227000000_owner_profile.sql
-- Release 4 (F-42). Lets the owner save their own name and phone in Settings, which until now said "Saved" and saved
-- nothing. The e-mail is left out on purpose: rent is routed to the owner whose e-mail matches the property.
begin;
create or replace function public.save_my_owner_profile(p_name text, p_phone text) returns table(name text, email text, phone text)
language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or not is_landlord() then raise exception 'only the owner can change this' using errcode = '42501'; end if;
  if nullif(trim(p_name), '') is null or length(p_name) > 120 then raise exception 'Enter your name (up to 120 characters).' using errcode = '22023'; end if;
  if nullif(trim(p_phone), '') is not null and (length(regexp_replace(p_phone, '\D', '', 'g')) not between 10 and 15 or length(p_phone) > 30) then raise exception 'Enter a valid phone number.' using errcode = '22023'; end if;
  return query update landlords l set name = trim(p_name), phone = nullif(trim(p_phone), '') where l.auth_user_id = auth.uid() returning l.name::text, l.email::text, l.phone::text;
  if not found then raise exception 'owner record not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.save_my_owner_profile(text, text) from public, anon;
grant execute on function public.save_my_owner_profile(text, text) to authenticated;
commit;
