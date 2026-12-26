begin;

create table if not exists public.curriculum_diagram_sources (
  id uuid primary key default gen_random_uuid(),
  source_kind text not null check (source_kind in ('unit_document', 'question_bank')),
  source_id uuid not null,
  curriculum_syllabus text,
  curriculum_school_id uuid references public.schools(id) on delete cascade,
  class_name text not null,
  subject text not null,
  lesson_id uuid references public.lessons(id) on delete cascade,
  file_url text not null,
  source_revision text not null,
  status text not null default 'processing' check (status in ('processing', 'completed', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint curriculum_diagram_sources_owner_check
    check (num_nonnulls(curriculum_syllabus, curriculum_school_id) = 1),
  constraint curriculum_diagram_sources_kind_scope_check
    check ((source_kind = 'unit_document' and lesson_id is not null) or
           (source_kind = 'question_bank' and lesson_id is null)),
  unique (source_kind, source_id, source_revision)
);
create index if not exists curriculum_diagram_sources_syllabus_idx
  on public.curriculum_diagram_sources(curriculum_syllabus) where curriculum_syllabus is not null;
create index if not exists curriculum_diagram_sources_school_idx
  on public.curriculum_diagram_sources(curriculum_school_id) where curriculum_school_id is not null;

create table if not exists public.curriculum_diagrams (
  id uuid primary key default gen_random_uuid(),
  source_record_id uuid not null references public.curriculum_diagram_sources(id) on delete cascade,
  lesson_id uuid references public.lessons(id) on delete cascade,
  page_number integer not null check (page_number > 0),
  bounds jsonb not null,
  description text not null,
  file_url text not null,
  bank_item_id uuid references public.curriculum_question_bank_items(id) on delete cascade,
  concept_title text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint curriculum_diagrams_lesson_link_check
    check ((bank_item_id is not null and lesson_id is not null and concept_title is null) or
           (bank_item_id is null and lesson_id is not null and nullif(btrim(concept_title), '') is not null)),
  unique (source_record_id, page_number, bounds)
);
create index if not exists curriculum_diagrams_lesson_idx
  on public.curriculum_diagrams(lesson_id, status) where lesson_id is not null;
create index if not exists curriculum_diagrams_question_idx
  on public.curriculum_diagrams(bank_item_id, status) where bank_item_id is not null;
create index if not exists curriculum_diagrams_source_idx
  on public.curriculum_diagrams(source_record_id, status);

alter table public.curriculum_diagram_sources enable row level security;
alter table public.curriculum_diagrams enable row level security;
revoke all on public.curriculum_diagram_sources from public, anon, authenticated;
revoke all on public.curriculum_diagrams from public, anon, authenticated;
grant select, insert, update, delete on public.curriculum_diagram_sources to service_role;
grant select, insert, update, delete on public.curriculum_diagrams to service_role;

commit;
