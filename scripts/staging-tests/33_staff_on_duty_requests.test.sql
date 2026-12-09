-- STAGING ONLY. A rollback-only test of supabase/33_staff_on_duty_requests.sql:
-- run it with Apply Migration (project: staging) after 33. It acts as the
-- secretary, the shared worker and a visitor, prints what happened (yes/no
-- only: the log is public), and then undoes everything. Every line ends in
-- "ok" or "WRONG"; the last line counts the WRONGs.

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
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_sig text := to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') || '/' || gen_random_uuid() || '.png';
  wa uuid;
  sa uuid;
  sb uuid;
  gone uuid;
  r jsonb;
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
  values ('Test Secretary A 33', 'Secretary', 'Active', v_secretary, 'inherit', 0, 'test')
  returning id into sa;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Secretary B 33', 'Secretary', 'Active', v_secretary, 'inherit', 0, 'test')
  returning id into sb;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Secretary Gone 33', 'Secretary', 'Inactive', v_secretary, 'inherit', 0, 'test')
  returning id into gone;

  insert into storage.objects (bucket_id, name) values ('signatures', v_sig);

  ------------------------------------------------------------- secretary
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';

  r := public.file_request('vale', wa, v_today, 300, 'test', v_sig, 1, sb);
  ok := (select filed_by = 'Test Secretary B 33' from public.worker_requests where id = (r ->> 'id')::uuid);
  wrong := wrong + (not coalesce(ok, false))::int;
  raise notice 'SECRETARY FILES WITH B ON DUTY, FILED BY B: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', wa, v_today, 300, null, v_sig, 1, gone);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'ON DUTY IS AN INACTIVE SECRETARY: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', wa, v_today, 300, null, v_sig, 1, wa);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'ON DUTY IS A WORKER: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  -- The app version before 33 calls it without the staff on duty.
  r := public.file_request('vale', wa, v_today, 300, null, v_sig, 1);
  ok := r ? 'id'; wrong := wrong + (not ok)::int;
  raise notice 'FILED THE OLD WAY, WITHOUT STAFF ON DUTY: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  r := public.file_request('vale', wa, v_today, 300, null, v_sig);
  ok := r ? 'id'; wrong := wrong + (not ok)::int;
  raise notice 'FILED THE 32-AND-BEFORE WAY, WITHOUT PAYDAYS: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;
  execute 'reset role';

  ---------------------------------------------------------------- worker
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_worker)::text, true);
  execute 'set local role authenticated';
  begin
    perform public.file_request('vale', wa, v_today, 300, null, v_sig, 1, sa);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  execute 'reset role';
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER GIVES A STAFF ON DUTY: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  --------------------------------------------------------------- visitor
  execute 'set local role anon';
  begin
    perform public.file_request('vale', wa, v_today, 300, null, v_sig, 1, sa);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  execute 'reset role';
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'VISITOR FILES: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  raise notice 'WRONG: % (want 0)', wrong;
end;
$t$;

-- Undo everything above. (psql's closing COMMIT then finds nothing to do.)
rollback;
