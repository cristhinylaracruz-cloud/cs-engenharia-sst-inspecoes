begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists cs_private;
revoke all on schema cs_private from public, anon, authenticated;

create table if not exists cs_private.sessions (
  digest bytea primary key,
  username text not null,
  expires timestamptz not null
);

create table if not exists cs_private.deleted_inspections (
  id text primary key,
  tech text
);

create unique index if not exists cs_companies_id_uq on public.companies(id);
create table if not exists cs_private.deleted_companies (id text primary key);
create table if not exists cs_private.company_history (
  id text not null, name text not null, snapshot jsonb not null, primary key(id,name)
);
create unique index if not exists cs_inspections_id_uq on public.inspections(id);
create unique index if not exists cs_users_login_uq on public.team_users(lower(username));

alter table public.companies enable row level security;
alter table public.inspections enable row level security;
alter table public.team_users enable row level security;
revoke all on public.companies, public.inspections, public.team_users
  from public, anon, authenticated;

create or replace function cs_private.who(ticket text)
returns public.team_users language plpgsql security definer set search_path='' as $$
declare u public.team_users;
begin
  select t.* into u from public.team_users t
  join cs_private.sessions s on s.username=t.username
  where s.digest=sha256(convert_to(ticket,'UTF8')) and s.expires>now()
    and lower(t.username) in ('gabriel','marcia','jhon')
    and t.role in ('master','tech');
  if not found then raise insufficient_privilege using message = 'CS_SESSION_INVALID'; end if;
  return u;
end $$;

create or replace function public.cs_login(username text, pass text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u public.team_users; token text; valid boolean;
begin
  select t.* into u from public.team_users t
  where lower(t.username)=lower($1) and lower(t.username) in ('gabriel','marcia','jhon')
    and t.role in ('master','tech') for update;
  if not found or pass is null or octet_length(pass) not between 4 and 72
    then return 'false'::jsonb; end if;
  if u.password_hash ~ '^\$2[aby]\$' then
    valid := extensions.crypt(pass,overlay(u.password_hash placing 'a' from 3 for 1))
             = overlay(u.password_hash placing 'a' from 3 for 1);
  elsif u.password_hash ~ '^[0-9A-Fa-f]{64}$' then
    valid := encode(sha256(convert_to(pass,'UTF8')),'hex')=lower(u.password_hash);
    if valid then
      update public.team_users set password_hash=extensions.crypt(pass,extensions.gen_salt('bf',10)),
        updated_at=now() where team_users.username=u.username;
    end if;
  end if;
  if valid is not true then return 'false'::jsonb; end if;
  token := encode(extensions.gen_random_bytes(32),'hex');
  delete from cs_private.sessions where expires<=now();
  insert into cs_private.sessions (digest, username, expires) values(sha256(convert_to(token,'UTF8')),u.username,now()+interval '7 days');
  return jsonb_build_object('token',token,'role',u.role);
end $$;

create or replace function public.cs_read(ticket text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket);
begin
  return jsonb_build_object(
    'deleted_companies',(select coalesce(jsonb_agg(id),'[]') from cs_private.deleted_companies),
    'company_history',(select coalesce(jsonb_agg(snapshot),'[]') from cs_private.company_history),
    'deleted_inspections',(select coalesce(jsonb_agg(d.id),'[]')
      from cs_private.deleted_inspections d where u.role='master' or lower(d.tech)=lower(u.username)),
    'companies',(select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.id),'[]')
                 from public.companies c),
    'inspections',(select coalesce(jsonb_agg(
      (case when jsonb_typeof(i.payload)='object' then i.payload else '{}'::jsonb end)
      || jsonb_strip_nulls(to_jsonb(i)-'payload') order by i.updated_at,i.id),'[]')
      from public.inspections i where u.role='master' or lower(i.tech)=lower(u.username))
  );
end $$;

create or replace function public.cs_save(ticket text, kind text, record_data jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket); rid text:=record_data->>'id';
  previous jsonb; removed jsonb; remaining jsonb;
begin
  if nullif(btrim(rid),'') is null then raise exception 'ID em falta'; end if;
  if kind='companies' then
    perform pg_advisory_xact_lock(hashtextextended(rid,1));
    if exists(select 1 from cs_private.deleted_companies where id=rid) then return false; end if;
    insert into cs_private.company_history
      select c.id,c.name,to_jsonb(c) from public.companies c where c.id=rid
      and c.name is distinct from record_data->>'name' on conflict do nothing;
    insert into public.companies(id,name,cnpj,address,created_at)
    values(rid,record_data->>'name',record_data->>'cnpj',record_data->>'address',now())
    on conflict(id) do update set name=excluded.name,cnpj=excluded.cnpj,address=excluded.address;
  elsif kind='inspections' and (u.role='master' or lower(record_data->>'tech')=lower(u.username)) then
    perform pg_advisory_xact_lock(hashtextextended(rid,0));
    if exists(select 1 from cs_private.deleted_inspections where id=rid) then return true; end if;
    select payload into previous from public.inspections where id=rid;
    select jsonb_agg(distinct value) into removed from jsonb_array_elements(
      coalesce(previous->'deletedEnvironmentIds','[]') || coalesce(record_data->'deletedEnvironmentIds','[]'));
    if removed is not null then
      select jsonb_agg(env order by pos) into remaining
        from jsonb_array_elements(record_data->'environments') with ordinality as entries(env,pos)
        where not (removed ? coalesce(env->>'id','legacy-' || (pos-1)::text));
      if remaining is null then raise exception 'A inspeção deve manter pelo menos um ambiente'; end if;
      record_data:=record_data || jsonb_build_object('environments',remaining,'deletedEnvironmentIds',removed);
    end if;
    insert into public.inspections as i(id,company,date,unit,tech,status,payload,updated_at)
    values(rid,record_data->>'company',record_data->>'date',record_data->>'unit',
           record_data->>'tech',record_data->>'status',record_data,now())
    on conflict(id) do update set company=excluded.company,date=excluded.date,unit=excluded.unit,
      tech=excluded.tech,status=excluded.status,payload=excluded.payload,updated_at=now()
    where u.role='master' or lower(i.tech)=lower(u.username);
    if not found then raise insufficient_privilege; end if;
  else raise insufficient_privilege;
  end if;
  return true;
end $$;

drop function if exists public.cs_delete_inspection(text,text);
create or replace function public.cs_delete_company(ticket text, company_id text, snapshot jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket);
begin
  perform pg_advisory_xact_lock(hashtextextended(company_id,1));
  insert into cs_private.company_history
    select c.id,c.name,to_jsonb(c) from public.companies c where c.id=company_id on conflict do nothing;
  if snapshot->>'id'=company_id and snapshot->>'name' is not null then
    insert into cs_private.company_history values(company_id,snapshot->>'name',snapshot) on conflict do nothing;
  end if;
  insert into cs_private.deleted_companies values(company_id) on conflict do nothing;
  delete from public.companies where id=company_id;
  return true;
end $$;
revoke all on function public.cs_delete_company(text,text,jsonb) from public;
grant execute on function public.cs_delete_company(text,text,jsonb) to anon;
create or replace function public.cs_delete_inspection(ticket text, inspection_id text, inspection_owner text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket); owner_name text;
begin
  perform pg_advisory_xact_lock(hashtextextended(inspection_id,0));
  select i.tech into owner_name from public.inspections i where i.id=inspection_id for update;
  if not found then
    select d.tech into owner_name from cs_private.deleted_inspections d where d.id=inspection_id;
    if not found then owner_name:=coalesce(nullif(inspection_owner,''),u.username); end if;
  end if;
  if u.role<>'master' and lower(owner_name) is distinct from lower(u.username) then raise insufficient_privilege; end if;
  insert into cs_private.deleted_inspections(id,tech) values(inspection_id,owner_name) on conflict(id) do nothing;
  delete from public.inspections where id=inspection_id;
  return true;
end $$;

revoke all on function public.cs_delete_inspection(text,text,text) from public;
grant execute on function public.cs_delete_inspection(text,text,text) to anon;

create or replace function public.cs_password(ticket text, pass text)
returns boolean language plpgsql security definer set search_path='' as $$
declare u public.team_users:=cs_private.who(ticket);
begin
  if pass is null or length(pass)<4 or octet_length(pass)>72 then raise exception 'Senha inválida'; end if;
  update public.team_users set password_hash=extensions.crypt(pass,extensions.gen_salt('bf',10)),
    updated_at=now() where username=u.username;
  delete from cs_private.sessions where username=u.username and digest<>sha256(convert_to(ticket,'UTF8'));
  return true;
end $$;

revoke all on function public.cs_login(text,text), public.cs_read(text),
  public.cs_save(text,text,jsonb), public.cs_password(text,text) from public;
grant execute on function public.cs_login(text,text), public.cs_read(text),
  public.cs_save(text,text,jsonb), public.cs_password(text,text) to anon;
notify pgrst, 'reload schema';
commit;
