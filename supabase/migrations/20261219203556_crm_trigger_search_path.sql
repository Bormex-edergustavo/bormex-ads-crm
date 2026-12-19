-- Both CRM triggers resolve only PostgreSQL built-ins. Keep the invoker
-- permissions and restrict name lookup independently of the calling session.
alter function public.bormex_preserve_meta_spend_history() set search_path = pg_catalog;
alter function public.bormex_touch_updated_at() set search_path = pg_catalog;
