begin;

create table if not exists public.unit_mastery_paths (
  student_id uuid not null references public.students(id) on delete cascade,
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  version integer not null default 0,
  position integer not null default 0 check (position >= 0),
  plan jsonb not null,
  turns jsonb not null default '[]'::jsonb,
  completed_at timestamptz,
  orchard_at timestamptz,
  primary key (student_id, lesson_id)
);

alter table public.unit_mastery_paths enable row level security;
revoke all on public.unit_mastery_paths from public, anon, authenticated;
grant select, insert, update on public.unit_mastery_paths to service_role;

-- Grant credit and update the exact Unit's roots in the same transaction.
-- Existing Orchard stages and retention requirements remain unchanged.
create or replace function public.credit_unit_mastery_orchard(
  p_student_id uuid, p_lesson_id uuid, p_chapter_id uuid
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  subject text;
  mastered_at timestamptz;
begin
  select completed_at into mastered_at from public.unit_mastery_paths
  where student_id = p_student_id and lesson_id = p_lesson_id and orchard_at is null
  for update;
  if mastered_at is null then
    return exists (select 1 from public.unit_mastery_paths
      where student_id = p_student_id and lesson_id = p_lesson_id and orchard_at is not null);
  end if;

  update public.chapter_growth as growth
    set roots_pct = least(100, growth.roots_pct + 15), started_at = coalesce(growth.started_at, mastered_at),
        updated_at = now()
  from public.orchard_chapters as chapter
  where growth.student_id = p_student_id and growth.chapter_id = p_chapter_id
    and chapter.id = p_chapter_id and chapter.lesson_id = p_lesson_id
  returning growth.subject_key into subject;
  if not found then return false; end if;

  insert into public.orchard_activity (student_id, subject_key, chapter_id, activity_type, correct, occurred_at)
  values (p_student_id, subject, p_chapter_id, 'unit_mastery', true, mastered_at);
  update public.unit_mastery_paths set orchard_at = now()
  where student_id = p_student_id and lesson_id = p_lesson_id;
  return true;
end;
$$;

revoke execute on function public.credit_unit_mastery_orchard(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.credit_unit_mastery_orchard(uuid, uuid, uuid) to service_role;

commit;
