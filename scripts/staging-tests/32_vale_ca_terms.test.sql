-- STAGING ONLY. A rollback-only test of supabase/32_vale_ca_terms.sql: run it
-- with Apply Migration (project: staging) after 32. It acts as the admin,
-- secretary, shared worker, a personal worker login and a visitor, prints
-- what happened (counts and yes/no only: the log is public), and then undoes
-- everything. Every line ends in "ok" or "WRONG"; the last line counts the
-- WRONGs.

do $$
begin
  if to_regclass('mk4_staging.marker') is null then
    raise exception 'Staging only. Nothing was run.';
  end if;
end $$;

do $t$
declare
  v_admin text := (select login_email from public.workers
                    where role = 'Admin' and status = 'Active' and login_email is not null
                    order by created_at limit 1);
  v_secretary text := (select email from public.role_logins where role = 'Secretary');
  v_worker text := (select email from public.role_logins where role = 'Worker');
  v_personal text := 'test-personal-32@mk4.test';
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_monday date := (now() at time zone 'Asia/Manila')::date
                   - (extract(isodow from (now() at time zone 'Asia/Manila')::date)::integer - 1);
  v_sig text := to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') || '/' || gen_random_uuid() || '.png';
  wa uuid;
  wp uuid;
  r jsonb;
  ca uuid;
  small uuid;
  old uuid;
  n int;
  msg text;
  ok boolean;
  wrong int := 0;

begin
  select id into wa from public.workers
   where status = 'Active' and role = 'Worker' and lower(login_email) = lower(v_worker) order by name limit 1;

  if wa is null or v_admin is null or v_secretary is null then
    raise exception 'Needs an admin, the secretary login and a worker on the shared login to test with.';
  end if;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Personal Worker 32', 'Worker', 'Active', v_personal, 'inherit', 0, 'test')
  returning id into wp;

  insert into storage.objects (bucket_id, name) values ('signatures', v_sig);

  -- The terms as they come: up to ₱500 in one payday, else at least 10%.
  update public.pay_terms set full_pay_max = 500, min_percent = 10 where id;

  ------------------------------------------------------------------ terms
  ok := public.max_paydays(500) = 1 and public.max_paydays(500.01) = 10
        and public.max_paydays(2000) = 10 and public.max_paydays(10000) = 10;
  wrong := wrong + (not ok)::int;
  raise notice 'MOST PAYDAYS: ₱500 one, above it ten: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';
  update public.pay_terms set min_percent = 50 where id;
  get diagnostics n = row_count;
  execute 'reset role';
  ok := n = 0; wrong := wrong + (not ok)::int;
  raise notice 'SECRETARY CHANGES THE TERMS: % rows (want 0) -- %', n, case when ok then 'ok' else 'WRONG' end;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_worker)::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.pay_terms;
  execute 'reset role';
  ok := n = 1; wrong := wrong + (not ok)::int;
  raise notice 'WORKER READS THE TERMS: % (want true) -- %', n = 1, case when ok then 'ok' else 'WRONG' end;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_admin)::text, true);
  execute 'set local role authenticated';
  update public.pay_terms set min_percent = 25 where id;
  get diagnostics n = row_count;
  execute 'reset role';
  ok := n = 1 and public.max_paydays(2000) = 4
        and (select updated_by is not null and updated_by <> 'Default' from public.pay_terms where id);
  wrong := wrong + (not ok)::int;
  raise notice 'ADMIN SETS 25%%: ₱2,000 over at most 4, stamped: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;
  update public.pay_terms set full_pay_max = 500, min_percent = 10 where id;

  --------------------------------------------------------------- filing
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_worker)::text, true);
  execute 'set local role authenticated';

  r := public.file_request('cash_advance', wa, v_today, 2000, 'test', v_sig, 10);
  ok := r ? 'id'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER FILES ₱2,000 OVER 10 PAYDAYS: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('cash_advance', wa, v_today, 2000, null, v_sig, 11);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER FILES ₱2,000 OVER 11 PAYDAYS: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', wa, v_today, 500, null, v_sig, 2);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER FILES ₱500 OVER 2 PAYDAYS: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', wa, v_today, 300, null, v_sig, 0);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER FILES OVER 0 PAYDAYS: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  -- The app version before 32 calls it without paydays.
  r := public.file_request('vale', wa, v_today, 300, null, v_sig);
  old := (r ->> 'id')::uuid;
  execute 'reset role';
  select paydays into n from public.worker_requests where id = old;
  ok := n = 1; wrong := wrong + (not ok)::int;
  raise notice 'FILED THE OLD WAY: one payday % (want true) -- %', n = 1, case when ok then 'ok' else 'WRONG' end;

  --------------------------------------------------- approving and skips
  -- The secretary files two for the personal worker, two weeks back.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';

  r := public.file_request('cash_advance', wp, v_monday - 14, 2000, 'test', v_sig, 2);
  ca := (r ->> 'id')::uuid;
  r := public.file_request('vale', wp, v_monday - 14, 400, 'test', v_sig);
  small := (r ->> 'id')::uuid;

  begin
    perform public.skip_payday(ca, v_today, true);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'SKIP A PAYDAY ON A PENDING FORM: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.review_request(ca, 'approved', null, 11);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'APPROVE ₱2,000 OVER 11 PAYDAYS: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  perform public.review_request(ca, 'approved', null, 4);
  perform public.review_request(small, 'approved', null);
  execute 'reset role';
  select count(*) into n from public.worker_requests
   where (id = ca and paydays = 4 and status = 'approved') or (id = small and paydays = 1 and status = 'approved');
  ok := n = 2; wrong := wrong + (not ok)::int;
  raise notice 'APPROVED: ₱2,000 OVER 4, ₱400 OVER 1 (OLD WAY): % (want true) -- %', n = 2, case when ok then 'ok' else 'WRONG' end;

  execute 'set local role authenticated';
  begin
    perform public.skip_payday(ca, v_monday - 21, true);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'SKIP A WEEK BEFORE THE FORM: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  -- Last week skipped (any day in it names the week); this week skipped and
  -- brought back.
  perform public.skip_payday(ca, v_monday - 5, true);
  perform public.skip_payday(ca, v_monday - 5, true);
  perform public.skip_payday(ca, v_today, true);
  perform public.skip_payday(ca, v_today, false);
  select count(*) into n from public.request_skips where request_id = ca;
  ok := n = 1 and exists (select 1 from public.request_skips where request_id = ca and week_start = v_monday - 7);
  execute 'reset role';
  wrong := wrong + (not ok)::int;
  raise notice 'SECRETARY SKIPS LAST WEEK, AND THIS WEEK THEN BRINGS IT BACK: one skip % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_worker)::text, true);
  execute 'set local role authenticated';
  begin
    perform public.skip_payday(ca, v_today, true);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  select count(*) into n from public.request_skips;
  execute 'reset role';
  ok := msg = 'refused' and n = 0; wrong := wrong + (not ok)::int;
  raise notice 'WORKER SKIPS A PAYDAY OR READS SKIPS: % / % rows (want refused / 0) -- %', msg, n, case when ok then 'ok' else 'WRONG' end;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';
  begin
    insert into public.request_skips (request_id, week_start) values (ca, v_monday);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  execute 'reset role';
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'SECRETARY WRITES A SKIP STRAIGHT TO THE TABLE: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  ------------------------------------------------- the worker's own view
  -- Two weeks back: payday 1; last week: skipped; this week: payday 2.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_personal)::text, true);
  execute 'set local role authenticated';
  r := public.my_pay_week(v_today);
  ok := exists (
          select 1 from jsonb_array_elements(r -> 'requests') e
           where (e ->> 'id')::uuid = ca and (e ->> 'paydays')::int = 4
             and e -> 'skips' = to_jsonb(array[v_monday - 7])
        )
        and not exists (
          select 1 from jsonb_array_elements(r -> 'requests') e where (e ->> 'id')::uuid = small
        );
  wrong := wrong + (not ok)::int;
  raise notice 'MY_PAY_WEEK: THE ₱2,000 STILL BEING PAID, WITH ITS SKIP; NOT THE ₱400 PAID OFF: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  select count(*) into n from public.my_requests() m where m.id = ca and m.paydays = 4 and array_length(m.skips, 1) = 1;
  execute 'reset role';
  ok := n = 1; wrong := wrong + (not ok)::int;
  raise notice 'MY_REQUESTS WITH PAYDAYS AND SKIPS: % (want true) -- %', n = 1, case when ok then 'ok' else 'WRONG' end;

  execute 'set local role anon';
  begin
    perform public.skip_payday(ca, v_today, true);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  execute 'reset role';
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'VISITOR SKIPS A PAYDAY: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  raise notice 'WRONG: % (want 0)', wrong;
end;
$t$;

-- Undo everything above. (psql's closing COMMIT then finds nothing to do.)
rollback;
