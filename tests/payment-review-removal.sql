-- Run against a test database with the CRM review migrations applied.
begin;
do $$
declare
  review uuid := gen_random_uuid();
  folder_id uuid := gen_random_uuid();
  extra uuid := gen_random_uuid();
  folio bigint;
  marks timestamptz[] := array[null,null,null]::timestamptz[];
  paths text[];
begin
  insert into public.crm_payment_reviews(id,kind,folder,note_name,note_type,proof_name,proof_type)
    values(review,'sale',folder_id,'Nota','image/png','Pago','application/pdf') returning sequence_no into folio;
  insert into public.crm_review_extra_proofs(id,target_id,review_id,batch_id,position,name,type,digest,linked_at)
    values(extra,review,review,gen_random_uuid(),1,'Segundo pago','image/png','test',now());

  begin
    perform public.remove_crm_review(review,'sale',folio,1,marks);
    raise exception 'Stale proof count accepted';
  exception when invalid_parameter_value then null;
  end;
  if not exists (select from public.crm_review_extra_proofs where id=extra and review_id=review) then
    raise exception 'Rejected confirmation removed an attachment';
  end if;
  paths := public.remove_crm_review(review,'sale',folio,2,marks);
  if paths is distinct from array[folder_id::text||'/note',folder_id::text||'/proof','extras/'||extra::text]
     or exists (select from public.crm_review_extra_proofs where review_id=review)
     or paths is distinct from public.remove_crm_review(review,'sale',folio,2,marks) then
    raise exception 'Wrong cleanup manifest or unsafe retry';
  end if;
  begin
    perform public.finish_crm_review_proofs(review,gen_random_uuid(),1,null);
    raise exception 'Removed folio still accepts proofs';
  exception when no_data_found then null;
  end;
  update public.crm_payment_reviews set removed_files='{}' where id=review;
  if public.remove_crm_review(review,'sale',folio,2,marks) is distinct from '{}'::text[] then
    raise exception 'Retry resurrected a removed folio';
  end if;
end;
$$;
rollback;
