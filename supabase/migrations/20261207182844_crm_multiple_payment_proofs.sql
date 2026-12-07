create table public.crm_review_extra_proofs (
  id uuid primary key,
  target_id uuid not null,
  review_id uuid references public.crm_payment_reviews(id),
  batch_id uuid not null,
  position integer not null check (position >= 1),
  name text not null,
  type text not null,
  digest text not null,
  created_at timestamptz not null default now(),
  linked_at timestamptz,
  discarded boolean not null default false,
  unique (batch_id, position),
  check (review_id is null or (review_id = target_id and not discarded)),
  check ((review_id is null) = (linked_at is null))
);
create index crm_review_extra_by_folio on public.crm_review_extra_proofs (review_id, linked_at, position);
create index crm_review_extra_unlinked on public.crm_review_extra_proofs (created_at) where review_id is null;
alter table public.crm_review_extra_proofs enable row level security;
revoke all on public.crm_review_extra_proofs from public, anon, authenticated;
grant select, insert, update, delete on public.crm_review_extra_proofs to service_role;

-- Link a complete selection in one transaction. A retry of a new folio
-- never adds documents to an existing folio; only the reviewer's append route does.
create function public.finish_crm_review_proofs(p_id uuid, p_batch uuid, p_count integer, p_new jsonb)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  attached integer;
begin
  if p_count is null or p_count < 1 or p_batch is null then
    raise exception using errcode='22023', message='Invalid proof batch';
  end if;
  if p_new is not null then
    insert into public.crm_payment_reviews (id,kind,folder,note_name,note_type,proof_name,proof_type)
    values (p_id,p_new->>'kind',(p_new->>'folder')::uuid,p_new->>'note_name',p_new->>'note_type',
            p_new->>'proof_name',p_new->>'proof_type')
    on conflict (id) do nothing;
    if not found then return false; end if;
  else
    perform 1 from public.crm_payment_reviews where id=p_id for update;
    if not found then raise exception using errcode='P0002', message='Review not found'; end if;
  end if;

  update public.crm_review_extra_proofs
    set review_id=p_id, linked_at=coalesce(linked_at,statement_timestamp())
    where batch_id=p_batch and target_id=p_id and position between 1 and p_count
      and not discarded and (review_id is null or review_id=p_id);
  get diagnostics attached = row_count;
  if attached <> p_count then
    raise exception using errcode='22023', message='Incomplete proof batch';
  end if;
  return true;
end;
$$;
revoke all on function public.finish_crm_review_proofs(uuid,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.finish_crm_review_proofs(uuid,uuid,integer,jsonb) to service_role;
