-- Manual receipt totals are independent of known item prices and ledger spending.
ALTER TABLE public.grocery_trips
  DROP CONSTRAINT IF EXISTS valid_receipt_math;

ALTER TABLE public.grocery_trips
  ADD CONSTRAINT grocery_final_total_valid CHECK (
    final_settled_total IS NULL OR (
      final_settled_total > 0 AND final_settled_total <= 99999999.99
    )
  ) NOT VALID;

ALTER TABLE public.grocery_trips
  VALIDATE CONSTRAINT grocery_final_total_valid;
