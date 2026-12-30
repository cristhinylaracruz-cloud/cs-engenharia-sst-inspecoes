begin;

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

revoke all on function public.cs_login(text,text) from public;
grant execute on function public.cs_login(text,text) to anon;

notify pgrst, 'reload schema';
commit;
