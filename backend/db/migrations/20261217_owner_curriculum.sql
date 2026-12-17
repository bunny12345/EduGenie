begin;

alter table public.lessons
  add column curriculum_syllabus text,
  add column curriculum_school_id uuid references public.schools(id) on delete cascade,
  alter column teacher_id drop not null,
  add constraint lessons_curriculum_owner_check check (
    num_nonnulls(teacher_id, curriculum_syllabus, curriculum_school_id) = 1
    and (teacher_id is not null or nullif(btrim(class_name), '') is not null)
  );
alter table public.lesson_documents alter column teacher_id drop not null;
alter table public.lesson_chunks alter column teacher_id drop not null;
alter table public.student_lesson_progress alter column teacher_id drop not null;

create index lessons_curriculum_syllabus_idx on public.lessons(curriculum_syllabus) where curriculum_syllabus is not null;
create index lessons_curriculum_school_idx on public.lessons(curriculum_school_id) where curriculum_school_id is not null;

create table public.school_curriculum_hidden_units (
  school_id uuid not null references public.schools(id) on delete cascade,
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  primary key (school_id, lesson_id)
);
alter table public.school_curriculum_hidden_units enable row level security;
revoke all on public.school_curriculum_hidden_units from public, anon, authenticated;
grant select, insert, delete on public.school_curriculum_hidden_units to service_role;

commit;
