ALTER TABLE public.grocery_trips
  ALTER COLUMN final_settled_total DROP NOT NULL;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS transactions_user_date_created_idx
  ON public.transactions (user_id, transaction_date DESC, created_at DESC);
