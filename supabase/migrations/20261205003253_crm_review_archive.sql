alter table public.crm_payment_reviews
  add column system_recorded_at timestamptz,
  add constraint crm_review_system_only_for_sales
    check (system_recorded_at is null or kind = 'sale'),
  add column is_archived boolean generated always as (
    confirmed_at is not null and
    case kind when 'sale' then system_recorded_at is not null
              when 'supplement' then excel_recorded_at is not null
              else false end
  ) stored;

create index crm_review_archive_queue_idx on public.crm_payment_reviews
  (kind, is_archived, sequence_no desc);
