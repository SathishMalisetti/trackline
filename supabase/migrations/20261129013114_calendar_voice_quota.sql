begin;

create table public.calendar_voice_quota (
  family_id text primary key references public.families(id) on delete cascade,
  usage_day date not null,
  used integer not null check (used between 1 and 20)
);

alter table public.calendar_voice_quota enable row level security;
revoke all on table public.calendar_voice_quota from public, anon, authenticated;
grant select, insert, update on table public.calendar_voice_quota to service_role;

create function public.claim_calendar_voice_request(p_family_id text)
returns integer
language sql
security invoker
set search_path = ''
as $$
  insert into public.calendar_voice_quota as quota (family_id, usage_day, used)
  values (p_family_id, (now() at time zone 'Australia/Melbourne')::date, 1)
  on conflict (family_id) do update
    set usage_day = excluded.usage_day,
        used = case when quota.usage_day = excluded.usage_day then quota.used + 1 else 1 end
    where quota.usage_day < excluded.usage_day
       or (quota.usage_day = excluded.usage_day and quota.used < 20)
  returning 20 - used;
$$;

revoke all on function public.claim_calendar_voice_request(text) from public, anon, authenticated;
grant execute on function public.claim_calendar_voice_request(text) to service_role;

commit;
