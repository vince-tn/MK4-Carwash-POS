-- Workers stop recording sales; payslips list what was done (client, 2026-12-07)
--
-- The secretary records every car for the workers (choosing who did each
-- service, 25 and 30), so the Worker Form leaves the workers' logins. A
-- worker now opens only Vale / Cash Advance and, on a login of their own,
-- their payslip.
--
-- 1. create_order refuses a worker login: "Sales are recorded by a
--    secretary." The secretary's path is exactly as in 30.
-- 2. my_pay_week (28) also returns the week's lines, as the shop's sheet
--    lists them: each service and size (and package detail), each add-on
--    (counted by quantity) and any flat per-car amount, with how many and
--    the commission on them. Everything else it returns is as in 28.
--
-- Nothing already recorded changes. RUN THIS BEFORE DEPLOYING THE APP
-- VERSION WITHOUT THE WORKERS' WORKER FORM: that version reads the lines.
-- The version live until then still offers workers the Worker Form, which
-- this refuses, so deploy it right after (the shop's sales are recorded by
-- the secretaries already). Run once. Safe to re-run.

------------------------------------------------------------------------------
-- 1. Only a secretary records a sale
------------------------------------------------------------------------------

create or replace function public.create_order(p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.orders;
  v_day date;
  v_prefix text;
  v_existing integer;
  v_number integer;
  v_sales_order_id text;
  v_id uuid := gen_random_uuid();
  v_created_at timestamptz;
  v_constraint text;
  v_worker_id uuid;
  v_worker_name text;
  v_on_login integer;
  v_role text := public.app_role();
  v_lines record;
  v_rest numeric;
begin
  v_row := jsonb_populate_record(null::public.orders, p_order);

  if v_role = 'secretary' then
    -- A secretary records for any active worker. Sent no worker (the app
    -- from 30 on), the sale's worker is the first one credited.
    if v_row.worker_id is null then
      select w.id, w.name
        into v_worker_id, v_worker_name
        from (
          select s_c.value ->> 'worker_id' as id, s.ord * 1000 + s_c.ord as n
            from jsonb_array_elements(
                   case when jsonb_typeof(p_order -> 'services') = 'array' then p_order -> 'services' else '[]'::jsonb end
                 ) with ordinality as s(value, ord)
           cross join lateral jsonb_array_elements(
                   case when jsonb_typeof(s.value -> 'credits') = 'array' then s.value -> 'credits' else '[]'::jsonb end
                 ) with ordinality as s_c(value, ord)
          union all
          select a_c.value ->> 'worker_id', 1000000 + a.ord * 1000 + a_c.ord
            from jsonb_array_elements(
                   case when jsonb_typeof(p_order -> 'addons') = 'array' then p_order -> 'addons' else '[]'::jsonb end
                 ) with ordinality as a(value, ord)
           cross join lateral jsonb_array_elements(
                   case when jsonb_typeof(a.value -> 'credits') = 'array' then a.value -> 'credits' else '[]'::jsonb end
                 ) with ordinality as a_c(value, ord)
        ) x
        join public.workers w on w.id = nullif(x.id, '')::uuid
       where w.status = 'Active'
         and w.role = 'Worker'
       order by x.n
       limit 1;

      if v_worker_id is null then
        raise exception 'Choose who did each service.'
          using errcode = '22023';
      end if;
    else
      select w.id, w.name
        into v_worker_id, v_worker_name
        from public.workers w
       where w.id = v_row.worker_id
         and w.status = 'Active'
         and w.role = 'Worker';

      if v_worker_id is null then
        raise exception 'That worker is not an active worker.'
          using errcode = '42501';
      end if;
    end if;
  else
    -- 31: workers no longer record sales (client, 2026-12-07). The secretary
    -- records every car, choosing who did each service.
    raise exception 'Sales are recorded by a secretary.'
      using errcode = '42501';
  end if;

  if coalesce(btrim(v_row.plate_number), '') = '' then
    raise exception 'A plate number is required.' using errcode = '22023';
  end if;

  -- The shop's calendar day, not the server's (UTC).
  v_day := (now() at time zone 'Asia/Manila')::date;
  v_prefix := 'SO-' || to_char(v_day, 'YYYYMMDD') || '-';

  -- The counter normally decides the number on its own. Taking the highest
  -- number already used today as a floor covers orders written without the
  -- counter. The retry covers one of those landing between the read and the
  -- insert.
  for v_attempt in 1..5 loop
    select coalesce(max((regexp_match(o.sales_order_id, '^SO-[0-9]{8}-([0-9]+)$'))[1]::integer), 0)
      into v_existing
      from public.orders o
     where o.sales_order_id like v_prefix || '%';

    insert into public.sales_order_counters as c (order_day, last_number)
    values (v_day, v_existing + 1)
    on conflict (order_day) do update
      set last_number = greatest(c.last_number, v_existing) + 1
    returning c.last_number into v_number;

    v_sales_order_id :=
      v_prefix || lpad(v_number::text, greatest(3, length(v_number::text)), '0');

    begin
      insert into public.orders (
        id, sales_order_id, order_date, plate_number, customer_name,
        contact_number, car_type, car_brand, worker_id, worker_name, manager,
        service_total, addon_total, cash, gcash, credit, bank, discount,
        payment_enabled, total, total_paid, balance, commission,
        commission_label, gcash_ref, credit_ref, bank_ref,
        photo_name, photo_path, notes
      )
      values (
        v_id, v_sales_order_id, coalesce(v_row.order_date, v_day),
        v_row.plate_number, v_row.customer_name, v_row.contact_number,
        v_row.car_type, v_row.car_brand, v_worker_id, v_worker_name,
        v_row.manager,
        coalesce(v_row.service_total, 0), coalesce(v_row.addon_total, 0),
        coalesce(v_row.cash, 0), coalesce(v_row.gcash, 0),
        coalesce(v_row.credit, 0), coalesce(v_row.bank, 0),
        coalesce(v_row.discount, 0),
        coalesce(
          v_row.payment_enabled,
          '{"cash":false,"gcash":false,"credit":false,"bank":false,"discount":false}'::jsonb
        ),
        coalesce(v_row.total, 0), coalesce(v_row.total_paid, 0),
        coalesce(v_row.balance, 0), coalesce(v_row.commission, 0),
        v_row.commission_label, v_row.gcash_ref, v_row.credit_ref,
        v_row.bank_ref,
        v_row.photo_name, v_row.photo_path, v_row.notes
      )
      returning created_at into v_created_at;

      exit;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint <> 'orders_sales_order_id_key' or v_attempt = 5 then
        raise;
      end if;
    end;
  end loop;

  select * into v_lines
    from public.record_sale_lines(
      v_id, v_worker_id, v_worker_name,
      p_order -> 'services', p_order -> 'addons', p_order -> 'sale_credits', null
    );

  -- The app live before 25 sends no sale_credits; a flat per-order amount
  -- is then whatever its commission is above its lines', and goes to the
  -- sale's worker.
  if not (p_order ? 'sale_credits') then
    v_rest := round(coalesce(v_row.commission, 0) - v_lines.commission, 2);

    if v_rest > 0 then
      insert into public.order_credits (
        order_id, kind, worker_id, worker_name, share, sales_amount,
        commission, rule_label
      )
      values (v_id, 'sale', v_worker_id, v_worker_name, 1, 0, v_rest, v_row.commission_label);

      v_lines.commission := v_lines.commission + v_rest;
    end if;
  end if;

  -- Total, Paid and Balance follow (recompute_order_paid, 24).
  update public.orders o
     set service_total = v_lines.service_total,
         addon_total = v_lines.addon_total,
         commission = v_lines.commission
   where o.id = v_id;

  return jsonb_build_object(
    'id', v_id,
    'sales_order_id', v_sales_order_id,
    'created_at', v_created_at
  );
end;
$$;

revoke all on function public.create_order(jsonb) from public, anon;
grant execute on function public.create_order(jsonb) to authenticated;


------------------------------------------------------------------------------
-- 2. A worker's own week, with what they did
------------------------------------------------------------------------------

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
               'date', d.day,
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
    -- 31: what they did, service by service (and detail, add-on, flat
    -- per-car amount), as the shop's own sheet lists it.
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
    'requests', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'kind', r.kind, 'request_date', r.request_date,
               'amount', r.amount, 'reason', r.reason, 'status', r.status
             ) order by r.request_date, r.filed_at), '[]'::jsonb)
        from public.worker_requests r
       where r.worker_id = v_worker_id
         and r.request_date between v_start and v_end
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
  if position('Sales are recorded by a secretary' in pg_get_functiondef('public.create_order(jsonb)'::regprocedure)) = 0 then
    raise exception 'create_order was not updated.';
  end if;

  if position('''lines''' in pg_get_functiondef('public.my_pay_week(date)'::regprocedure)) = 0 then
    raise exception 'my_pay_week was not updated.';
  end if;

  if has_function_privilege('anon', 'public.create_order(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.my_pay_week(date)', 'execute') then
    raise exception 'Visitors must not record sales or read payslips.';
  end if;

  if not has_function_privilege('authenticated', 'public.create_order(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.my_pay_week(date)', 'execute') then
    raise exception 'Signed-in staff must be able to call create_order and my_pay_week (they check roles themselves).';
  end if;
end $$;
