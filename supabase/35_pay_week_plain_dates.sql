-- Plain dates from my_pay_week (bug fix, 2026-12-14)
--
-- my_pay_week (28, 31, 32) built the week's days with
-- generate_series(..., interval '1 day'), which gives a timestamp, so each
-- day reached the app as "2026-12-06T00:00:00+00:00". The app read that as
-- no date at all, so on a worker's own payslip Saturday and Sunday counted
-- as weekdays: the weekday quota (60) instead of the weekend one (80), and a
-- quota bonus on a weekend the shop had 60 to 79 cars. The admin's payslips
-- were right: they work the week out from the sales in the app.
--
-- 1. my_pay_week: exactly as 32, with each day sent as a date. The app
--    (lib/payroll, db.fetchMyPayWeek) also cuts any time off a day since
--    the same fix, so it is right with or without this.
--
-- Run after 32. Run once. Safe to re-run.

create or replace function public.my_pay_week(p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_access jsonb := public.my_access();
  v_worker_id uuid;
  v_start date;
  v_end date;
begin
  if public.app_role() is distinct from 'worker'
     or coalesce((v_access ->> 'shared')::boolean, true)
     or v_access ->> 'employee_id' is null then
    raise exception 'Only a worker on a login of their own can see their payslip.'
      using errcode = '42501';
  end if;

  v_worker_id := (v_access ->> 'employee_id')::uuid;
  v_start := coalesce(p_day, (now() at time zone 'Asia/Manila')::date);
  v_start := v_start - (extract(isodow from v_start)::integer - 1);
  v_end := v_start + 6;

  return jsonb_build_object(
    'worker', jsonb_build_object('id', v_worker_id, 'name', v_access ->> 'name'),
    'start', v_start,
    'end', v_end,
    'days', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', d.day::date,
               'shop_cars', coalesce(s.cars, 0),
               'cars', coalesce(m.cars, 0),
               'commission', coalesce(m.commission, 0)
             ) order by d.day), '[]'::jsonb)
        from generate_series(v_start, v_end, interval '1 day') as d(day)
        left join (
          select o.order_date as day, count(*) as cars
            from public.orders o
           where o.archived_at is null and o.order_date between v_start and v_end
           group by o.order_date
        ) s on s.day = d.day::date
        left join (
          select o.order_date as day, count(distinct o.id) as cars, sum(c.commission) as commission
            from public.order_credits c
            join public.orders o on o.id = c.order_id
           where o.archived_at is null and o.order_date between v_start and v_end
             and c.worker_id = v_worker_id
           group by o.order_date
        ) m on m.day = d.day::date
    ),
    'quota_settings', (
      select coalesce(jsonb_agg(to_jsonb(q) - 'created_by' - 'created_at' order by q.effective_from), '[]'::jsonb)
        from public.quota_settings q
    ),
    'lines', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'kind', l.kind, 'label', l.label, 'process', l.process,
               'count', l.n, 'commission', l.commission
             ) order by l.kind_order, l.label, l.process), '[]'::jsonb)
        from (
          select c.kind,
                 case c.kind when 'service' then 1 when 'addon' then 2 else 3 end as kind_order,
                 case c.kind
                   when 'service' then
                     case when coalesce(btrim(s.size), '') = '' then btrim(s.category)
                          else btrim(s.category) || ' - ' || btrim(s.size) end
                   when 'addon' then btrim(a.name)
                   else 'Flat per car'
                 end as label,
                 coalesce(c.process, '') as process,
                 sum(case when c.kind = 'addon' then coalesce(a.qty, 1) else 1 end) as n,
                 sum(c.commission) as commission
            from public.order_credits c
            join public.orders o on o.id = c.order_id
            left join public.order_services s on s.id = c.order_service_id
            left join public.order_addons a on a.id = c.order_addon_id
           where o.archived_at is null
             and o.order_date between v_start and v_end
             and c.worker_id = v_worker_id
           group by 1, 2, 3, 4
        ) l
    ),
    -- 32: forms dated in the week, and approved ones from earlier weeks that
    -- may still have a payday left (a payday per week, plus one per skip).
    'requests', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'kind', r.kind, 'request_date', r.request_date,
               'amount', r.amount, 'paydays', r.paydays, 'skips', to_jsonb(k.skips),
               'reason', r.reason, 'status', r.status
             ) order by r.request_date, r.filed_at), '[]'::jsonb)
        from public.worker_requests r
        cross join lateral (
          select coalesce(array_agg(s.week_start order by s.week_start), '{}'::date[]) as skips
            from public.request_skips s where s.request_id = r.id
        ) k
       where r.worker_id = v_worker_id
         and r.request_date <= v_end
         and (r.request_date >= v_start
              or (r.status = 'approved'
                  and r.request_date + 7 * (r.paydays + coalesce(array_length(k.skips, 1), 0)) >= v_start))
    )
  );
end;
$$;

revoke all on function public.my_pay_week(date) from public, anon;
grant execute on function public.my_pay_week(date) to authenticated;

------------------------------------------------------------------------------
-- Check the work
------------------------------------------------------------------------------

do $$
begin
  if position('''date'', d.day::date' in pg_get_functiondef('public.my_pay_week(date)'::regprocedure)) = 0 then
    raise exception 'my_pay_week still sends the days with a time.';
  end if;

  if has_function_privilege('anon', 'public.my_pay_week(date)', 'execute')
     or not has_function_privilege('authenticated', 'public.my_pay_week(date)', 'execute') then
    raise exception 'Only signed-in employees may read a pay week.';
  end if;
end $$;
