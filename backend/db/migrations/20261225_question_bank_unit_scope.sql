begin;

-- Optional Unit scope for an existing question bank. A bank without a link
-- remains subject-wide; new table only.
create table if not exists public.curriculum_question_bank_units (
  bank_id uuid primary key references public.curriculum_question_banks(id) on delete cascade,
  lesson_id uuid not null references public.lessons(id) on delete cascade
);
create index if not exists curriculum_question_bank_units_lesson_idx
  on public.curriculum_question_bank_units(lesson_id);

alter table public.curriculum_question_bank_units enable row level security;
revoke all on public.curriculum_question_bank_units from public, anon, authenticated;
grant select, insert, delete on public.curriculum_question_bank_units to service_role;

commit;
