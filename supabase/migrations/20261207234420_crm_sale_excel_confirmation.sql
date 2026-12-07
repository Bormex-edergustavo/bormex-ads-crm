-- Keep the stored archive status of records closed under the previous rules.
alter table public.crm_payment_reviews
  drop constraint crm_reviews_excel_only_for_supplements,
  alter column is_archived drop expression;

create function public.set_crm_review_archive_status()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (new.kind, new.confirmed_at, new.system_recorded_at, new.excel_recorded_at)
       is not distinct from
       (old.kind, old.confirmed_at, old.system_recorded_at, old.excel_recorded_at) then
      new.is_archived := old.is_archived;
      return new;
    end if;
  end if;
  new.is_archived := new.confirmed_at is not null
    and new.excel_recorded_at is not null
    and (new.kind = 'supplement' or new.system_recorded_at is not null);
  return new;
end;
$$;
revoke all on function public.set_crm_review_archive_status() from public, anon, authenticated;

create trigger crm_review_archive_status
before insert or update on public.crm_payment_reviews
for each row execute function public.set_crm_review_archive_status();
