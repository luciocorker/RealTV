-- Enable the extensions used by Supabase Cron, pg_net, and Vault.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- Before running this file, add a Vault secret named
-- `realtv_inbox_processor_secret` with the same value as the
-- `INBOX_PROCESSOR_SECRET` Edge Function secret.
-- The secret value is deliberately not stored in this SQL file.

select cron.schedule(
  'reawap-inbox-processor',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://bdtgjltygenmxlrifeds.supabase.co/functions/v1/process-reawap-inbox',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-inbox-secret', (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'realtv_inbox_processor_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $$
);
