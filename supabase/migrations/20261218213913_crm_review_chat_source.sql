-- Ticket imports retain attribution without writing to the sales ledger.
-- Historical and manually uploaded records have no source. Never expose
-- these private identifiers through the review API or retain them on deletion.
alter table public.crm_payment_reviews
  add column source_conversation_id text check (
    length(source_conversation_id) between 1 and 512 and source_conversation_id !~ '[[:space:][:cntrl:]]'
  ),
  add column source_ad_id text check (
    source_ad_id is null or (kind='sale' and source_conversation_id is not null and source_ad_id ~ '^[0-9]{8,32}$')
  );

create or replace function public.remove_crm_review(p_id uuid, p_kind text, p_folio bigint, p_proofs integer, p_marks timestamptz[])
returns text[] language plpgsql security invoker set search_path = '' as $$
declare
  item public.crm_payment_reviews%rowtype;
  paths text[];
  linked integer;
begin
  select * into item from public.crm_payment_reviews where id = p_id for update;
  if not found then raise exception using errcode='P0002', message='Review not found'; end if;
  if (item.kind, item.sequence_no) is distinct from (p_kind, p_folio) then
    raise exception using errcode='22023', message='Review does not match confirmation';
  end if;
  if item.removed_files is not null then return item.removed_files; end if;
  if array[item.confirmed_at, item.system_recorded_at, item.excel_recorded_at] is distinct from p_marks then
    raise exception using errcode='22023', message='Review marks changed';
  end if;

  with removed as (
    delete from public.crm_review_extra_proofs where target_id = p_id returning id, review_id
  )
  select array[item.folder::text || '/note', item.folder::text || '/proof'] ||
         coalesce(array_agg('extras/' || id::text), '{}'::text[]), count(review_id) + 1
    into paths, linked from removed;
  -- A mismatch aborts this transaction, including deletion of the proof rows.
  if linked is distinct from p_proofs then
    raise exception using errcode='22023', message='Review proofs changed';
  end if;
  update public.crm_payment_reviews set removed_files=paths, note_name='', proof_name='',
    source_conversation_id=null, source_ad_id=null,
    note_type='', proof_type='', confirmed_at=null, system_recorded_at=null, excel_recorded_at=null
    where id=p_id;
  return paths;
end;
$$;
revoke all on function public.remove_crm_review(uuid,text,bigint,integer,timestamptz[]) from public, anon, authenticated;
grant execute on function public.remove_crm_review(uuid,text,bigint,integer,timestamptz[]) to service_role;

create or replace function public.finish_crm_review_proofs(p_id uuid, p_batch uuid, p_count integer, p_new jsonb)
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
    insert into public.crm_payment_reviews (id,kind,folder,note_name,note_type,proof_name,proof_type,
      source_conversation_id,source_ad_id)
    values (p_id,p_new->>'kind',(p_new->>'folder')::uuid,p_new->>'note_name',p_new->>'note_type',
            p_new->>'proof_name',p_new->>'proof_type',p_new->>'source_conversation_id',p_new->>'source_ad_id')
    on conflict (id) do nothing;
    if not found then return false; end if;
  else
    perform 1 from public.crm_payment_reviews where id=p_id and removed_files is null for update;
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
