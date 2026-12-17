begin;

create table public.school_token_usage_daily (
  school_id uuid not null references public.schools(id) on delete cascade,
  usage_day date not null,
  input_tokens bigint not null check (input_tokens >= 0),
  output_tokens bigint not null check (output_tokens >= 0),
  primary key (school_id, usage_day)
);

alter table public.school_token_usage_daily enable row level security;
revoke all on public.school_token_usage_daily from public, anon, authenticated;
grant select, insert, update on public.school_token_usage_daily to service_role;

create function public.add_school_token_usage(p_school_id uuid, p_input_tokens bigint, p_output_tokens bigint)
returns void language sql set search_path = '' as $$
  insert into public.school_token_usage_daily as daily (school_id, usage_day, input_tokens, output_tokens)
  values (p_school_id, (now() at time zone 'UTC')::date, p_input_tokens, p_output_tokens)
  on conflict (school_id, usage_day) do update set
    input_tokens = daily.input_tokens + excluded.input_tokens,
    output_tokens = daily.output_tokens + excluded.output_tokens;
$$;

create function public.summarize_school_token_usage()
returns table (school_id uuid, input_tokens bigint, output_tokens bigint)
language sql stable set search_path = '' as $$
  select daily.school_id, sum(daily.input_tokens)::bigint, sum(daily.output_tokens)::bigint
  from public.school_token_usage_daily daily
  where daily.usage_day between (now() at time zone 'UTC')::date - 29 and (now() at time zone 'UTC')::date
  group by daily.school_id;
$$;

revoke all on function public.add_school_token_usage(uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.summarize_school_token_usage() from public, anon, authenticated;
grant execute on function public.add_school_token_usage(uuid, bigint, bigint) to service_role;
grant execute on function public.summarize_school_token_usage() to service_role;

commit;
