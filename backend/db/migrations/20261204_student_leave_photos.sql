begin;

create table if not exists public.student_leave_photos (
  leave_id uuid primary key references public.student_leave_requests(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  file_name text not null check (char_length(file_name) between 1 and 120),
  data_url text not null check (
    char_length(data_url) <= 2800000
    and data_url ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$'
  )
);

alter table public.student_leave_photos enable row level security;
revoke all on public.student_leave_photos from public, anon, authenticated;
grant select, insert, delete on public.student_leave_photos to service_role;

create or replace function public.submit_student_leave_with_photo(
  p_school_id uuid, p_class_key text, p_student_id text, p_date date,
  p_message text, p_signature jsonb, p_photo_name text, p_photo_data_url text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_leave_id uuid;
begin
  perform public.submit_student_leave(p_school_id, p_class_key, p_student_id, p_date, p_message, p_signature);
  select id into strict v_leave_id from public.student_leave_requests
    where school_id = p_school_id and class_key = p_class_key
      and student_id = p_student_id and leave_date = p_date;
  insert into public.student_leave_photos (leave_id, school_id, file_name, data_url)
    values (v_leave_id, p_school_id, p_photo_name, p_photo_data_url);
end;
$$;
revoke all on function public.submit_student_leave_with_photo(uuid, text, text, date, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.submit_student_leave_with_photo(uuid, text, text, date, text, jsonb, text, text) to service_role;

commit;
