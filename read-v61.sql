-- v61: keep cs_read(text) available to older offline clients.
begin;
create index if not exists cs_inspections_owner_id on public.inspections(lower(tech),id);

create or replace function public.cs_read_page(ticket text, after_id text, page_size integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  u public.team_users:=cs_private.who(ticket);
  rows_json jsonb;
  result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(s) order by s.id),'[]'::jsonb) into rows_json
  from (select i.id,i.tech,i.company,i.date,i.unit,i.status,i.updated_at
        from public.inspections i
        where (u.role='master' or lower(i.tech)=lower(u.username))
          and (after_id is null or i.id>after_id)
        order by i.id limit least(greatest(coalesce(page_size,64),1),128)) s;
  result:=jsonb_build_object('inspections',rows_json);
  if after_id is null then
    result:=result || jsonb_build_object(
      'companies',(select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.id),'[]') from public.companies c),
      'company_history',(select coalesce(jsonb_agg(snapshot),'[]') from cs_private.company_history),
      'deleted_companies',(select coalesce(jsonb_agg(id),'[]') from cs_private.deleted_companies),
      'deleted_inspections',(select coalesce(jsonb_agg(d.id),'[]') from cs_private.deleted_inspections d
        where u.role='master' or lower(d.tech)=lower(u.username)));
  end if;
  return result;
end $$;

create or replace function public.cs_read_inspection(ticket text, inspection_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket);
begin
  return (select (case when jsonb_typeof(i.payload)='object' then i.payload else '{}'::jsonb end)
    || jsonb_strip_nulls(jsonb_build_object('id',i.id,'tech',i.tech,'company',i.company,
       'date',i.date,'unit',i.unit,'status',i.status,'updated_at',i.updated_at))
    from public.inspections i where i.id=inspection_id and (u.role='master' or lower(i.tech)=lower(u.username)));
end $$;
revoke all on function public.cs_read_page(text,text,integer),public.cs_read_inspection(text,text) from public,anon,authenticated;
grant execute on function public.cs_read_page(text,text,integer),public.cs_read_inspection(text,text) to anon;
notify pgrst,'reload schema';
commit;
