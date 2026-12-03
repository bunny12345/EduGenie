begin;

do $$
begin
  if exists (
    select 1 from public.student_leave_requests
    group by school_id, student_id, leave_date
    having count(*) > 1
  ) then
    raise exception 'Duplicate leave requests exist for a student and date. Resolve them before applying this migration.';
  end if;
end;
$$;

create unique index if not exists student_leave_requests_unique_student_date_idx
  on public.student_leave_requests (school_id, student_id, leave_date);

commit;
