-- ════════════════════════════════════════════════════════════════════
--  ENMITY.EXE — Case log (Handbook 2.0, ch. 03/05/06/07)
--  Every punishment the staff applies is logged here with proof.
--  Cases are never deleted: a wrong case is OVERTURNED (admins), and stays
--  in the history with who overturned it and why.  Safe to re-run.
-- ════════════════════════════════════════════════════════════════════

create table if not exists public.mod_cases (
  id              bigint generated always as identity primary key,
  member_id       text not null check (member_id ~ '^[0-9]{15,21}$'),
  member_name     text check (char_length(member_name) <= 64),
  kind            text not null check (kind in ('warn','provocation','wipe','hoster_strike','sentinel_strike','instant_ban','note')),
  adds_warn       boolean not null default false,   -- counts on the warn ladder
  reason          text not null check (char_length(reason) between 2 and 300),
  action          text check (char_length(action) <= 120),
  proof           text check (proof is null or (proof ~ '^https?://' and char_length(proof) <= 500)),
  warn_count      int,                               -- active warns after this case (as shown when logged)
  status          text not null default 'active' check (status in ('active','overturned')),
  mod_id          text,
  mod_name        text,
  overturned_by   text,
  overturned_at   timestamptz,
  overturn_reason text,
  created_at      timestamptz not null default now()
);
create index if not exists mod_cases_member_idx on public.mod_cases (member_id, created_at);
create index if not exists mod_cases_recent_idx on public.mod_cases (created_at desc);

-- authorship is stamped by the server, never trusted from the browser
create or replace function public.stamp_mod_case() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.mod_id   := my_discord_id();
    new.mod_name := (select username from moderators where discord_id = new.mod_id);
    new.status := 'active'; new.overturned_by := null; new.overturned_at := null; new.overturn_reason := null;
    new.created_at := now();
  end if;
  return new;
end $$;
drop trigger if exists trg_stamp_mod_case on public.mod_cases;
create trigger trg_stamp_mod_case before insert on public.mod_cases
  for each row execute function public.stamp_mod_case();

-- admins overturn (appeal accepted / mistake); nothing else can change a case
create or replace function public.overturn_case(case_id bigint, why text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if my_rank_level() < 3 then raise exception 'Only admins can overturn a case.'; end if;
  if why is null or char_length(trim(why)) < 3 then raise exception 'Give a reason.'; end if;
  update mod_cases set status = 'overturned', overturned_by = (select username from moderators where discord_id = my_discord_id()),
         overturned_at = now(), overturn_reason = left(trim(why), 300)
   where id = case_id and status = 'active';
  if not found then raise exception 'Case not found or already overturned.'; end if;
end $$;

alter table public.mod_cases enable row level security;
drop policy if exists cases_read on public.mod_cases;
drop policy if exists cases_insert on public.mod_cases;
create policy cases_read on public.mod_cases for select to authenticated using (my_rank_level() >= 1);
-- helpers (trial) log warns, provocation warns and notes; mods+ log everything
create policy cases_insert on public.mod_cases for insert to authenticated with check (
  my_rank_level() >= 1 and (kind in ('warn','provocation','note') or my_rank_level() >= 2)
);

revoke all on public.mod_cases from anon, authenticated;
grant select, insert on public.mod_cases to authenticated;
grant select, insert, update, delete on public.mod_cases to service_role;
grant usage on all sequences in schema public to authenticated, service_role;
revoke execute on function public.overturn_case(bigint, text) from public, anon;
grant execute on function public.overturn_case(bigint, text) to authenticated;
