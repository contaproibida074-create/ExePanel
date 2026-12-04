// ═══════════ ENMITY.EXE — moderation bot ═══════════
// • Logs joins, leaves, kicks, bans, roles and nicknames (with the actor, via audit log)
// • Syncs members and roles to Supabase
// • Executes the panel's role queue, on behalf of whoever requested it
import 'dotenv/config';
import { Client, GatewayIntentBits, Events, AuditLogEvent, Partials } from 'discord.js';
import { createClient } from '@supabase/supabase-js';

for (const k of ['DISCORD_TOKEN', 'GUILD_ID', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (!process.env[k]) { console.error(`Missing ${k} in .env`); process.exit(1); }
}
const { DISCORD_TOKEN, GUILD_ID, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const QUEUE_MS = Number(process.env.QUEUE_INTERVAL_MS || 4000);

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildModeration],
  partials: [Partials.GuildMember, Partials.User],
});

const RANK = { helper: 1, mod: 2, admin: 3 };
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toLocaleTimeString('en-GB')}]`, ...a);

// Changes the bot itself makes from the panel are already logged with the right actor;
// this marker prevents logging them twice when Discord echoes the event back.
const selfApplied = new Map();
const markSelf = (m, r, a) => selfApplied.set(`${m}:${r}:${a}`, Date.now() + 20000);
const wasSelf = (m, r, a) => {
  const k = `${m}:${r}:${a}`, t = selfApplied.get(k);
  if (t && t > Date.now()) { selfApplied.delete(k); return true; }
  return false;
};

// ─── database ────────────────────────────────────────
async function logEvent(e) {
  const { error } = await sb.from('member_events').insert({ source: 'discord', details: {}, ...e });
  if (error) console.error('[log]', error.message);
}

const memberRow = (m) => ({
  id: m.id,
  username: m.user.username,
  display_name: m.displayName,
  avatar_url: m.displayAvatarURL({ size: 128 }),
  is_bot: m.user.bot,
  joined_at: m.joinedAt?.toISOString() ?? null,
  account_created_at: m.user.createdAt.toISOString(),
  roles: m.roles.cache.filter((r) => r.id !== m.guild.id).map((r) => r.id),
  in_guild: true,
  left_at: null,
  updated_at: now(),
});

async function upsertMember(m) {
  const { error } = await sb.from('members').upsert(memberRow(m));
  if (error) console.error('[member]', error.message);
}

async function fetchAllIds(table, filter) {
  const ids = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select('id').range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw error;
    ids.push(...data.map((r) => r.id));
    if (data.length < 1000) return ids;
  }
}

async function syncRoles(guild) {
  const rows = guild.roles.cache.filter((r) => r.id !== guild.id).map((r) => ({
    id: r.id, name: r.name, color: r.color, position: r.position,
    managed: r.managed, bot_can_manage: r.editable, updated_at: now(),
  }));
  const { error } = await sb.from('guild_roles').upsert(rows); // never sends assignable/min_rank: keeps panel config
  if (error) return console.error('[roles]', error.message);
  const live = new Set(rows.map((r) => r.id));
  const gone = (await fetchAllIds('guild_roles')).filter((id) => !live.has(id));
  if (gone.length) await sb.from('guild_roles').delete().in('id', gone);
  log(`Roles synced: ${rows.length}`);
}

async function syncMembers(guild) {
  const members = await guild.members.fetch();
  const rows = [...members.values()].map(memberRow);
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from('members').upsert(rows.slice(i, i + 500));
    if (error) console.error('[member sync]', error.message);
  }
  const live = new Set(rows.map((r) => r.id));
  const gone = (await fetchAllIds('members', (q) => q.eq('in_guild', true))).filter((id) => !live.has(id));
  for (let i = 0; i < gone.length; i += 200) {
    await sb.from('members').update({ in_guild: false, left_at: now() }).in('id', gone.slice(i, i + 200));
  }
  log(`Members synced: ${rows.length} present, ${gone.length} marked as departed`);
}

// Finds who did it via the audit log (bot needs "View Audit Log")
async function executorOf(guild, type, targetId, windowMs = 15000) {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 6 });
    const e = logs.entries.find((x) => x.targetId === targetId && Date.now() - x.createdTimestamp < windowMs);
    return e ? { id: e.executorId, name: e.executor?.username ?? null, reason: e.reason ?? null, entry: e } : null;
  } catch { return null; }
}

// ─── Discord events ──────────────────────────────────
client.on(Events.GuildMemberAdd, async (m) => {
  if (m.guild.id !== GUILD_ID) return;
  await upsertMember(m);
  await logEvent({ type: 'join', member_id: m.id, member_name: m.user.username,
    details: { account_created_at: m.user.createdAt.toISOString(), is_bot: m.user.bot } });
  log(`Join: ${m.user.username}`);
});

client.on(Events.GuildMemberRemove, async (m) => {
  if (m.guild.id !== GUILD_ID) return;
  await sb.from('members').update({ in_guild: false, left_at: now(), roles: [] }).eq('id', m.id);
  await sleep(1500); // give the audit log time to be written
  const ban = await executorOf(m.guild, AuditLogEvent.MemberBanAdd, m.id);
  if (ban) return; // the ban event logs it
  const kick = await executorOf(m.guild, AuditLogEvent.MemberKick, m.id);
  await logEvent(kick
    ? { type: 'kick', member_id: m.id, member_name: m.user.username, actor_id: kick.id, actor_name: kick.name, details: { reason: kick.reason } }
    : { type: 'leave', member_id: m.id, member_name: m.user.username });
  log(`${kick ? 'Kick' : 'Leave'}: ${m.user.username}`);
});

client.on(Events.GuildMemberUpdate, async (oldM, newM) => {
  if (newM.guild.id !== GUILD_ID) return;
  if (!oldM.partial) {
    const added = newM.roles.cache.filter((r) => !oldM.roles.cache.has(r.id));
    const removed = oldM.roles.cache.filter((r) => !newM.roles.cache.has(r.id));
    if (added.size || removed.size) {
      const ex = await executorOf(newM.guild, AuditLogEvent.MemberRoleUpdate, newM.id);
      const base = { member_id: newM.id, member_name: newM.user.username, actor_id: ex?.id ?? null, actor_name: ex?.name ?? null };
      for (const r of added.values()) {
        if (wasSelf(newM.id, r.id, 'add')) continue;
        await logEvent({ ...base, type: 'role_add', details: { role_id: r.id, role_name: r.name, reason: ex?.reason ?? null } });
      }
      for (const r of removed.values()) {
        if (wasSelf(newM.id, r.id, 'remove')) continue;
        await logEvent({ ...base, type: 'role_remove', details: { role_id: r.id, role_name: r.name, reason: ex?.reason ?? null } });
      }
    }
    if (oldM.nickname !== newM.nickname) {
      const ex = await executorOf(newM.guild, AuditLogEvent.MemberUpdate, newM.id);
      await logEvent({ type: 'nickname', member_id: newM.id, member_name: newM.user.username,
        actor_id: ex?.id ?? newM.id, actor_name: ex?.name ?? newM.user.username,
        details: { from: oldM.nickname ?? oldM.user?.globalName ?? null, to: newM.nickname ?? newM.user.globalName ?? null } });
    }
  }
  await upsertMember(newM);
});

client.on(Events.GuildBanAdd, async (ban) => {
  if (ban.guild.id !== GUILD_ID) return;
  await sleep(1000);
  const ex = await executorOf(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id);
  await logEvent({ type: 'ban', member_id: ban.user.id, member_name: ban.user.username,
    actor_id: ex?.id ?? null, actor_name: ex?.name ?? null, details: { reason: ex?.reason ?? ban.reason ?? null } });
  log(`Ban: ${ban.user.username}`);
});

client.on(Events.GuildBanRemove, async (ban) => {
  if (ban.guild.id !== GUILD_ID) return;
  await sleep(1000);
  const ex = await executorOf(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id);
  await logEvent({ type: 'unban', member_id: ban.user.id, member_name: ban.user.username,
    actor_id: ex?.id ?? null, actor_name: ex?.name ?? null, details: { reason: ex?.reason ?? null } });
});

const resyncRoles = (role) => { if (role.guild.id === GUILD_ID) syncRoles(role.guild).catch((e) => console.error('[roles]', e.message)); };
client.on(Events.GuildRoleCreate, resyncRoles);
client.on(Events.GuildRoleUpdate, (_o, n) => resyncRoles(n));
client.on(Events.GuildRoleDelete, resyncRoles);

// ─── panel role queue ────────────────────────────────
let busy = false;
async function processQueue() {
  if (busy) return;
  busy = true;
  try {
    const { data: jobs, error } = await sb.from('role_actions').select('*').eq('status', 'pending').order('created_at').limit(20);
    if (error) throw error;
    for (const job of jobs) await runJob(job);
  } catch (e) {
    console.error('[queue]', e.message);
  } finally {
    busy = false;
  }
}

async function runJob(job) {
  // claim the job (prevents double-applying if two bot instances run)
  const { data: claimed } = await sb.from('role_actions').update({ status: 'processing' })
    .eq('id', job.id).eq('status', 'pending').select('id');
  if (!claimed?.length) return;
  const finish = (status, error = null) => sb.from('role_actions')
    .update({ status, error, processed_at: now() }).eq('id', job.id);

  try {
    const guild = client.guilds.cache.get(GUILD_ID);
    const [{ data: mod }, { data: roleRow }] = await Promise.all([
      sb.from('moderators').select('rank,username').eq('discord_id', job.requested_by_id).maybeSingle(),
      sb.from('guild_roles').select('*').eq('id', job.role_id).maybeSingle(),
    ]);
    // checks repeated on the bot side (defense in depth)
    if (!mod) throw new Error('Requester is no longer staff.');
    if (!roleRow?.assignable) throw new Error('Role is not enabled in the panel.');
    if ((RANK[mod.rank] || 0) < (RANK[roleRow.min_rank] || 9)) throw new Error('Insufficient rank for this role.');
    const role = guild.roles.cache.get(job.role_id);
    if (!role) throw new Error('Role no longer exists in the server.');
    if (role.managed || !role.editable) throw new Error('Bot cannot reach this role (hierarchy or integration).');
    const member = await guild.members.fetch(job.member_id).catch(() => null);
    if (!member) throw new Error('Member is not in the server.');

    const who = job.requested_by_name || mod.username || job.requested_by_id;
    const reason = `Panel · ${who}${job.reason ? ` — ${job.reason}` : ''}`.slice(0, 500);
    if (job.action === 'add') {
      if (member.roles.cache.has(role.id)) throw new Error('Member already has this role.');
      markSelf(member.id, role.id, 'add');
      await member.roles.add(role, reason);
    } else {
      if (!member.roles.cache.has(role.id)) throw new Error('Member does not have this role.');
      markSelf(member.id, role.id, 'remove');
      await member.roles.remove(role, reason);
    }
    await finish('done');
    await logEvent({
      type: job.action === 'add' ? 'role_add' : 'role_remove', source: 'panel',
      member_id: member.id, member_name: member.user.username,
      actor_id: job.requested_by_id, actor_name: who,
      details: { role_id: role.id, role_name: role.name, reason: job.reason, action_id: job.id },
    });
    log(`Queue: ${job.action} "${role.name}" → ${member.user.username} (by ${who})`);
  } catch (e) {
    await finish('failed', String(e.message || e).slice(0, 300));
    log(`Queue failed #${job.id}: ${e.message}`);
  }
}

// ─── start ───────────────────────────────────────────
client.once(Events.ClientReady, async (c) => {
  log(`enmity.exe is watching as ${c.user.tag}`);
  const guild = await c.guilds.fetch(GUILD_ID);  await sb.from('role_actions').update({ status: 'pending' }).eq('status', 'processing'); // interrupted jobs
  await syncRoles(guild);
  await syncMembers(guild).catch((e) => console.error('[member sync]', e.message));
  processQueue();
  setInterval(processQueue, QUEUE_MS);
  setInterval(() => syncMembers(guild).catch((e) => console.error('[member sync]', e.message)), 6 * 3600e3);
});

process.on('unhandledRejection', (e) => console.error('[error]', e));
client.login(DISCORD_TOKEN);
