-- 1. Enable pg_cron, pg_net, and Vault in Supabase Dashboard > Integrations.
-- 2. Add the same random value used for the Edge Function secret
--    INBOX_PROCESSOR_SECRET to Vault below. Do not commit real values here.
-- 3. Replace <project-ref> and <your-inbox-processor-secret> before running.

select vault.create_secret(
  'https://<project-ref>.supabase.co',
  'realtv_project_url'
);

select vault.create_secret(
  '<your-inbox-processor-secret>',
  'realtv_inbox_processor_secret'
);

select cron.schedule(
  'reawap-inbox-processor',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'realtv_project_url') || '/functions/v1/process-reawap-inbox',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-inbox-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'realtv_inbox_processor_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $$
);
