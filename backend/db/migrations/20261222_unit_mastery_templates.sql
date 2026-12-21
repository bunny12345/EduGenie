begin;

create table if not exists public.unit_mastery_templates (
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  revision text not null,
  plan jsonb not null,
  primary key (lesson_id, revision)
);

alter table public.unit_mastery_templates enable row level security;
revoke all on public.unit_mastery_templates from public, anon, authenticated;
grant select, insert on public.unit_mastery_templates to service_role;

commit;
