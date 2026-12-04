begin;

create table if not exists public.student_absence_email_deliveries (
  id text primary key,
  school_id text not null,
  student_id text not null,
  absence_date date not null,
  status text not null check (status in ('sending', 'sent', 'failed')),
  attempts integer not null check (attempts > 0),
  attempted_at timestamptz not null,
  retry_at timestamptz not null,
  sent_at timestamptz,
  last_error text,
  unique (school_id, student_id, absence_date)
);

alter table public.student_absence_email_deliveries enable row level security;
revoke all on public.student_absence_email_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.student_absence_email_deliveries to service_role;

commit;
