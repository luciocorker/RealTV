-- Normalize WhatsApp numbers consistently and prevent more than one account
-- from using the same number. Existing duplicates are removed from both
-- public.users and auth.users, keeping the account with the latest expiry.
-- The signup-session table stores no passwords; a password is submitted only
-- when the account is created.

create or replace function public.normalize_whatsapp_number(phone text)
returns text
language sql
immutable
strict
parallel safe
as $$
  select case
    when digits like '00%' then substring(digits from 3)
    when digits like '0%' then '27' || substring(digits from 2)
    when length(digits) = 9 and left(digits, 1) in ('6', '7', '8') then '27' || digits
    else digits
  end
  from (select regexp_replace(phone, '[^0-9]', '', 'g') as digits) normalized;
$$;

do $$
declare
  duplicate_user_id uuid;
  removed_count integer := 0;
begin
  for duplicate_user_id in
    with ranked_accounts as (
      select
        id,
        row_number() over (
          partition by public.normalize_whatsapp_number(whatsapp_number)
          order by expiration_date desc nulls last, created_at asc nulls last, id
        ) as account_rank
      from public.users
      where whatsapp_number is not null
        and regexp_replace(whatsapp_number, '[^0-9]', '', 'g') <> ''
    )
    select id
    from ranked_accounts
    where account_rank > 1
  loop
    delete from public.users where id = duplicate_user_id;
    delete from auth.users where id = duplicate_user_id;
    removed_count := removed_count + 1;
  end loop;

  raise notice 'Removed % duplicate account(s), retaining the account with the latest subscription expiry for each number', removed_count;
end;
$$;

create unique index if not exists users_whatsapp_number_normalized_uidx
  on public.users (public.normalize_whatsapp_number(whatsapp_number))
  where whatsapp_number is not null
    and regexp_replace(whatsapp_number, '[^0-9]', '', 'g') <> '';

create table if not exists public.reawap_account_signup_sessions (
  whatsapp_number text primary key,
  stage text not null check (stage in ('collect_name', 'collect_email', 'collect_password', 'collect_reset_password', 'completed')),
  flow text not null default 'signup' check (flow in ('signup', 'password_reset')),
  customer_name text,
  email text,
  user_id uuid,
  completed_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.reawap_account_signup_sessions
  add column if not exists flow text not null default 'signup';
alter table public.reawap_account_signup_sessions
  add column if not exists user_id uuid;

-- Upgrade sessions created by the earlier combined name-and-email prompt.
alter table public.reawap_account_signup_sessions
  drop constraint if exists reawap_account_signup_sessions_stage_check;
alter table public.reawap_account_signup_sessions
  drop constraint if exists reawap_account_signup_sessions_flow_check;

update public.reawap_account_signup_sessions
set stage = case
  when customer_name is not null and email is not null then 'collect_password'
  else 'collect_name'
end
where stage = 'collect_profile';

alter table public.reawap_account_signup_sessions
  add constraint reawap_account_signup_sessions_stage_check
  check (stage in ('collect_name', 'collect_email', 'collect_password', 'collect_reset_password', 'completed'));
alter table public.reawap_account_signup_sessions
  add constraint reawap_account_signup_sessions_flow_check
  check (flow in ('signup', 'password_reset'));

alter table public.reawap_account_signup_sessions enable row level security;

-- Edge Functions use the service role. No client-side access policies are added.
revoke all on public.reawap_account_signup_sessions from anon, authenticated;
grant all on public.reawap_account_signup_sessions to service_role;
