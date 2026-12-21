-- STAGED (NOT APPLIED until the owner approves). Apply BEFORE the matching api/vendor.js goes live: the PIN check
-- reads vendor_pin_failures.
-- A contractor link's 4-digit PIN allows 10 wrong tries; then that link is locked and the landlord sends a new one.
-- Each try is claimed in the database before the PIN is compared, so guesses sent at the same time count too.
-- A new link (new vendor_token) starts again at 0.
begin;
alter table public.maintenance_requests add column if not exists vendor_pin_failures integer not null default 0;
create or replace function public.reset_vendor_pin_failures() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.vendor_token is distinct from old.vendor_token then new.vendor_pin_failures := 0; end if;
  return new;
end $$;
revoke execute on function public.reset_vendor_pin_failures() from public, anon, authenticated;
drop trigger if exists vendor_pin_failures_reset on public.maintenance_requests;
create trigger vendor_pin_failures_reset before update of vendor_token on public.maintenance_requests
  for each row execute function public.reset_vendor_pin_failures();
commit;
