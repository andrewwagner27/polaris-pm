-- Undoes STAGED_20261224000000_messages_pause_and_tickets.sql. Every paused conversation gets the assistant back.
begin;
drop policy if exists "Landlord can create maintenance" on public.maintenance_requests;
drop table if exists public.ai_pauses;
commit;
