-- STAGING ONLY. A rollback-only test of supabase/34_secretary_vale_ca.sql: run
-- it with Apply Migration (project: staging) after 34. It acts as the admin,
-- the secretary and the shared worker, prints what happened (yes/no only:
-- the log is public), and then undoes everything. Every line ends in "ok" or
-- "WRONG"; the last line counts the WRONGs.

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
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_sig text := to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') || '/' || gen_random_uuid() || '.png';
  wa uuid;
  sa uuid;
  gone uuid;
  ad uuid;
  r jsonb;
  msg text;
  ok boolean;
  wrong int := 0;

begin
  select id into wa from public.workers
   where status = 'Active' and role = 'Worker' and lower(login_email) = lower(v_worker) order by name limit 1;
  select id into ad from public.workers
   where status = 'Active' and role = 'Admin' and lower(login_email) = lower(v_admin) limit 1;

  if wa is null or ad is null or v_secretary is null then
    raise exception 'Needs an admin, the secretary login and a worker on the shared login to test with.';
  end if;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Secretary A 34', 'Secretary', 'Active', v_secretary, 'inherit', 0, 'test')
  returning id into sa;

  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Secretary Gone 34', 'Secretary', 'Inactive', v_secretary, 'inherit', 0, 'test')
  returning id into gone;

  insert into storage.objects (bucket_id, name) values ('signatures', v_sig);

  ------------------------------------------------------------- secretary
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_secretary)::text, true);
  execute 'set local role authenticated';

  r := public.file_request('cash_advance', sa, v_today, 2000, 'test', v_sig, 4, sa);
  ok := (select worker_id = sa and worker_name = 'Test Secretary A 34' and paydays = 4
           from public.worker_requests where id = (r ->> 'id')::uuid);
  wrong := wrong + (not coalesce(ok, false))::int;
  raise notice 'SECRETARY FILES A CASH ADVANCE FOR A SECRETARY: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.review_request((r ->> 'id')::uuid, 'approved', null);
    msg := 'allowed';
  exception when others then msg := 'REFUSED';
  end;
  ok := msg = 'allowed'; wrong := wrong + (not ok)::int;
  raise notice 'SECRETARY APPROVES IT (NO ADMIN NEEDED FOR NOW): % (want allowed) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  r := public.file_request('vale', wa, v_today, 300, null, v_sig, 1, sa);
  ok := r ? 'id'; wrong := wrong + (not ok)::int;
  raise notice 'SECRETARY STILL FILES FOR A WORKER: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', gone, v_today, 300, null, v_sig, 1, sa);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'FOR AN INACTIVE SECRETARY: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  begin
    perform public.file_request('vale', ad, v_today, 300, null, v_sig, 1, sa);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'FOR AN ADMIN: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;
  execute 'reset role';

  ----------------------------------------------------------------- admin
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_admin)::text, true);
  execute 'set local role authenticated';
  r := public.file_request('vale', sa, v_today, 500, null, v_sig);
  execute 'reset role';
  ok := r ? 'id'; wrong := wrong + (not ok)::int;
  raise notice 'ADMIN FILES A VALE FOR A SECRETARY: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  ---------------------------------------------------------------- worker
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_worker)::text, true);
  execute 'set local role authenticated';
  begin
    perform public.file_request('vale', sa, v_today, 300, null, v_sig, 1);
    msg := 'ALLOWED';
  exception when others then msg := 'refused';
  end;
  execute 'reset role';
  ok := msg = 'refused'; wrong := wrong + (not ok)::int;
  raise notice 'WORKER LOGIN FILES FOR A SECRETARY: % (want refused) -- %', msg, case when ok then 'ok' else 'WRONG' end;

  raise notice 'WRONG: % (want 0)', wrong;
end;
$t$;

-- Undo everything above. (psql's closing COMMIT then finds nothing to do.)
rollback;
