-- ════════════════════════════════════════════════════════════════════
--  Vigília das Profundezas — esquema do banco (Supabase / Postgres)
--  Cole tudo no SQL Editor do Supabase e execute uma vez.
--  É seguro rodar de novo: usa "if not exists" / "create or replace".
-- ════════════════════════════════════════════════════════════════════

-- ─── Tabelas ─────────────────────────────────────────────────────────

-- Quem pode entrar no painel. rank: helper < mod < admin
create table if not exists public.moderators (
  discord_id  text primary key,
  username    text not null,
  rank        text not null default 'helper' check (rank in ('helper','mod','admin')),
  added_by    text,
  created_at  timestamptz not null default now()
);
-- Avatar escolhido pelo dono (URL de imagem). Enquanto o bot não roda,
-- nome e avatar da equipe vêm daqui.
alter table public.moderators add column if not exists avatar_url text;

-- Cargos do servidor (sincronizados pelo bot). assignable/min_rank são
-- configurados no painel por admins e o bot nunca sobrescreve esses campos.
create table if not exists public.guild_roles (
  id              text primary key,
  name            text not null,
  color           integer not null default 0,
  position        integer not null default 0,
  managed         boolean not null default false,
  bot_can_manage  boolean not null default false,
  assignable      boolean not null default false,
  min_rank        text not null default 'mod' check (min_rank in ('helper','mod','admin')),
  updated_at      timestamptz not null default now()
);

-- Membros do servidor (sincronizados pelo bot)
create table if not exists public.members (
  id                  text primary key,
  username            text not null,
  display_name        text,
  avatar_url          text,
  is_bot              boolean not null default false,
  joined_at           timestamptz,
  account_created_at  timestamptz,
  left_at             timestamptz,
  in_guild            boolean not null default true,
  roles               text[] not null default '{}',
  updated_at          timestamptz not null default now()
);

-- Registro de tudo o que acontece, sempre com autor (actor) quando houver
create table if not exists public.member_events (
  id           bigint generated always as identity primary key,
  type         text not null check (type in
                 ('join','leave','kick','ban','unban','role_add','role_remove','nickname','panel_access')),
  member_id    text,
  member_name  text,
  actor_id     text,
  actor_name   text,
  source       text not null default 'discord' check (source in ('discord','panel')),
  details      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index if not exists member_events_created_idx on public.member_events (created_at desc);
create index if not exists member_events_type_idx    on public.member_events (type, created_at desc);
create index if not exists member_events_member_idx  on public.member_events (member_id, created_at desc);

-- Fila de cargos: o painel insere, o bot aplica e marca done/failed
create table if not exists public.role_actions (
  id                 bigint generated always as identity primary key,
  member_id          text not null,
  member_name        text,
  role_id            text not null references public.guild_roles(id) on delete cascade,
  action             text not null check (action in ('add','remove')),
  reason             text check (char_length(reason) <= 300),
  requested_by_id    text not null,
  requested_by_name  text,
  status             text not null default 'pending' check (status in ('pending','processing','done','failed')),
  error              text,
  created_at         timestamptz not null default now(),
  processed_at       timestamptz
);
create index if not exists role_actions_status_idx on public.role_actions (status, created_at);

-- Entradas/saídas dos moderadores no painel
create table if not exists public.panel_logins (
  id          bigint generated always as identity primary key,
  mod_id      text not null,
  mod_name    text,
  kind        text not null default 'login' check (kind in ('login','logout','sessao')),
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists panel_logins_created_idx on public.panel_logins (created_at desc);

-- Chave de login de cada membro da equipe. O dono gera no painel local e
-- envia à pessoa. Vale até ser trocada ou revogada (uma por pessoa).
-- Só o hash SHA-256 fica guardado; a chave em texto aparece uma única vez.
create table if not exists public.panel_tokens (
  token_hash    text primary key,
  discord_id    text not null unique references public.moderators(discord_id) on delete cascade,
  issued_by     text,
  expires_at    timestamptz,            -- null = sem validade
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- ─── Funções de identidade ──────────────────────────────────────────
-- O Discord ID vem de raw_app_meta_data, gravado pela Edge Function
-- redeem-key (o usuário NÃO consegue editar app_metadata). A sessão só
-- vale enquanto a chave usada no login (key_id) for a chave atual da
-- pessoa: trocar ou revogar a chave derruba o acesso na hora.

create or replace function public.rank_level(r text) returns int
language sql immutable set search_path = public as $$
  select case r when 'admin' then 3 when 'mod' then 2 when 'helper' then 1 else 0 end
$$;

create or replace function public.my_discord_id() returns text
language sql stable security definer set search_path = public, auth as $$
  select u.raw_app_meta_data ->> 'discord_id'
  from auth.users u
  join public.panel_tokens t
    on t.token_hash = u.raw_app_meta_data ->> 'key_id'
   and t.discord_id = u.raw_app_meta_data ->> 'discord_id'
  where u.id = auth.uid()
    and (t.expires_at is null or t.expires_at > now())
$$;

-- Gera (ou troca) a chave ENM-XXXXX-XXXXX-XXXXX-XXXXX de alguém da equipe.
-- A chave anterior deixa de funcionar na hora. Só service_role (painel do
-- dono) e o SQL Editor podem chamar: nunca o site.
drop function if exists public.issue_panel_key(text);
drop function if exists public.mint_panel_key(text, text);
create or replace function public.mint_panel_key(target text, issuer text default 'owner')
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  raw  text := upper(encode(extensions.gen_random_bytes(10), 'hex'));
  k    text := 'ENM-' || substr(raw,1,5) || '-' || substr(raw,6,5) || '-' || substr(raw,11,5) || '-' || substr(raw,16,5);
  who  text := (select username from moderators where discord_id = target);
begin
  if who is null then raise exception 'This Discord ID is not on the staff list.'; end if;
  delete from panel_tokens where discord_id = target;   -- uma chave ativa por pessoa
  insert into panel_tokens (token_hash, discord_id, issued_by)
  values (encode(extensions.digest('ENM' || raw, 'sha256'), 'hex'), target, issuer);
  insert into member_events (type, member_id, member_name, actor_id, actor_name, source, details)
  values ('panel_access', target, who, null, 'Owner', 'panel', jsonb_build_object('action', 'key_issued'));
  return k;
end $$;
revoke all on function public.mint_panel_key(text, text) from public, anon, authenticated;
grant execute on function public.mint_panel_key(text, text) to service_role;

-- Revoga a chave (a pessoa continua na equipe, mas não consegue entrar).
create or replace function public.revoke_panel_key(target text)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from panel_tokens where discord_id = target;
  insert into member_events (type, member_id, member_name, actor_id, actor_name, source, details)
  values ('panel_access', target, (select username from moderators where discord_id = target), null, 'Owner', 'panel',
          jsonb_build_object('action', 'key_revoked'));
end $$;
revoke all on function public.revoke_panel_key(text) from public, anon, authenticated;
grant execute on function public.revoke_panel_key(text) to service_role;

create or replace function public.my_rank_level() returns int
language sql stable security definer set search_path = public as $$
  select coalesce((select rank_level(m.rank) from moderators m where m.discord_id = my_discord_id()), 0)
$$;

drop function if exists public.whoami();
create or replace function public.whoami()
returns table (discord_id text, rank text, username text, avatar_url text)
language sql stable security definer set search_path = public as $$
  select my_discord_id(), m.rank, m.username, m.avatar_url
  from (select 1) x left join moderators m on m.discord_id = my_discord_id()
$$;

-- ─── Gatilhos: autoria carimbada pelo servidor ──────────────────────

create or replace function public.stamp_role_action() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then          -- veio do painel (não do bot)
    new.requested_by_id   := my_discord_id();
    new.requested_by_name := (select username from moderators where discord_id = new.requested_by_id);
    new.status := 'pending'; new.error := null; new.processed_at := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_stamp_role_action on public.role_actions;
create trigger trg_stamp_role_action before insert on public.role_actions
  for each row execute function public.stamp_role_action();

create or replace function public.stamp_panel_login() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.mod_id   := my_discord_id();
    new.mod_name := (select username from moderators where discord_id = new.mod_id);
  end if;
  return new;
end $$;
drop trigger if exists trg_stamp_panel_login on public.panel_logins;
create trigger trg_stamp_panel_login before insert on public.panel_logins
  for each row execute function public.stamp_panel_login();

create or replace function public.stamp_moderator() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and tg_op = 'INSERT' then
    new.added_by := my_discord_id();
  end if;
  return new;
end $$;
drop trigger if exists trg_stamp_moderator on public.moderators;
create trigger trg_stamp_moderator before insert on public.moderators
  for each row execute function public.stamp_moderator();

-- Toda mudança na equipe vira um registro atribuído
create or replace function public.log_moderator_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  a_id   text := my_discord_id();
  a_name text := (select username from moderators where discord_id = my_discord_id());
begin
  if tg_op = 'INSERT' then
    insert into member_events (type, member_id, member_name, actor_id, actor_name, source, details)
    values ('panel_access', new.discord_id, new.username, a_id, a_name, 'panel',
            jsonb_build_object('action','granted','rank',new.rank));
  elsif tg_op = 'UPDATE' and new.rank is distinct from old.rank then
    insert into member_events (type, member_id, member_name, actor_id, actor_name, source, details)
    values ('panel_access', new.discord_id, new.username, a_id, a_name, 'panel',
            jsonb_build_object('action','rank_changed','from',old.rank,'to',new.rank));
  elsif tg_op = 'DELETE' then
    insert into member_events (type, member_id, member_name, actor_id, actor_name, source, details)
    values ('panel_access', old.discord_id, old.username, a_id, a_name, 'panel',
            jsonb_build_object('action','revoked','rank',old.rank));
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists trg_log_moderator_change on public.moderators;
create trigger trg_log_moderator_change after insert or update or delete on public.moderators
  for each row execute function public.log_moderator_change();

-- ─── Segurança (RLS) ────────────────────────────────────────────────
-- O bot usa a service_role key e ignora RLS. O painel usa a anon key
-- e só enxerga algo se o Discord ID estiver em "moderators".

alter table public.moderators    enable row level security;
alter table public.guild_roles   enable row level security;
alter table public.members       enable row level security;
alter table public.member_events enable row level security;
alter table public.role_actions  enable row level security;
alter table public.panel_logins  enable row level security;
alter table public.panel_tokens  enable row level security;   -- sem políticas: só service_role acessa

drop policy if exists mods_read        on public.moderators;
drop policy if exists admins_manage    on public.moderators;
create policy mods_read     on public.moderators for select to authenticated using (my_rank_level() >= 1);
-- Sem política de escrita: a equipe só é alterada pelo painel do dono (service_role).

drop policy if exists roles_read   on public.guild_roles;
drop policy if exists roles_admin  on public.guild_roles;
create policy roles_read  on public.guild_roles for select to authenticated using (my_rank_level() >= 1);
create policy roles_admin on public.guild_roles for update to authenticated
  using (my_rank_level() >= 3) with check (my_rank_level() >= 3);

drop policy if exists members_read on public.members;
create policy members_read on public.members for select to authenticated using (my_rank_level() >= 1);

drop policy if exists events_read on public.member_events;
create policy events_read on public.member_events for select to authenticated using (my_rank_level() >= 1);

drop policy if exists actions_read   on public.role_actions;
drop policy if exists actions_insert on public.role_actions;
create policy actions_read on public.role_actions for select to authenticated using (my_rank_level() >= 1);
create policy actions_insert on public.role_actions for insert to authenticated with check (
  my_rank_level() >= 1
  and requested_by_id = my_discord_id()
  and status = 'pending'
  and exists (
    select 1 from public.guild_roles g
    where g.id = role_id and g.assignable and not g.managed
      and my_rank_level() >= rank_level(g.min_rank)
  )
);

drop policy if exists logins_read   on public.panel_logins;
drop policy if exists logins_insert on public.panel_logins;
create policy logins_read   on public.panel_logins for select to authenticated using (my_rank_level() >= 1);
create policy logins_insert on public.panel_logins for insert to authenticated
  with check (my_rank_level() >= 1 and mod_id = my_discord_id());

-- ─── Permissões (projetos novos não concedem acesso às tabelas sozinhos) ──
revoke all on public.moderators, public.guild_roles, public.members, public.member_events,
  public.role_actions, public.panel_logins, public.panel_tokens from anon, authenticated;
grant select, insert, update, delete on public.moderators, public.guild_roles, public.members, public.member_events,
  public.role_actions, public.panel_logins, public.panel_tokens to service_role;
grant usage on all sequences in schema public to service_role;
grant select on public.moderators, public.guild_roles, public.members, public.member_events,
  public.role_actions, public.panel_logins to authenticated;
grant insert on public.role_actions, public.panel_logins to authenticated;
grant update (assignable, min_rank) on public.guild_roles to authenticated;
grant usage on all sequences in schema public to authenticated;
revoke execute on function public.whoami(), public.my_discord_id(), public.my_rank_level() from public, anon;
grant execute on function public.whoami(), public.my_discord_id(), public.my_rank_level(), public.rank_level(text) to authenticated, service_role;

-- ─── Tempo real (o painel atualiza sozinho) ─────────────────────────
do $$ begin
  alter publication supabase_realtime add table public.member_events;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.role_actions;
exception when duplicate_object then null; end $$;

-- ─── Equipe e chaves ─────────────────────────────────────────────────
-- Use o painel do dono (owner/owner.py). Pelo SQL Editor também funciona:
-- insert into public.moderators (discord_id, username, rank)
-- values ('SEU_DISCORD_ID', 'seu_nome', 'admin');
-- select public.mint_panel_key('SEU_DISCORD_ID');   -- devolve a chave ENM-…
