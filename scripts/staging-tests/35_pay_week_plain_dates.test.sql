-- STAGING ONLY. A rollback-only test of supabase/35_pay_week_plain_dates.sql:
-- run it with Apply Migration (project: staging) after 35. It acts as a
-- worker on a login of their own, prints what happened (yes/no only: the log
-- is public), and then undoes everything. Every line ends in "ok" or
-- "WRONG"; the last line counts the WRONGs.

do $$
begin
  if to_regclass('mk4_staging.marker') is null then
    raise exception 'Staging only. Nothing was run.';
  end if;
end $$;

do $t$
declare
  v_personal text := 'test-personal-35@mk4.test';
  v_saturday date := date '2026-12-05';
  wp uuid;
  r jsonb;
  n int;
  ok boolean;
  wrong int := 0;

begin
  insert into public.workers (name, role, status, login_email, commission_mode, commission_value, notes)
  values ('Test Personal Worker 35', 'Worker', 'Active', v_personal, 'inherit', 0, 'test')
  returning id into wp;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'email', v_personal)::text, true);
  execute 'set local role authenticated';
  r := public.my_pay_week(v_saturday);
  execute 'reset role';

  select count(*) into n
    from jsonb_array_elements(r -> 'days') d
   where d ->> 'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  ok := n = 7; wrong := wrong + (not ok)::int;
  raise notice 'ALL 7 DAYS ARE PLAIN DATES, NO TIME: % of 7 -- %', n, case when ok then 'ok' else 'WRONG' end;

  ok := (r -> 'days' -> 0 ->> 'date') = '2026-11-30'
        and (r -> 'days' -> 5 ->> 'date') = '2026-12-05'
        and (r -> 'days' -> 6 ->> 'date') = '2026-12-06';
  wrong := wrong + (not ok)::int;
  raise notice 'MONDAY TO SUNDAY, SATURDAY IS THE 6TH: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  ok := (r ->> 'start') = '2026-11-30' and (r ->> 'end') = '2026-12-06';
  wrong := wrong + (not ok)::int;
  raise notice 'START AND END ARE PLAIN DATES: % (want true) -- %', ok, case when ok then 'ok' else 'WRONG' end;

  raise notice 'WRONG: % (want 0)', wrong;
end;
$t$;

-- Undo everything above. (psql's closing COMMIT then finds nothing to do.)
rollback;
