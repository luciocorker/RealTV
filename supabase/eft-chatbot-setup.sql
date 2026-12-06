-- EFT chatbot orders and signed Reawap webhook inbox.
-- Run in the Supabase SQL Editor before deploying the related Edge Functions.

CREATE TABLE IF NOT EXISTS public.eft_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_email text,
  customer_whatsapp text NOT NULL,
  source_message_id text UNIQUE,
  product_id text NOT NULL,
  product_name text NOT NULL,
  amount numeric(10,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'ZAR',
  plan_id text,
  subscription_days integer CHECK (subscription_days IS NULL OR subscription_days > 0),
  status text NOT NULL DEFAULT 'awaiting_payment'
    CHECK (status IN ('awaiting_payment', 'proof_received', 'needs_review', 'approval_processing', 'approved', 'rejected', 'cancelled')),
  proof_message_id text UNIQUE,
  proof_storage_path text,
  proof_content_type text,
  proof_extracted_order_number text,
  proof_extracted_amount numeric(10,2),
  proof_check_status text
    CHECK (proof_check_status IS NULL OR proof_check_status IN ('matched', 'mismatch', 'unreadable')),
  proof_check_notes text,
  approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  approval_method text CHECK (approval_method IS NULL OR approval_method IN ('admin', 'automatic')),
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'approved' OR (
    approved_at IS NOT NULL AND approval_method IS NOT NULL AND
    (approval_method = 'automatic' OR approved_by IS NOT NULL)
  ))
);

CREATE INDEX IF NOT EXISTS eft_orders_review_queue_idx
  ON public.eft_orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS eft_orders_whatsapp_idx
  ON public.eft_orders (customer_whatsapp, created_at DESC);

CREATE TABLE IF NOT EXISTS public.eft_payment_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reawap_message_id text NOT NULL UNIQUE,
  customer_whatsapp text NOT NULL,
  message_text text,
  storage_path text,
  content_type text,
  order_id uuid REFERENCES public.eft_orders(id) ON DELETE SET NULL,
  extracted_order_number text,
  extracted_amount numeric(10,2),
  ai_confidence numeric(4,3) CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1)),
  ai_summary text,
  auto_credited boolean NOT NULL DEFAULT false,
  auto_credit_error text,
  check_status text NOT NULL DEFAULT 'unreadable'
    CHECK (check_status IN ('matched', 'mismatch', 'unreadable', 'unmatched_order')),
  check_notes text,
  status text NOT NULL DEFAULT 'needs_review'
    CHECK (status IN ('needs_review', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS eft_payment_proofs_review_idx
  ON public.eft_payment_proofs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reawap_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'processed', 'ignored', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  processing_started_at timestamptz,
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS reawap_webhook_pending_idx
  ON public.reawap_webhook_events (received_at)
  WHERE status IN ('pending', 'failed');

ALTER TABLE public.eft_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eft_payment_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reawap_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.eft_orders FROM anon, authenticated;
REVOKE ALL ON public.eft_payment_proofs FROM anon, authenticated;
REVOKE ALL ON public.reawap_webhook_events FROM anon, authenticated;

INSERT INTO storage.buckets (id, name, public)
VALUES ('eft-payment-proofs', 'eft-payment-proofs', false)
ON CONFLICT (id) DO NOTHING;

-- Proof files and queue records are accessed only by service-role Edge Functions.
