-- Last month's rent paid ahead is a liability of its own (2150), not a security deposit.
--
-- Applied to production 2026-12-19. Safe to run again: each step is skipped when it is already in place.
-- Adds account 2150 to every set of books (and to new ones) and the payment category "Last Month's Rent".
-- Like a deposit, this money is never applied to open charges on its own; it is held until the final month.
-- The functions are edited in place so the live versions, changed by later migrations, are kept.
-- A later migration that recreates any of these four functions must keep 2150.
-- Rollback: ROLLBACK_STAGED_20261219230000_prepaid_last_month_rent.sql

DO $mig$
DECLARE d text; v_fn text;
BEGIN
  -- 1. The account
  INSERT INTO gl_accounts (accounting_entity_id, code, name, type)
    SELECT id, '2150', 'Prepaid Last Month''s Rent', 'liability' FROM accounting_entities
    ON CONFLICT (accounting_entity_id, code) DO NOTHING;

  d := pg_get_functiondef('public.a3_seed_chart(uuid)'::regprocedure);
  IF position('''2150''' IN d) = 0 THEN
    IF position('(''2190'', ''Due to Modus' IN d) = 0 THEN RAISE EXCEPTION 'a3_seed_chart is not as expected'; END IF;
    EXECUTE replace(d, '(''2190'', ''Due to Modus',
      '(''2150'', ''Prepaid Last Month''''s Rent'', ''liability''),' || chr(10) || '    (''2190'', ''Due to Modus');
  END IF;

  -- 2. The category
  d := pg_get_functiondef('public.a1_payment_account(text)'::regprocedure);
  IF position('''2150''' IN d) = 0 THEN
    IF position('ELSIF c ~ ''deposit'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'a1_payment_account is not as expected'; END IF;
    EXECUTE replace(d, 'ELSIF c ~ ''deposit'' THEN',
      'ELSIF c = ''last month''''s rent'' THEN code := ''2150'';   -- held until the final month' || chr(10) || '  ELSIF c ~ ''deposit'' THEN');
  END IF;

  -- 3. Held money is never applied to open charges
  FOREACH v_fn IN ARRAY ARRAY['public.a2_unlinked_receipts()', 'public.a3_receipts(date,uuid)'] LOOP
    d := pg_get_functiondef(v_fn::regprocedure);
    IF position('''2150''' IN d) = 0 THEN
      IF position('c.credit_code <> ''2100''' IN d) = 0 THEN RAISE EXCEPTION '% is not as expected', v_fn; END IF;
      EXECUTE replace(d, 'c.credit_code <> ''2100''', 'c.credit_code NOT IN (''2100'',''2150'')');
    END IF;
  END LOOP;
END $mig$;
