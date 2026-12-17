begin;

alter table public.schools add column if not exists syllabus text;

commit;
