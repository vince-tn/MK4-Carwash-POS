-- Vale and Cash Advance for secretaries too (client, 2026-12-14)
--
-- Secretaries take a Vale or Cash Advance as well. The office (an admin or
-- secretary login) can now file one for an active secretary, not only for
-- an active worker. Approval stays as it is: any admin or secretary.
--
-- Secretaries have no payslip, so nothing comes off automatically: the new
-- Report tab on the Vale / Cash Advance page shows what is due each payday
-- and what is left, for secretaries and workers alike, from the same
-- paydays and skips the payslips use (lib/terms).
--
-- 1. file_request: exactly as 33, except that the office may choose an
--    active secretary as whose form it is. Worker logins still file only for
--    themselves. Same arguments, so the app version already deployed keeps
--    working.
--
-- Run after 33. Run once. Safe to re-run.

create or replace function public.file_request(
  p_kind text,
  p_worker_id uuid,
  p_request_date date,
  p_amount numeric,
  p_reason text,
  p_signature_path text,
  p_paydays integer default 1,
  p_on_duty uuid default null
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
  v_filed_by text := public.my_access() ->> 'name';
  v_on_duty_name text;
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

  if p_on_duty is not null then
    if v_role not in ('admin', 'secretary') then
      raise exception 'Only the office records the staff on duty.' using errcode = '42501';
    end if;

    select w.name into v_on_duty_name
      from public.workers w
     where w.id = p_on_duty and w.status = 'Active' and w.role in ('Secretary', 'Admin');

    if v_on_duty_name is null then
      raise exception 'Choose an active secretary or admin as the staff on duty.' using errcode = '22023';
    end if;

    v_filed_by := v_on_duty_name;
  end if;

  if v_role in ('admin', 'secretary') then
    select w.id, w.name into v_worker_id, v_worker_name
      from public.workers w
     where w.id = p_worker_id and w.status = 'Active' and w.role in ('Worker', 'Secretary');

    if v_worker_id is null then
      raise exception 'Choose an active worker or secretary.' using errcode = '22023';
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
    nullif(btrim(p_reason), ''), p_signature_path, v_filed_by
  )
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'worker_name', v_row.worker_name, 'filed_at', v_row.filed_at);
end;
$$;

revoke all on function public.file_request(text, uuid, date, numeric, text, text, integer, uuid) from public, anon;
grant execute on function public.file_request(text, uuid, date, numeric, text, text, integer, uuid) to authenticated;

------------------------------------------------------------------------------
-- Check the work
------------------------------------------------------------------------------

do $$
begin
  if to_regprocedure('public.file_request(text, uuid, date, numeric, text, text, integer, uuid)') is null then
    raise exception 'file_request is missing.';
  end if;

  if position('(''Worker'', ''Secretary'')' in pg_get_functiondef('public.file_request(text, uuid, date, numeric, text, text, integer, uuid)'::regprocedure)) = 0 then
    raise exception 'file_request does not take secretaries yet.';
  end if;

  if has_function_privilege('anon', 'public.file_request(text, uuid, date, numeric, text, text, integer, uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.file_request(text, uuid, date, numeric, text, text, integer, uuid)', 'execute') then
    raise exception 'Only signed-in employees may file.';
  end if;
end $$;
