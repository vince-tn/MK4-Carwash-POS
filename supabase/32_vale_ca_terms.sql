-- Vale and Cash Advance paid back over several paydays (client, 2026-12-07)
--
-- Until now an approved Vale or Cash Advance came off in full on the payday
-- of the week it was dated, so a big one could take a whole week's pay. Now,
-- like a loan app, whoever files it chooses how many paydays to pay it back
-- over, within the shop's terms:
--
--   * an amount at or below a set limit (₱500 to start) is paid in one
--     payday;
--   * above it, each payday takes at least a set share of the amount (10% to
--     start), so at most 10 paydays: ₱2,000 is at least ₱200 a payday, and
--     ₱10,000 at least ₱1,000.
--
-- The first payday is the one for the week it is dated, as before. Each
-- payday takes an equal part; the last takes any centavos left over. An
-- admin or secretary can change the number of paydays when approving.
--
-- On a short week the office can skip a payday for one form: nothing comes
-- off that payday, and the part moves to the end, one payday later. The
-- payslips (lib/payroll, lib/terms) work out what comes off each week from
-- the form, its paydays and its skips; nothing is stored per week.
--
-- 1. public.pay_terms: the two terms, one row. Employees read it; admins
--    change it on the Vale / Cash Advance page. A change applies to forms
--    filed after it; forms already filed keep their paydays.
-- 2. worker_requests.paydays: how many paydays. Every form filed before this
--    is 1, which is exactly how it was paid until now.
-- 3. public.request_skips: the paydays skipped, per form. Admins and
--    secretaries read them; they are written through skip_payday.
-- 4. file_request takes the number of paydays (default 1), and refuses more
--    than the terms allow. review_request can change it. Called the old way,
--    both work as before, so the app version on staging keeps working until
--    the new one is deployed.
-- 5. my_requests and my_pay_week (31) also return the paydays and skips, and
--    my_pay_week returns every approved form still being paid off that
--    week, not only those dated in it.
--
-- RUN THIS BEFORE DEPLOYING THE APP VERSION WITH TERMS: that version reads
-- pay_terms and request_skips. Run after 31. Run once. Safe to re-run.

------------------------------------------------------------------------------
-- 1. The terms
------------------------------------------------------------------------------

create table if not exists public.pay_terms (
  id boolean primary key default true check (id),
  -- At or below this, paid in one payday.
  full_pay_max numeric not null default 500 check (full_pay_max >= 0),
  -- Each payday takes at least this share of the amount: 10 = 10%, so at
  -- most 10 paydays.
  min_percent numeric not null default 10 check (min_percent > 0 and min_percent <= 100),
  updated_by text,
  updated_at timestamptz not null default now()
);

insert into public.pay_terms (id, full_pay_max, min_percent, updated_by)
values (true, 500, 10, 'Default')
on conflict (id) do nothing;

create or replace function public.stamp_pay_terms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_by := coalesce(public.my_access() ->> 'name', new.updated_by);
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.stamp_pay_terms() from public, anon, authenticated;

drop trigger if exists stamp_pay_terms on public.pay_terms;
create trigger stamp_pay_terms
  before update on public.pay_terms
  for each row execute function public.stamp_pay_terms();

alter table public.pay_terms enable row level security;

revoke all on public.pay_terms from public, anon, authenticated;
grant select on public.pay_terms to authenticated;
grant update (full_pay_max, min_percent) on public.pay_terms to authenticated;

drop policy if exists "employees read pay terms" on public.pay_terms;
drop policy if exists "admins change pay terms" on public.pay_terms;

create policy "employees read pay terms"
  on public.pay_terms for select to authenticated
  using ((select public.app_role()) is not null);

create policy "admins change pay terms"
  on public.pay_terms for update to authenticated
  using ((select public.app_role()) = 'admin')
  with check ((select public.app_role()) = 'admin');

-- The most paydays an amount can be paid over, under the terms now.
create or replace function public.max_paydays(p_amount numeric)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when p_amount is null or p_amount <= t.full_pay_max then 1
           else greatest(1, floor(100 / t.min_percent + 0.000001)::integer)
         end
    from public.pay_terms t
   where t.id;
$$;

revoke all on function public.max_paydays(numeric) from public, anon;
grant execute on function public.max_paydays(numeric) to authenticated;

------------------------------------------------------------------------------
-- 2. Paydays on each form
------------------------------------------------------------------------------

alter table public.worker_requests
  add column if not exists paydays integer not null default 1;

alter table public.worker_requests drop constraint if exists worker_requests_paydays_check;
alter table public.worker_requests
  add constraint worker_requests_paydays_check check (paydays between 1 and 100);

------------------------------------------------------------------------------
-- 3. Skipped paydays
------------------------------------------------------------------------------

create table if not exists public.request_skips (
  request_id uuid not null references public.worker_requests(id) on delete cascade,
  -- The Monday of the pay week skipped.
  week_start date not null check (extract(isodow from week_start) = 1),
  skipped_by text,
  skipped_at timestamptz not null default now(),
  primary key (request_id, week_start)
);

alter table public.request_skips enable row level security;

revoke all on public.request_skips from public, anon, authenticated;
grant select on public.request_skips to authenticated;

drop policy if exists "admins and secretaries read skipped paydays" on public.request_skips;

create policy "admins and secretaries read skipped paydays"
  on public.request_skips for select to authenticated
  using ((select public.app_role()) in ('admin', 'secretary'));

-- Skips (p_skip true) or brings back (false) one form's payday for the pay
-- week holding p_day.
create or replace function public.skip_payday(p_request_id uuid, p_day date, p_skip boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week date;
  v_request public.worker_requests;
begin
  if public.app_role() is null or public.app_role() not in ('admin', 'secretary') then
    raise exception 'Only an admin or a secretary can skip a payday.' using errcode = '42501';
  end if;

  if p_day is null then
    raise exception 'Choose the pay week.' using errcode = '22023';
  end if;

  v_week := p_day - (extract(isodow from p_day)::integer - 1);

  select * into v_request from public.worker_requests r where r.id = p_request_id;

  if v_request.id is null then
    raise exception 'That form no longer exists.' using errcode = '23503';
  end if;

  if coalesce(p_skip, true) then
    if v_request.status <> 'approved' then
      raise exception 'Only an approved Vale or Cash Advance is taken off a payslip.' using errcode = '22023';
    end if;

    if v_week < v_request.request_date - (extract(isodow from v_request.request_date)::integer - 1) then
      raise exception 'That pay week is before the form''s date.' using errcode = '22023';
    end if;

    insert into public.request_skips (request_id, week_start, skipped_by)
    values (p_request_id, v_week, public.my_access() ->> 'name')
    on conflict (request_id, week_start) do nothing;
  else
    delete from public.request_skips s
     where s.request_id = p_request_id and s.week_start = v_week;
  end if;
end;
$$;

revoke all on function public.skip_payday(uuid, date, boolean) from public, anon;
grant execute on function public.skip_payday(uuid, date, boolean) to authenticated;

------------------------------------------------------------------------------
-- 4. Filing and approving with paydays
------------------------------------------------------------------------------

-- Refuses paydays the terms do not allow for the amount.
create or replace function public.check_paydays(p_amount numeric, p_paydays integer)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max integer := public.max_paydays(p_amount);
begin
  if p_paydays is null or p_paydays < 1 then
    raise exception 'Choose how many paydays to pay it back over.' using errcode = '22023';
  end if;

  if p_paydays > v_max then
    if v_max = 1 then
      raise exception 'This amount is paid back in one payday.' using errcode = '22023';
    end if;
    raise exception 'This amount can be paid back over at most % paydays.', v_max using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.check_paydays(numeric, integer) from public, anon, authenticated;

drop function if exists public.file_request(text, uuid, date, numeric, text, text);

create or replace function public.file_request(
  p_kind text,
  p_worker_id uuid,
  p_request_date date,
  p_amount numeric,
  p_reason text,
  p_signature_path text,
  p_paydays integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := public.app_role();
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_worker_id uuid;
  v_worker_name text;
  v_on_login integer;
  v_row public.worker_requests;
begin
  if v_role is null then
    raise exception 'Only a signed-in employee can file a Vale or Cash Advance.' using errcode = '42501';
  end if;

  if p_kind is null or p_kind not in ('vale', 'cash_advance') then
    raise exception 'Choose Vale or Cash Advance.' using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'The amount must be more than zero.' using errcode = '22023';
  end if;

  perform public.check_paydays(round(p_amount, 2), p_paydays);

  if p_request_date is null or p_request_date > v_today then
    raise exception 'The date cannot be in the future.' using errcode = '22023';
  end if;

  if p_signature_path is null
     or p_signature_path !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9a-f-]{36}[.]png$'
     or not exists (
       select 1 from storage.objects o
        where o.bucket_id = 'signatures' and o.name = p_signature_path
     ) then
    raise exception 'The form needs a signature.' using errcode = '22023';
  end if;

  if v_role in ('admin', 'secretary') then
    select w.id, w.name into v_worker_id, v_worker_name
      from public.workers w
     where w.id = p_worker_id and w.status = 'Active' and w.role = 'Worker';

    if v_worker_id is null then
      raise exception 'Choose an active worker.' using errcode = '22023';
    end if;
  else
    if p_request_date < v_today - 7 then
      raise exception 'A worker can file for today or the last 7 days. Ask the office for an older date.'
        using errcode = '22023';
    end if;

    select count(*) into v_on_login
      from public.workers w
     where w.status = 'Active' and w.role = 'Worker'
       and w.login_email is not null
       and lower(w.login_email) = lower(auth.jwt() ->> 'email');

    select w.id, w.name into v_worker_id, v_worker_name
      from public.workers w
     where w.status = 'Active' and w.role = 'Worker'
       and lower(w.login_email) = lower(auth.jwt() ->> 'email')
       and (w.id = p_worker_id or (p_worker_id is null and v_on_login = 1));

    if v_worker_id is null then
      raise exception 'Choose your name. A worker can only file for themself.' using errcode = '42501';
    end if;
  end if;

  insert into public.worker_requests (
    kind, worker_id, worker_name, request_date, amount, paydays, reason, signature_path, filed_by
  )
  values (
    p_kind, v_worker_id, v_worker_name, p_request_date, round(p_amount, 2), p_paydays,
    nullif(btrim(p_reason), ''), p_signature_path, public.my_access() ->> 'name'
  )
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'worker_name', v_row.worker_name, 'filed_at', v_row.filed_at);
end;
$$;

revoke all on function public.file_request(text, uuid, date, numeric, text, text, integer) from public, anon;
grant execute on function public.file_request(text, uuid, date, numeric, text, text, integer) to authenticated;

drop function if exists public.review_request(uuid, text, text);

-- p_paydays null keeps the form's paydays.
create or replace function public.review_request(
  p_id uuid,
  p_status text,
  p_note text,
  p_paydays integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_amount numeric;
begin
  if public.app_role() is null or public.app_role() not in ('admin', 'secretary') then
    raise exception 'Only an admin or a secretary can approve or reject a Vale or Cash Advance.'
      using errcode = '42501';
  end if;

  if p_status is null or p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;

  select r.amount into v_amount from public.worker_requests r where r.id = p_id;

  if v_amount is null then
    raise exception 'That form no longer exists.' using errcode = '23503';
  end if;

  if p_paydays is not null then
    perform public.check_paydays(v_amount, p_paydays);
  end if;

  update public.worker_requests r
     set status = p_status,
         paydays = coalesce(p_paydays, r.paydays),
         review_note = nullif(btrim(p_note), ''),
         reviewed_by = case when p_status = 'pending' then null else public.my_access() ->> 'name' end,
         reviewed_at = case when p_status = 'pending' then null else now() end
   where r.id = p_id;
end;
$$;

revoke all on function public.review_request(uuid, text, text, integer) from public, anon;
grant execute on function public.review_request(uuid, text, text, integer) to authenticated;

------------------------------------------------------------------------------
-- 5. What a worker on their own login sees
------------------------------------------------------------------------------

drop function if exists public.my_requests();

create or replace function public.my_requests()
returns table (
  id uuid,
  kind text,
  request_date date,
  amount numeric,
  paydays integer,
  skips date[],
  reason text,
  status text,
  filed_at timestamptz,
  reviewed_by text,
  reviewed_at timestamptz,
  review_note text
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.kind, r.request_date, r.amount, r.paydays,
         coalesce((select array_agg(s.week_start order by s.week_start)
                     from public.request_skips s where s.request_id = r.id), '{}'::date[]),
         r.reason, r.status, r.filed_at, r.reviewed_by, r.reviewed_at, r.review_note
    from public.worker_requests r
   where public.app_role() = 'worker'
     and coalesce((public.my_access() ->> 'shared')::boolean, true) = false
     and r.worker_id = (public.my_access() ->> 'employee_id')::uuid
   order by r.request_date desc, r.filed_at desc;
$$;

revoke all on function public.my_requests() from public, anon;
grant execute on function public.my_requests() to authenticated;

-- As in 31, with the paydays and skips on each form, and every approved form
-- still being paid off that week as well as those dated in it.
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
  if not exists (select 1 from public.pay_terms where id) then
    raise exception 'The pay terms row is missing.';
  end if;

  if exists (select 1 from public.worker_requests where paydays is null or paydays < 1) then
    raise exception 'Some forms have no paydays.';
  end if;

  if public.max_paydays((select full_pay_max from public.pay_terms where id)) <> 1 then
    raise exception 'max_paydays is wrong for an amount at the one-payday limit.';
  end if;

  if has_table_privilege('authenticated', 'public.request_skips', 'insert')
     or has_table_privilege('authenticated', 'public.request_skips', 'delete')
     or has_table_privilege('authenticated', 'public.pay_terms', 'insert')
     or has_table_privilege('authenticated', 'public.pay_terms', 'delete') then
    raise exception 'Skips and terms must only be written as intended.';
  end if;

  if has_function_privilege('anon', 'public.file_request(text, uuid, date, numeric, text, text, integer)', 'execute')
     or has_function_privilege('anon', 'public.review_request(uuid, text, text, integer)', 'execute')
     or has_function_privilege('anon', 'public.skip_payday(uuid, date, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.check_paydays(numeric, integer)', 'execute') then
    raise exception 'Visitors must not file, review or skip; check_paydays is internal.';
  end if;

  if to_regprocedure('public.file_request(text, uuid, date, numeric, text, text)') is not null
     or to_regprocedure('public.review_request(uuid, text, text)') is not null then
    raise exception 'The old file_request / review_request are still there.';
  end if;

  if position('paydays' in pg_get_functiondef('public.my_pay_week(date)'::regprocedure)) = 0 then
    raise exception 'my_pay_week was not updated.';
  end if;
end $$;
