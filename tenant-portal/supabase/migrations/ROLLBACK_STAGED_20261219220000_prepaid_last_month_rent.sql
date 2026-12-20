-- Rollback of STAGED_20261219220000_prepaid_last_month_rent.sql.
-- Refuses while any payment still uses the category: reclassify those first, or they would stop posting.
-- Account 2150 stays if it has ledger lines (the ledger is append-only).
DO $rb$
DECLARE d text; v_fn text;
BEGIN
  IF EXISTS (SELECT 1 FROM payments WHERE lower(btrim(category)) = 'last month''s rent') THEN
    RAISE EXCEPTION 'Payments still use the category "Last Month''s Rent"; reclassify them first';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.a2_unlinked_receipts()', 'public.a3_receipts(date,uuid)'] LOOP
    d := pg_get_functiondef(v_fn::regprocedure);
    EXECUTE replace(d, 'c.credit_code NOT IN (''2100'',''2150'')', 'c.credit_code <> ''2100''');
  END LOOP;
  d := pg_get_functiondef('public.a1_payment_account(text)'::regprocedure);
  EXECUTE regexp_replace(d, 'ELSIF c = ''last month''''s rent''[^\n]*\n\s*', '');
  d := pg_get_functiondef('public.a3_seed_chart(uuid)'::regprocedure);
  EXECUTE regexp_replace(d, '\(''2150''[^\n]*\n\s*', '');
  DELETE FROM gl_accounts a WHERE a.code = '2150' AND NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id);
END $rb$;
