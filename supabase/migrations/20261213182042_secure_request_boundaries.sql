ALTER FUNCTION public.get_pay_cycle_status(uuid) SECURITY INVOKER;
ALTER FUNCTION public.get_pay_cycle_status(uuid) SET search_path = '';
REVOKE ALL ON FUNCTION public.get_pay_cycle_status(uuid) FROM PUBLIC, anon, authenticated;

ALTER TABLE public.payment_accounts ADD CONSTRAINT payment_accounts_id_owner_key UNIQUE (account_id, user_id);
ALTER TABLE public.exempt_projects ADD CONSTRAINT exempt_projects_id_owner_key UNIQUE (project_id, user_id);
ALTER TABLE public.expense_projects ADD CONSTRAINT expense_projects_id_owner_key UNIQUE (project_id, user_id);
ALTER TABLE public.transactions ADD CONSTRAINT transactions_id_owner_key UNIQUE (transaction_id, user_id);

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS destination_account_id uuid;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_source_account_id_fkey;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_project_id_fkey;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_exempt_project_id_fkey;
ALTER TABLE public.grocery_trips DROP CONSTRAINT IF EXISTS grocery_trips_transaction_id_fkey;

ALTER TABLE public.transactions ADD CONSTRAINT transactions_source_account_owner_fkey
  FOREIGN KEY (source_account_id, user_id) REFERENCES public.payment_accounts(account_id, user_id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_destination_account_owner_fkey
  FOREIGN KEY (destination_account_id, user_id) REFERENCES public.payment_accounts(account_id, user_id) ON DELETE SET NULL (destination_account_id) NOT VALID;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_project_owner_fkey
  FOREIGN KEY (project_id, user_id) REFERENCES public.expense_projects(project_id, user_id) ON DELETE SET NULL (project_id) NOT VALID;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_exempt_project_owner_fkey
  FOREIGN KEY (exempt_project_id, user_id) REFERENCES public.exempt_projects(project_id, user_id) ON DELETE SET NULL (exempt_project_id) NOT VALID;
ALTER TABLE public.grocery_trips ADD CONSTRAINT grocery_trips_transaction_owner_fkey
  FOREIGN KEY (transaction_id, user_id) REFERENCES public.transactions(transaction_id, user_id) ON DELETE CASCADE NOT VALID;

ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_source_account_owner_fkey;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_destination_account_owner_fkey;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_project_owner_fkey;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_exempt_project_owner_fkey;
ALTER TABLE public.grocery_trips VALIDATE CONSTRAINT grocery_trips_transaction_owner_fkey;

CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.request_rate_limits (
  key text PRIMARY KEY CHECK (key ~ '^[0-9a-f]{64}$'),
  hits integer NOT NULL CHECK (hits > 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX request_rate_limits_expiry_idx ON private.request_rate_limits (expires_at);
ALTER TABLE private.request_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.request_rate_limits FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON private.request_rate_limits TO service_role;

CREATE FUNCTION public.consume_request_limits(p_rules jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  rule jsonb;
  checked_at timestamptz := clock_timestamp();
  hit_count integer;
  expiry timestamptz;
  max_hits integer;
  window_seconds integer;
  retry_after integer := 0;
BEGIN
  IF jsonb_typeof(p_rules) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rules) NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'Invalid rate limit rules';
  END IF;

  DELETE FROM private.request_rate_limits WHERE key IN (
    SELECT key FROM private.request_rate_limits WHERE expires_at < checked_at ORDER BY expires_at LIMIT 100
  );

  FOR rule IN SELECT value FROM jsonb_array_elements(p_rules) ORDER BY value->>'key' LOOP
    max_hits := (rule->>'max_requests')::integer;
    window_seconds := (rule->>'window_seconds')::integer;
    IF max_hits IS NULL OR max_hits NOT BETWEEN 1 AND 100000 OR window_seconds IS NULL OR window_seconds NOT BETWEEN 1 AND 86400 THEN
      RAISE EXCEPTION 'Invalid rate limit bounds';
    END IF;

    INSERT INTO private.request_rate_limits AS counters (key, hits, expires_at)
    VALUES (rule->>'key', 1, checked_at + make_interval(secs => window_seconds))
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN counters.expires_at <= checked_at THEN 1 ELSE least(counters.hits + 1, max_hits + 1) END,
      expires_at = CASE WHEN counters.expires_at <= checked_at THEN checked_at + make_interval(secs => window_seconds) ELSE counters.expires_at END
    RETURNING hits, expires_at INTO hit_count, expiry;

    IF hit_count > max_hits THEN
      retry_after := greatest(retry_after, ceil(extract(epoch FROM expiry - checked_at))::integer, 1);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('allowed', retry_after = 0, 'retry_after', retry_after);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_request_limits(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_request_limits(jsonb) TO service_role;

CREATE FUNCTION private.limit_grocery_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result jsonb;
BEGIN
  result := public.consume_request_limits(jsonb_build_array(
    jsonb_build_object('key', encode(sha256(convert_to('receipt:minute:' || NEW.user_id::text, 'UTF8')), 'hex'), 'max_requests', 60, 'window_seconds', 60),
    jsonb_build_object('key', encode(sha256(convert_to('receipt:day:' || NEW.user_id::text, 'UTF8')), 'hex'), 'max_requests', 1000, 'window_seconds', 86400)
  ));
  IF NOT (result->>'allowed')::boolean THEN
    RAISE SQLSTATE 'PGRST' USING
      MESSAGE = '{"code":"RATE_LIMITED","message":"Too many receipt writes. Please try again later.","details":null,"hint":null}',
      DETAIL = jsonb_build_object('status', 429, 'headers', jsonb_build_object('Retry-After', result->>'retry_after'))::text;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.limit_grocery_writes() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER limit_grocery_writes BEFORE INSERT OR UPDATE ON public.grocery_trips
  FOR EACH ROW EXECUTE FUNCTION private.limit_grocery_writes();

ALTER TABLE public.grocery_trips ADD CONSTRAINT grocery_store_name_length
  CHECK (length(store_name) BETWEEN 1 AND 120) NOT VALID;
ALTER TABLE public.grocery_trips ADD CONSTRAINT grocery_receipt_size
  CHECK (receipt_items IS NULL OR CASE WHEN jsonb_typeof(receipt_items) = 'array'
    THEN jsonb_array_length(receipt_items) <= 500 AND octet_length(receipt_items::text) <= 262144 ELSE false END) NOT VALID;
ALTER TABLE public.grocery_trips VALIDATE CONSTRAINT grocery_store_name_length;
ALTER TABLE public.grocery_trips VALIDATE CONSTRAINT grocery_receipt_size;
