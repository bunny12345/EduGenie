begin;

-- Optional per-subject question-bank PDFs, owned by a syllabus library or one school
-- exactly like the textbook units they accompany. New tables only; nothing existing changes.
create table if not exists public.curriculum_question_banks (
  id uuid primary key default gen_random_uuid(),
  curriculum_syllabus text,
  curriculum_school_id uuid references public.schools(id) on delete cascade,
  class_name text not null check (nullif(btrim(class_name), '') is not null),
  subject text not null check (nullif(btrim(subject), '') is not null),
  file_name text not null,
  file_url text,
  file_size_bytes bigint,
  status text not null default 'processing' check (status in ('processing', 'completed', 'failed')),
  error_message text,
  question_count integer not null default 0 check (question_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint curriculum_question_banks_owner_check check (num_nonnulls(curriculum_syllabus, curriculum_school_id) = 1)
);
create index if not exists curriculum_question_banks_syllabus_idx
  on public.curriculum_question_banks(curriculum_syllabus) where curriculum_syllabus is not null;
create index if not exists curriculum_question_banks_school_idx
  on public.curriculum_question_banks(curriculum_school_id) where curriculum_school_id is not null;

create table if not exists public.curriculum_question_bank_items (
  id uuid primary key default gen_random_uuid(),
  bank_id uuid not null references public.curriculum_question_banks(id) on delete cascade,
  item_index integer not null check (item_index >= 0),
  page_number integer,
  question text not null,
  answer text,
  marks integer check (marks is null or marks > 0),
  unique (bank_id, item_index)
);

-- Each bank's questions segregated under one Unit's Mastery Path concepts. Insert-only:
-- a different concept list or generator revision is simply another row.
create table if not exists public.unit_question_bank_plans (
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  bank_id uuid not null references public.curriculum_question_banks(id) on delete cascade,
  concept_key text not null,
  plan jsonb not null,
  primary key (lesson_id, bank_id, concept_key)
);

-- "Teach me as a story" retellings, generated once per question and answer.
create table if not exists public.unit_question_bank_stories (
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  item_id text not null,
  source_hash text not null,
  story jsonb not null,
  primary key (lesson_id, item_id, source_hash)
);

alter table public.curriculum_question_banks enable row level security;
alter table public.curriculum_question_bank_items enable row level security;
alter table public.unit_question_bank_plans enable row level security;
alter table public.unit_question_bank_stories enable row level security;

revoke all on public.curriculum_question_banks from public, anon, authenticated;
revoke all on public.curriculum_question_bank_items from public, anon, authenticated;
revoke all on public.unit_question_bank_plans from public, anon, authenticated;
revoke all on public.unit_question_bank_stories from public, anon, authenticated;

grant select, insert, update, delete on public.curriculum_question_banks to service_role;
grant select, insert, delete on public.curriculum_question_bank_items to service_role;
grant select, insert, delete on public.unit_question_bank_plans to service_role;
grant select, insert on public.unit_question_bank_stories to service_role;

commit;
