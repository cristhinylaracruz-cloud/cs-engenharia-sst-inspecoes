-- Subitems, photos and signatures are stored in inspections.payload.
-- The channel carries only an invalidation. cs_read enforces session access.
begin;
create or replace function cs_private.notify_realtime()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform realtime.send('{}'::jsonb,'changed','conformare-changes',false);
  return null;
end $$;
revoke all on function cs_private.notify_realtime() from public,anon,authenticated;
drop trigger if exists cs_realtime_changed on public.inspections;
create trigger cs_realtime_changed after insert or update or delete on public.inspections
for each statement execute function cs_private.notify_realtime();
drop trigger if exists cs_realtime_changed on public.companies;
create trigger cs_realtime_changed after insert or update or delete on public.companies
for each statement execute function cs_private.notify_realtime();
commit;
