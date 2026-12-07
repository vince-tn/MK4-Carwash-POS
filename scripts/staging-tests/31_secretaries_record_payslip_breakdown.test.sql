-- STAGING ONLY. A rollback-only test of
-- supabase/31_secretaries_record_payslip_breakdown.sql: run it with Apply
-- Migration (project: staging) after 31. It acts as the secretary, the shared
-- worker login and a personal worker login, prints what happened (counts and
-- yes/no only: the log is public), and then undoes everything. Every line
-- ends in "ok" or "WRONG"; the last line counts the WRONGs.

do $$
begin
  if to_regclass('mk4_staging.marker') is null then
    raise exception 'Staging only. Nothing was run.';
  end if;
end $$;

do $t$
declare
  v_secretary text := (select email from public.role_logins where role = 'Secretary');
  v_worker text := (select email from public.role_logins where role = 'Worker');
  v_personal text := 'test-personal-31@mk4.test';
  v_today date := (now() at time zone 'Asia/Manila')::date;
  wa uuid;
  wp uuid;
  r jsonb;
  line jsonb;
  msg text;
  ok boolean;
  wrong int := 0;
begin
  select id into wa from public.workers
   where status = 'Active' and role = 'Worker' and lower(login_email) = lower(v_worker) order by name limit 1;

  if wa is null or v_secretary is null then
    raise exception 'Needs the secretary login and a worker on the shared login to test with.';
  end if;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Personal Worker 31', 'Worker', 'Active', v_personal, 'inherit', 0, 'test')
  returning id into wp;

  -- 1. Worker logins record no sales.
  foreach msg in array array[v_worker, v_personal] loop
    perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', msg)::text, true);
    execute 'set local role authenticated';
    begin
      perform public.create_order(jsonb_build_object('plate_number', 'TEST 31X', 'sale_credits', '[]'::jsonb,
        'services', jsonb_build_array(jsonb_build_object('category', 'Test Wash', 'price', 200, 'commission', 60,
          'credits', jsonb_build_array(jsonb_build_object('worker_id', case when msg = v_personal then wp else wa end,
            'share', 1, 'commission', 60))))));
      ok := false;
    exception when others then ok := true;
    end;
    execute 'reset role';
    wrong := wrong + (not ok)::int;
    raise notice 'A WORKER LOGIN RECORDS A SALE: refused % -- %', ok, case when ok then 'ok' else 'WRONG' end;
  end loop;

  -- 2. The secretary records for them: two washes, a package detail, an
  --    add-on had twice.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';
  perform public.create_order(jsonb_build_object('plate_number', 'TEST 31A', 'sale_credits', '[]'::jsonb,
    'services', jsonb_build_array(jsonb_build_object('category', 'Test Wash', 'size', 'Medium', 'price', 250, 'commission', 75,
      'credits', jsonb_build_array(jsonb_build_object('worker_id', wp, 'share', 1, 'commission', 75)))),
    'addons', jsonb_build_array(jsonb_build_object('name', 'Test Add-on', 'unit_price', 150, 'qty', 2, 'commission', 30,
      'credits', jsonb_build_array(jsonb_build_object('worker_id', wp, 'share', 1, 'commission', 30))))));
  perform public.create_order(jsonb_build_object('plate_number', 'TEST 31B', 'sale_credits', '[]'::jsonb,
    'services', jsonb_build_array(
      jsonb_build_object('category', 'Test Wash', 'size', 'Medium', 'price', 250, 'commission', 75,
        'credits', jsonb_build_array(jsonb_build_object('worker_id', wp, 'share', 1, 'commission', 75))),
      jsonb_build_object('category', 'Test Package', 'size', 'Medium', 'price', 1000, 'commission', 200,
        'credits', jsonb_build_array(
          jsonb_build_object('worker_id', wp, 'process', 'Interior', 'share', 0.5, 'commission', 100),
          jsonb_build_object('worker_id', wa, 'process', 'Exterior', 'share', 0.5, 'commission', 100))))));
  execute 'reset role';

  -- 3. The personal worker's week lists what they did.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_personal)::text, true);
  execute 'set local role authenticated';
  r := public.my_pay_week(v_today);
  execute 'reset role';

  select l into line from jsonb_array_elements(r -> 'lines') l where l ->> 'label' = 'Test Wash - Medium';
  ok := (line ->> 'count')::int = 2 and (line ->> 'commission')::numeric = 150;
  wrong := wrong + (not ok)::int;
  raise notice 'PAYSLIP LINE, Test Wash - Medium: % times, % commission (want 2 and 150) -- %',
    line ->> 'count', line ->> 'commission', case when ok then 'ok' else 'WRONG' end;

  select l into line from jsonb_array_elements(r -> 'lines') l where l ->> 'label' = 'Test Package - Medium';
  ok := line ->> 'process' = 'Interior' and (line ->> 'count')::int = 1 and (line ->> 'commission')::numeric = 100;
  wrong := wrong + (not ok)::int;
  raise notice 'PAYSLIP LINE, Test Package - Medium (Interior): % (want their detail only, once, 100) -- %',
    ok, case when ok then 'ok' else 'WRONG' end;

  select l into line from jsonb_array_elements(r -> 'lines') l where l ->> 'label' = 'Test Add-on';
  ok := (line ->> 'count')::int = 2 and (line ->> 'commission')::numeric = 30;
  wrong := wrong + (not ok)::int;
  raise notice 'PAYSLIP LINE, Test Add-on: counted % (want 2, its quantity) -- %', line ->> 'count', case when ok then 'ok' else 'WRONG' end;

  ok := jsonb_array_length(r -> 'lines') = 3
        and not exists (select 1 from jsonb_array_elements(r -> 'lines') l where l ->> 'process' = 'Exterior');
  wrong := wrong + (not ok)::int;
  raise notice 'ONLY THEIR OWN LINES (3, not the other worker''s Exterior): % -- %', ok, case when ok then 'ok' else 'WRONG' end;

  ok := jsonb_array_length(r -> 'days') = 7;
  wrong := wrong + (not ok)::int;
  raise notice 'THE DAYS ARE STILL THERE: % -- %', ok, case when ok then 'ok' else 'WRONG' end;

  raise notice 'WRONG: % (want 0)', wrong;
end;
$t$;

-- Undo everything above. (psql's closing COMMIT then finds nothing to do.)
rollback;
