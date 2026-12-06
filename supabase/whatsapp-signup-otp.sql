drop function if exists public.claim_signup_email_otp(text, text, text, timestamptz);
drop function if exists public.verify_signup_email_otp(text, text, text);
drop table if exists public.signup_email_otps;

create table if not exists public.signup_whatsapp_otps (
  phone text primary key,
  email text not null,
  otp_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  last_sent_at timestamptz not null default now(),
  verified_at timestamptz
);

alter table public.signup_whatsapp_otps enable row level security;
revoke all on public.signup_whatsapp_otps from anon, authenticated;
grant all on public.signup_whatsapp_otps to service_role;

create or replace function public.claim_signup_whatsapp_otp(
  p_phone text,
  p_email text,
  p_otp_hash text,
  p_expires_at timestamptz
)
returns boolean
language sql
security definer
set search_path = public
as $$
  with claimed as (
    insert into public.signup_whatsapp_otps (phone, email, otp_hash, expires_at, attempts, last_sent_at, verified_at)
    values (p_phone, lower(p_email), p_otp_hash, p_expires_at, 0, now(), null)
    on conflict (phone) do update
      set email = excluded.email,
          otp_hash = excluded.otp_hash,
          expires_at = excluded.expires_at,
          attempts = 0,
          last_sent_at = now(),
          verified_at = null
      where public.signup_whatsapp_otps.last_sent_at <= now() - interval '60 seconds'
    returning 1
  )
  select exists (select 1 from claimed);
$$;

create or replace function public.verify_signup_whatsapp_otp(
  p_phone text,
  p_email text,
  p_otp_hash text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  otp public.signup_whatsapp_otps%rowtype;
begin
  select * into otp
  from public.signup_whatsapp_otps
  where phone = p_phone
  for update;

  if not found then return 'missing'; end if;
  if otp.email <> lower(p_email) then return 'email_mismatch'; end if;
  if otp.expires_at <= now() then return 'expired'; end if;
  if otp.attempts >= 5 then return 'locked'; end if;
  if otp.otp_hash <> p_otp_hash then
    update public.signup_whatsapp_otps
    set attempts = attempts + 1
    where phone = p_phone;
    return 'invalid';
  end if;

  update public.signup_whatsapp_otps
  set verified_at = coalesce(verified_at, now())
  where phone = p_phone;
  return 'verified';
end;
$$;

revoke all on function public.claim_signup_whatsapp_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.verify_signup_whatsapp_otp(text, text, text) from public, anon, authenticated;
grant execute on function public.claim_signup_whatsapp_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.verify_signup_whatsapp_otp(text, text, text) to service_role;
