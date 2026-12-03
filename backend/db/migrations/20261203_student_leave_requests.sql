begin;

create table if not exists public.student_leave_requests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  class_key text not null,
  student_id text not null,
  leave_date date not null,
  message text not null,
  signature jsonb not null,
  created_at timestamptz not null default now(),
  unique (school_id, class_key, student_id, leave_date)
);

create index if not exists student_leave_requests_class_date_idx
  on public.student_leave_requests (school_id, class_key, leave_date);
create index if not exists student_leave_requests_student_date_idx
  on public.student_leave_requests (school_id, student_id, leave_date);

alter table public.student_leave_requests enable row level security;
revoke all on public.student_leave_requests from public, anon, authenticated;
grant select, insert, delete on public.student_leave_requests to service_role;

create or replace function public.submit_student_leave(
  p_school_id uuid, p_class_key text, p_student_id text, p_date date,
  p_message text, p_signature jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_class_key || ':' || p_date::text, 0));
  insert into public.student_leave_requests (school_id, class_key, student_id, leave_date, message, signature)
    values (p_school_id, p_class_key, p_student_id, p_date, p_message, p_signature);
  update public.class_attendance
    set present = false, updated_by = p_student_id, updated_at = now()
    where school_id = p_school_id::text and class_key = p_class_key
      and attendance_date = p_date and student_id = p_student_id;
end;
$$;
revoke all on function public.submit_student_leave(uuid, text, text, date, text, jsonb) from public, anon, authenticated;
grant execute on function public.submit_student_leave(uuid, text, text, date, text, jsonb) to service_role;

create or replace function public.save_class_attendance_with_leaves(
  p_school_id uuid, p_class_key text, p_date date, p_teacher_id text,
  p_saved boolean, p_leave_ids text[], p_entries jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_saved boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_class_key || ':' || p_date::text, 0));
  select coalesce(array_agg(id::text order by id::text), '{}'::text[]) into v_ids
    from public.student_leave_requests
    where school_id = p_school_id and class_key = p_class_key and leave_date = p_date;
  select exists(select 1 from public.class_attendance
    where school_id = p_school_id::text and class_key = p_class_key and attendance_date = p_date)
    into v_saved;
  if v_ids is distinct from p_leave_ids or v_saved is distinct from p_saved then
    raise exception using errcode = 'P0001', message = 'Attendance or leave requests changed. Refresh before saving.';
  end if;
  insert into public.class_attendance (school_id, class_key, attendance_date, student_id, present, updated_by, updated_at)
    select p_school_id::text, p_class_key, p_date, entry."studentId", entry.present, p_teacher_id, now()
    from jsonb_to_recordset(p_entries) as entry("studentId" text, present boolean)
    on conflict (school_id, class_key, attendance_date, student_id)
    do update set present = excluded.present, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end;
$$;
revoke all on function public.save_class_attendance_with_leaves(uuid, text, date, text, boolean, text[], jsonb) from public, anon, authenticated;
grant execute on function public.save_class_attendance_with_leaves(uuid, text, date, text, boolean, text[], jsonb) to service_role;

commit;
