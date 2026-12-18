-- STAGED (NOT APPLIED until the owner approves): rent can be paid up to 10 days before it is due.
-- a2_pay_rent_internal counted only charges due today or earlier, so January rent could not be paid in December.
-- Only the rent figures look ahead. Other charges, past-due amounts and late fees still go by today's date.
-- It edits the live definition in place, so the lease rule added by STAGED_20261208000000 is kept.
-- Rollback: run the same block with the two replacements reversed.
BEGIN;
DO $$
DECLARE d text := replace(pg_get_functiondef('public.a2_pay_rent_internal(uuid)'::regprocedure), E'\r', ''); n text;
BEGIN
  IF d LIKE '%v_today + 10%' THEN RAISE EXCEPTION 'Already applied'; END IF;
  -- Rent lines: the one read that ends at the date filter (the other read goes on with "AND o.cat <> 'rent'").
  n := regexp_replace(d,
    'FROM a2_open_charges_internal\(v_today, p_tenant\) o(\s+WHERE o\.open_cents > 0 AND o\.due_date <= )v_today;',
    'FROM a2_open_charges_internal(v_today + 10, p_tenant) o\1v_today + 10;');
  IF n = d THEN RAISE EXCEPTION 'a2_pay_rent_internal differs from the reviewed version (rent lines)'; END IF;
  d := n;
  -- Credit still waiting: an early payment counts as applied to the upcoming rent, not as a spare credit.
  n := regexp_replace(d, 'FROM a2_applications\(v_today, p_tenant\) a(\s+WHERE a\.charge_id IS NULL)', 'FROM a2_applications(v_today + 10, p_tenant) a\1');
  IF n = d THEN RAISE EXCEPTION 'a2_pay_rent_internal differs from the reviewed version (waiting credit)'; END IF;
  EXECUTE n;
END $$;
COMMIT;
