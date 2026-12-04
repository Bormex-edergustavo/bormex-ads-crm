create table public.crm_review_access (
  digest text primary key check (length(digest) = 64),
  access_role text not null check (access_role in ('reviewer','uploader'))
);
create table public.crm_payment_reviews (
  id uuid primary key,
  sequence_no bigint generated always as identity unique,
  kind text not null check (kind in ('sale','supplement')),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  folder uuid not null unique,
  note_name text not null,
  proof_name text not null,
  note_type text not null,
  proof_type text not null
);
create index crm_review_queue_idx on public.crm_payment_reviews
  (kind, (confirmed_at is null), sequence_no desc);
alter table public.crm_review_access enable row level security;
alter table public.crm_payment_reviews enable row level security;
revoke all on public.crm_review_access, public.crm_payment_reviews from public, anon, authenticated;
grant select on public.crm_review_access to service_role;
grant select, insert, update on public.crm_payment_reviews to service_role;
grant usage on sequence public.crm_payment_reviews_sequence_no_seq to service_role;
insert into storage.buckets (id, name, public, file_size_limit)
values ('crm-payment-reviews','crm-payment-reviews',false,16777216);
