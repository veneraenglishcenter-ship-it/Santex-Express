-- SANTEX EXPRESS (onlayn) - Supabase bazasi
-- Supabase > SQL Editor > New query > shu faylning HAMMASINI qo'ying > Run.
-- Qayta ishga tushirsa ham ma'lumot o'chmaydi. Eski app_data jadvaliga tegilmaydi.
-- Oxirida "O'RNATISH KODI" chiqadi - saytda birinchi marta shu kod so'raladi.

create extension if not exists pgcrypto with schema extensions;

-- ================= JADVALLAR =================
create table if not exists public.santex_rec(
  coll text not null, id text not null, data jsonb not null,
  ver bigint not null, deleted boolean not null default false,
  seq bigint generated always as identity,
  primary key(coll, id));
create index if not exists santex_rec_ver on public.santex_rec(ver);
create index if not exists santex_rec_seq on public.santex_rec(seq);
create table if not exists public.santex_kv(k text primary key, v text not null);
create table if not exists public.santex_users(
  id bigint generated always as identity primary key,
  login text not null, name text not null,
  role text not null check (role in ('admin','kassir')),
  hash text not null, fails int not null default 0, locked_until timestamptz);
create unique index if not exists santex_users_login on public.santex_users(lower(login));
create table if not exists public.santex_sessions(
  token text primary key,
  user_id bigint not null references public.santex_users(id) on delete cascade,
  expires timestamptz not null);
create table if not exists public.santex_batches(id text primary key, created timestamptz not null default now());

-- Jadvallarga to'g'ridan-to'g'ri hech kim kira olmaydi, faqat pastdagi funksiyalar orqali.
alter table public.santex_rec enable row level security;
alter table public.santex_kv enable row level security;
alter table public.santex_users enable row level security;
alter table public.santex_sessions enable row level security;
alter table public.santex_batches enable row level security;
revoke all on public.santex_rec, public.santex_kv, public.santex_users, public.santex_sessions, public.santex_batches from anon, authenticated;

insert into public.santex_kv values ('ver','0'), ('epoch','boshi') on conflict do nothing;
insert into public.santex_kv values ('setup_code', upper(substr(md5(gen_random_uuid()::text),1,8))) on conflict do nothing;

-- ================= ICHKI YORDAMCHILAR =================
create or replace function public.santex__kv(p_k text) returns text language sql stable security definer set search_path = public as
$$ select v from santex_kv where k = p_k $$;

create or replace function public.santex__num(j jsonb) returns numeric language sql immutable as
$$ select case when jsonb_typeof(j) = 'number' and abs((j #>> '{}')::numeric) < 1e15 then (j #>> '{}')::numeric else 0 end $$;

create or replace function public.santex__clean(n numeric) returns jsonb language sql immutable as
$$ select to_jsonb(trim_scale(round(n, 3))) $$;

create or replace function public.santex__lock() returns void language sql as
$$ select pg_advisory_xact_lock(hashtext('santex')) $$;

create or replace function public.santex__pub(u public.santex_users) returns jsonb language sql immutable as
$$ select jsonb_build_object('id', u.id, 'login', u.login, 'name', u.name, 'role', u.role) $$;

create or replace function public.santex__hash(p_token text) returns text language sql immutable set search_path = public, extensions as
$$ select encode(digest(coalesce(p_token,''), 'sha256'), 'hex') $$;

create or replace function public.santex__user(p_token text, p_admin boolean default false)
returns public.santex_users language plpgsql security definer set search_path = public as $$
declare u santex_users;
begin
  select su.* into u from santex_sessions s join santex_users su on su.id = s.user_id
   where s.token = santex__hash(p_token) and s.expires > now();
  if u.id is null then raise sqlstate 'PT401' using message = 'Qaytadan kiring.'; end if;
  if p_admin and u.role <> 'admin' then raise sqlstate 'PT403' using message = 'Bu amal uchun administrator huquqi kerak.'; end if;
  return u;
end $$;

create or replace function public.santex__session(p_uid bigint) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(gen_random_bytes(32), 'hex');
begin
  delete from santex_sessions where expires < now();
  insert into santex_sessions values (santex__hash(t), p_uid, now() + interval '90 days');
  return t;
end $$;

-- Kassirga tannarx yuborilmaydi
create or replace function public.santex__role(p_coll text, p_rec jsonb, p_role text) returns jsonb language sql immutable as $$
  select case
    when p_role = 'admin' then p_rec
    when p_coll = 'products' then p_rec - 'cost'
    when p_coll in ('orders','returns') then jsonb_set(p_rec, '{items}',
      coalesce((select jsonb_agg(i - 'cost' order by n) from jsonb_array_elements(p_rec->'items') with ordinality a(i,n)), '[]'::jsonb))
    else p_rec end
$$;

create or replace function public.santex__changes(p_ver bigint, p_role text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(case when deleted
      then jsonb_build_object('c', coll, 'id', id, 'del', 1)
      else jsonb_build_object('c', coll, 'id', id, 'r', santex__role(coll, data, p_role)) end order by seq), '[]'::jsonb)
  from santex_rec
  where ver > p_ver and (p_role = 'admin' or coll not in ('employees','campaigns','stockIns','auditLog'))
$$;

create or replace function public.santex__put(p_coll text, p_rec jsonb, p_ver bigint) returns void
language sql security definer set search_path = public as $$
  insert into santex_rec(coll, id, data, ver) values (p_coll, p_rec->>'id', p_rec, p_ver)
  on conflict (coll, id) do update set data = excluded.data, ver = excluded.ver, deleted = false
$$;

-- Bitta o'zgarishni qo'llash (kassir huquqi shu yerda tekshiriladi)
create or replace function public.santex__op(p_op jsonb, p_ver bigint, u public.santex_users) returns void
language plpgsql security definer set search_path = public as $$
declare
  c text := p_op->>'c'; t text := p_op->>'t'; rec jsonb; old jsonb; new jsonb; items jsonb; k text; d jsonb;
  kassir boolean := u.role <> 'admin'; keys text[];
  deny constant text := 'Bu amal uchun administrator huquqi kerak.';
begin
  if c is null or c not in ('products','customers','orders','returns','debtPayments','stockIns','employees','campaigns','auditLog','meta')
     or t is null or t not in ('new','upd','del') then
    raise sqlstate 'PT400' using message = 'Noto''g''ri so''rov.';
  end if;

  if t = 'del' then
    if kassir then raise sqlstate 'PT403' using message = 'O''chirish uchun administrator huquqi kerak.'; end if;
    update santex_rec set deleted = true, data = '{}', ver = p_ver where coll = c and id = p_op->>'id';
    return;
  end if;

  if t = 'new' then
    rec := p_op->'r';
    if rec is null or jsonb_typeof(rec) <> 'object' or rec->>'id' is null then raise sqlstate 'PT400' using message = 'Noto''g''ri yozuv.'; end if;
    if kassir and c not in ('orders','returns','debtPayments','auditLog','customers') then raise sqlstate 'PT403' using message = deny; end if;
    if c <> 'meta' and exists (select 1 from santex_rec where coll = c and id = rec->>'id' and not deleted) then
      raise sqlstate 'PT409' using message = 'Bu raqamli yozuv allaqachon bor.';
    end if;
    if c = 'orders' then   -- foyda hisobi uchun sotuv paytidagi tannarx saqlanadi
      select coalesce(jsonb_agg(i || jsonb_build_object('cost',
               santex__num((select data->'cost' from santex_rec p where p.coll = 'products' and p.id = i->>'productId' and not p.deleted))) order by n), '[]'::jsonb)
        into items from jsonb_array_elements(coalesce(rec->'items','[]'::jsonb)) with ordinality a(i,n);
      rec := jsonb_set(rec, '{items}', items);
    end if;
    if c in ('orders','returns','auditLog','debtPayments') then rec := jsonb_set(rec, '{userName}', to_jsonb(u.name)); end if;
    perform santex__put(c, rec, p_ver);
    return;
  end if;

  select data into rec from santex_rec where coll = c and id = p_op->>'id' and not deleted;
  if rec is null then return; end if;   -- boshqa qurilmada o'chirilgan
  new := coalesce(p_op->'set', '{}'::jsonb) - 'id';
  if kassir then
    keys := array(select jsonb_object_keys(new) union select jsonb_array_elements_text(coalesce(p_op->'unset','[]'::jsonb)));
    if not ((c = 'products' and keys <@ array[]::text[])
         or (c = 'customers' and keys <@ array['debtDueDate'])
         or (c = 'orders' and keys <@ array['items'])) then
      raise sqlstate 'PT403' using message = deny;
    end if;
  end if;
  if c = 'orders' and new ? 'items' then   -- sotilgan chekda faqat qaytarilgan miqdor o'zgaradi
    select coalesce(jsonb_agg(o.i || jsonb_build_object('returnedQty', santex__clean(least(
             greatest(santex__num((new->'items'->((o.n-1)::int))->'returnedQty'), santex__num(o.i->'returnedQty')),
             santex__num(o.i->'qty')))) order by o.n), '[]'::jsonb)
      into items from jsonb_array_elements(coalesce(rec->'items','[]'::jsonb)) with ordinality o(i,n);
    new := jsonb_set(new, '{items}', items);
  end if;
  rec := rec || new;
  for k in select jsonb_array_elements_text(coalesce(p_op->'unset','[]'::jsonb)) loop
    if k <> 'id' then rec := rec - k; end if;
  end loop;
  for k, d in select * from jsonb_each(coalesce(p_op->'inc','{}'::jsonb)) loop
    if (c = 'products' and k = 'stock') or (c = 'customers' and k in ('debt','totalPurchases')) then
      rec := jsonb_set(rec, array[k], santex__clean(santex__num(rec->k) + santex__num(d)));
    end if;
  end loop;
  if c = 'customers' and santex__num(rec->'debt') < 0 then rec := jsonb_set(rec, '{debt}', '0'); end if;
  perform santex__put(c, rec, p_ver);
end $$;

-- Hamma ma'lumotni almashtirish (o'rnatish, zaxiradan tiklash, tozalash)
create or replace function public.santex__replace(p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v bigint; c text;
begin
  update santex_kv set v = (santex_kv.v::bigint + 1)::text where k = 'ver' returning santex_kv.v::bigint into v;
  delete from santex_rec where true;
  delete from santex_batches where true;
  foreach c in array array['products','customers','orders','returns','debtPayments','stockIns','employees','campaigns','auditLog'] loop
    insert into santex_rec(coll, id, data, ver)
      select c, e->>'id', e, v from jsonb_array_elements(
        case when jsonb_typeof(p_data->c) = 'array' then p_data->c else '[]'::jsonb end) with ordinality a(e,n)
      where jsonb_typeof(e) = 'object' and e->>'id' is not null order by n;
  end loop;
  -- eski sotuvlarda tannarx yo'q bo'lsa, hozirgi tannarx yozib qo'yiladi
  update santex_rec o set data = jsonb_set(o.data, '{items}', coalesce((
      select jsonb_agg(case when i ? 'cost' then i else i || jsonb_build_object('cost', santex__num(p.data->'cost')) end order by n)
      from jsonb_array_elements(o.data->'items') with ordinality a(i,n)
      left join santex_rec p on p.coll = 'products' and p.id = i->>'productId'), '[]'::jsonb))
    where o.coll = 'orders' and jsonb_typeof(o.data->'items') = 'array';
  perform santex__put('meta', jsonb_build_object('id','categories','list', coalesce(p_data->'categories','[]'::jsonb)), v);
  perform santex__put('meta', coalesce(p_data->'settings','{}'::jsonb) || '{"id":"settings"}'::jsonb, v);
  update santex_kv set v = substr(md5(gen_random_uuid()::text),1,12) where k = 'epoch';
exception when unique_violation then
  raise sqlstate 'PT400' using message = 'Faylda bir xil raqamli yozuv ikki marta uchradi.';
end $$;

create or replace function public.santex__save_user(p jsonb, p_uid bigint) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare l text := btrim(coalesce(p->>'login','')); n text := btrim(coalesce(p->>'name',''));
        r text := p->>'role'; pw text := coalesce(p->>'password',''); uid bigint := p_uid;
begin
  if l = '' or n = '' then raise sqlstate 'PT400' using message = 'Ism va login kiritilishi shart.'; end if;
  if r is null or r not in ('admin','kassir') then raise sqlstate 'PT400' using message = 'Rol noto''g''ri.'; end if;
  if (pw <> '' or uid is null) and length(pw) < 6 then raise sqlstate 'PT400' using message = 'Parol kamida 6 ta belgi bo''lsin.'; end if;
  if exists (select 1 from santex_users where lower(login) = lower(l) and id is distinct from uid) then
    raise sqlstate 'PT400' using message = 'Bu login band. Boshqa login tanlang.'; end if;
  if uid is null then
    insert into santex_users(login,name,role,hash) values (l, n, r, crypt(pw, gen_salt('bf',10))) returning id into uid;
    return uid;
  end if;
  if r <> 'admin' and not exists (select 1 from santex_users where role = 'admin' and id <> uid) then
    raise sqlstate 'PT400' using message = 'Kamida bitta administrator qolishi kerak.'; end if;
  update santex_users set login = l, name = n, role = r where id = uid;
  if pw <> '' then
    update santex_users set hash = crypt(pw, gen_salt('bf',10)), fails = 0, locked_until = null where id = uid;
    delete from santex_sessions where user_id = uid;
  end if;
  return uid;
end $$;

-- ================= SAYT CHAQIRADIGAN FUNKSIYALAR =================
create or replace function public.santex_state(p_token text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u santex_users; old boolean := false;
begin
  if not exists (select 1 from santex_users) then
    if to_regclass('public.app_data') is not null then
      execute $q$ select exists(select 1 from public.app_data where id = 'santex-express' and data is not null) $q$ into old;
    end if;
    return jsonb_build_object('setup', true, 'user', null, 'has_old', old);
  end if;
  select su.* into u from santex_sessions s join santex_users su on su.id = s.user_id
   where s.token = santex__hash(p_token) and s.expires > now();
  return jsonb_build_object('setup', false, 'user', case when u.id is null then null else santex__pub(u) end);
end $$;

create or replace function public.santex_setup(p_code text, p_name text, p_login text, p_password text,
  p_data jsonb default '{}', p_import boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid bigint; d jsonb := p_data; old jsonb; u santex_users;
begin
  perform santex__lock();
  if exists (select 1 from santex_users) then raise sqlstate 'PT400' using message = 'Dastur allaqachon sozlangan.'; end if;
  if upper(btrim(coalesce(p_code,''))) <> santex__kv('setup_code') then
    raise sqlstate 'PT403' using message = 'O''rnatish kodi noto''g''ri.'; end if;
  if p_import then
    execute $q$ select data::jsonb from public.app_data where id = 'santex-express' $q$ into old;
    if old is null then raise sqlstate 'PT400' using message = 'Eski ma''lumot topilmadi.'; end if;
    d := old || jsonb_build_object('settings', coalesce(old->'settings', p_data->'settings', '{}'::jsonb));
  end if;
  uid := santex__save_user(jsonb_build_object('login',p_login,'name',p_name,'role','admin','password',p_password), null);
  perform santex__replace(coalesce(d, '{}'::jsonb));
  select * into u from santex_users where id = uid;
  return jsonb_build_object('token', santex__session(uid), 'user', santex__pub(u));
end $$;

-- Xato parol "error" bo'lib qaytadi (aks holda urinishlar sanog'i saqlanmaydi)
create or replace function public.santex_login(p_login text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u santex_users;
begin
  select * into u from santex_users where lower(login) = lower(btrim(coalesce(p_login,''))) for update;
  if u.id is not null and u.locked_until > now() then
    return jsonb_build_object('error', 'Ko''p marta xato kiritildi. 2 daqiqa kuting.'); end if;
  if u.id is null or u.hash <> crypt(coalesce(p_password,''), u.hash) then
    update santex_users set fails = case when fails >= 7 then 0 else fails + 1 end,
           locked_until = case when fails >= 7 then now() + interval '2 minutes' else null end where id = u.id;
    return jsonb_build_object('error', 'Login yoki parol noto''g''ri.');
  end if;
  update santex_users set fails = 0, locked_until = null where id = u.id;
  return jsonb_build_object('token', santex__session(u.id), 'user', santex__pub(u));
end $$;

create or replace function public.santex_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin delete from santex_sessions where token = santex__hash(p_token); return '{"ok":1}'; end $$;

create or replace function public.santex_load(p_token text, p_after bigint default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u santex_users := santex__user(p_token); ch jsonb; nxt bigint; ver bigint := santex__kv('ver')::bigint; ep text := santex__kv('epoch');
begin
  select coalesce(jsonb_agg(jsonb_build_object('c',coll,'id',id,'r',santex__role(coll,data,u.role)) order by seq), '[]'::jsonb),
         case when count(*) = 2000 then max(seq) end
    into ch, nxt
    from (select * from santex_rec where seq > p_after and not deleted
            and (u.role = 'admin' or coll not in ('employees','campaigns','stockIns','auditLog'))
          order by seq limit 2000) x;
  return jsonb_build_object('ver', ver, 'epoch', ep, 'changes', ch, 'next', nxt);
end $$;

create or replace function public.santex_sync(p_token text, p_epoch text, p_ver bigint,
  p_batch text default null, p_ops jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public as $$
declare u santex_users := santex__user(p_token); v bigint; op jsonb; n bigint;
begin
  perform santex__lock();
  if p_epoch is distinct from santex__kv('epoch') then return '{"reload":1}'; end if;
  -- javob yo'qolib, so'rov takrorlansa - ikki marta yozilmasin
  if jsonb_array_length(coalesce(p_ops,'[]'::jsonb)) > 0 and coalesce(p_batch,'') <> '' then
    insert into santex_batches(id) values (p_batch) on conflict do nothing;
    get diagnostics n = row_count;
    if n = 1 then
      update santex_kv set v = (santex_kv.v::bigint + 1)::text where k = 'ver' returning santex_kv.v::bigint into v;
      for op in select e from jsonb_array_elements(p_ops) with ordinality a(e,i) order by i loop
        perform santex__op(op, v, u);
      end loop;
      delete from santex_batches where created < now() - interval '90 days';
    end if;
  end if;
  return jsonb_build_object('ver', santex__kv('ver')::bigint, 'changes', santex__changes(p_ver, u.role));
end $$;

create or replace function public.santex_replace(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform santex__user(p_token, true);
  perform santex__lock();
  if jsonb_typeof(p_data->'products') is distinct from 'array' or jsonb_typeof(p_data->'customers') is distinct from 'array' then
    raise sqlstate 'PT400' using message = 'Bu Santex zaxira fayli emas.'; end if;
  perform santex__replace(p_data);
  return '{"ok":1}';
end $$;

create or replace function public.santex_users_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform santex__user(p_token, true);
  return jsonb_build_object('users', (select coalesce(jsonb_agg(santex__pub(s) order by s.id), '[]'::jsonb) from santex_users s));
end $$;

create or replace function public.santex_user_save(p_token text, p_user jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me santex_users := santex__user(p_token, true); uid bigint := nullif(coalesce(p_user->>'id','0'),'0')::bigint; t text;
begin
  perform santex__lock();
  if coalesce(p_user->>'delete','') not in ('','0','false') then
    if uid = me.id then raise sqlstate 'PT400' using message = 'O''zingizni o''chira olmaysiz.'; end if;
    delete from santex_users where id = uid;
  else
    uid := santex__save_user(p_user, uid);
    if uid = me.id and coalesce(p_user->>'password','') <> '' then t := santex__session(uid); end if;
  end if;
  return jsonb_build_object('ok', 1, 'token', t);
end $$;

-- ================= RUXSATLAR =================
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'santex\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'santex\_\_%' then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

select case when exists (select 1 from public.santex_users)
  then 'Tayyor. Dastur avval sozlangan.'
  else 'O''RNATISH KODI: ' || (select v from public.santex_kv where k = 'setup_code') end as natija;
