BEGIN;

-- Keep the starting balance and the trigger installation in one transaction.
LOCK TABLE public.exempt_projects IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.project_funding_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0 AND amount <= 9999999999.99),
  entry_type text NOT NULL DEFAULT 'contribution' CHECK (entry_type IN ('contribution', 'opening_balance')),
  recorded_at timestamptz DEFAULT clock_timestamp(),
  CONSTRAINT project_funding_history_owner_fkey
    FOREIGN KEY (project_id, user_id) REFERENCES public.exempt_projects(project_id, user_id) ON DELETE CASCADE,
  CONSTRAINT project_funding_history_timestamp_check CHECK (
    (entry_type = 'contribution' AND recorded_at IS NOT NULL)
    OR (entry_type = 'opening_balance' AND recorded_at IS NULL)
  )
);

CREATE INDEX project_funding_history_owner_project_date_idx
  ON public.project_funding_history (user_id, project_id, recorded_at DESC NULLS LAST, id DESC);

ALTER TABLE public.project_funding_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can read their own project funding history"
  ON public.project_funding_history FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- Entries are written only by the project trigger, never by an API client.
REVOKE ALL ON public.project_funding_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.project_funding_history TO authenticated;
GRANT ALL ON public.project_funding_history TO service_role;

-- Older deposits have no recorded dates. Preserve their total without inventing dates.
INSERT INTO public.project_funding_history (project_id, user_id, amount, entry_type, recorded_at)
SELECT project_id, user_id, saved_amount, 'opening_balance', NULL
FROM public.exempt_projects WHERE saved_amount > 0;

CREATE FUNCTION private.record_project_funding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  added_amount numeric;
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL AND NEW.user_id <> (SELECT auth.uid()) THEN
    RAISE EXCEPTION 'Project owner does not match the authenticated user' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    added_amount := NEW.saved_amount;
  ELSE
    added_amount := NEW.saved_amount - OLD.saved_amount;
  END IF;

  IF added_amount > 0 THEN
    INSERT INTO public.project_funding_history (project_id, user_id, amount)
    VALUES (NEW.project_id, NEW.user_id, added_amount);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.record_project_funding() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER record_project_initial_funding
  AFTER INSERT ON public.exempt_projects
  FOR EACH ROW EXECUTE FUNCTION private.record_project_funding();

CREATE TRIGGER record_project_added_funding
  AFTER UPDATE OF saved_amount ON public.exempt_projects
  FOR EACH ROW WHEN (NEW.saved_amount > OLD.saved_amount)
  EXECUTE FUNCTION private.record_project_funding();

COMMIT;
