begin;

-- Visual Learning: one narrated, animated explainer per Unit. A shared syllabus Unit is a
-- single lessons row, so one approved version serves every school on that syllabus.
-- New tables only; nothing existing changes.
create table if not exists public.unit_visual_lessons (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  version integer not null check (version > 0),
  status text not null default 'generating'
    check (status in ('generating', 'review', 'approved', 'rejected', 'failed', 'retired')),
  source_hash text not null,
  storyboard jsonb,
  review_notes jsonb not null default '[]'::jsonb,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  unique (lesson_id, version)
);
-- Students only ever see the single approved version of a Unit.
create unique index if not exists unit_visual_lessons_approved_idx
  on public.unit_visual_lessons(lesson_id) where status = 'approved';

create table if not exists public.student_visual_lesson_progress (
  student_id uuid not null references public.students(id) on delete cascade,
  visual_lesson_id uuid not null references public.unit_visual_lessons(id) on delete cascade,
  last_scene integer not null default 0 check (last_scene >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (student_id, visual_lesson_id)
);

alter table public.unit_visual_lessons enable row level security;
alter table public.student_visual_lesson_progress enable row level security;

revoke all on public.unit_visual_lessons from public, anon, authenticated;
revoke all on public.student_visual_lesson_progress from public, anon, authenticated;

grant select, insert, update, delete on public.unit_visual_lessons to service_role;
grant select, insert, update, delete on public.student_visual_lesson_progress to service_role;

commit;
