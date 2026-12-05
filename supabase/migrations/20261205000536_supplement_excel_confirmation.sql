alter table public.crm_payment_reviews
  add column excel_recorded_at timestamptz,
  add constraint crm_reviews_excel_only_for_supplements
    check (excel_recorded_at is null or kind = 'supplement');
