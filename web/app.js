/* ═══════════ ENMITY.EXE — moderation panel ═══════════ */
(() => {
'use strict';

const CFG = window.PANEL_CONFIG || {};
const DEMO = !(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
const SERVER = CFG.GUILD_NAME || 'Enmity .exe';
const BOT = CFG.BOT_ENABLED === true;
const NEEDS_BOT = new Set(['chronicles', 'souls', 'oaths', 'insignia']);

// ─── utils ────────────────────────────────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });
function ago(ts) {
  if (!ts) return '—';
  const d = (new Date(ts) - Date.now()) / 1000, a = Math.abs(d);
  if (a < 45) return 'just now';
  if (a < 3600) return rtf.format(Math.round(d / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(d / 3600), 'hour');
  if (a < 86400 * 45) return rtf.format(Math.round(d / 86400), 'day');
  return rtf.format(Math.round(d / (86400 * 30)), 'month');
}
const fmt = (ts) => ts ? new Date(ts).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const clean = (q) => String(q || '').replace(/[^\p{L}\p{N}_.\- ]/gu, '').trim().slice(0, 60);

const RANKS = { helper: { lvl: 1, label: 'Helper' }, mod: { lvl: 2, label: 'Moderator' }, admin: { lvl: 3, label: 'Admin' } };
const lvl = (r) => RANKS[r]?.lvl || 0;
const rankLabel = (r) => RANKS[r]?.label || r || '—';

const EVENT_TYPES = {
  join:         { label: 'Join',     tone: 'good' },
  leave:        { label: 'Leave',    tone: 'warn' },
  kick:         { label: 'Kick',     tone: 'bad' },
  ban:          { label: 'Ban',      tone: 'bad' },
  unban:        { label: 'Unban',    tone: 'info' },
  role_add:     { label: 'Role +',   tone: 'good' },
  role_remove:  { label: 'Role −',   tone: 'warn' },
  nickname:     { label: 'Nickname', tone: 'info' },
  panel_access: { label: 'Staff',    tone: 'info' },
};
// only used by the live chronicle (they come from panel_logins, not member_events)
const LOG_ONLY = { staff_login: { label: 'Login', tone: 'good' }, staff_logout: { label: 'Logoff', tone: 'warn' } };
Object.assign(EVENT_TYPES, LOG_ONLY);
const STATUS = { pending: ['Queued', 'warn'], processing: ['Applying', 'info'], done: ['Sealed', 'good'], failed: ['Failed', 'bad'] };

const SIGIL = `<svg class="sigil" viewBox="0 0 100 100" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
<path d="M50 3 L54 17 L50 31 L46 17 Z" fill="currentColor" stroke="none"/><path d="M50 69 L54 83 L50 97 L46 83 Z" fill="currentColor" stroke="none"/>
<ellipse cx="50" cy="50" rx="42" ry="11" transform="rotate(-14 50 50)"/><circle cx="50" cy="50" r="15"/><circle cx="50" cy="50" r="6.5" fill="currentColor"/>
<path d="M28 34 Q50 18 72 34" stroke-width="1.6"/><path d="M33 66 Q50 78 67 66" stroke-width="1.6"/><circle cx="88" cy="38" r="2" fill="currentColor" stroke="none"/><circle cx="12" cy="62" r="2" fill="currentColor" stroke="none"/></g></svg>`;
const glitch = (text, cls = '') => `<span class="glitch ${cls}" data-text="${esc(text)}">${esc(text)}</span>`;

// ─── state ────────────────────────────────────────────────────
const state = { me: null, view: 'abyss', roles: [], rolesById: {}, reload: null, modalOpen: false, pending: 0 };
const api = DEMO ? makeDemo() : makeSupa();

// ════════════════ data layer: Supabase ════════════════
function makeSupa() {
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  let session = null;
  const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

  return {
    async session() { session = ok(await sb.auth.getSession()).session; return session; },
    onAuth(cb) { sb.auth.onAuthStateChange((ev, s) => { session = s; cb(ev); }); },
    // one-time key → Edge Function → magic-link hash → session
    async signIn(key) {
      const { data, error } = await sb.functions.invoke('redeem-key', { body: { key } });
      if (error) {
        let msg = 'Key is invalid, expired or already used.';
        try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      ok(await sb.auth.verifyOtp({ token_hash: data.token_hash, type: 'magiclink' }));
    },
    async signOut() { await sb.auth.signOut(); },
    async me() {
      if (!session) return null;
      const row = ok(await sb.rpc('whoami'))?.[0] || {};
      return { id: row.discord_id, rank: row.rank, name: row.username || 'Unknown', avatar: row.avatar_url || null };
    },
    async avatars(ids) {
      if (!ids.length) return {};
      const rows = ok(await sb.from('members').select('id,avatar_url').in('id', ids));
      return Object.fromEntries(rows.map((r) => [r.id, r.avatar_url]));
    },
    async stats() {
      const day = new Date(Date.now() - 864e5).toISOString(), week = new Date(Date.now() - 7 * 864e5).toISOString();
      const c = (q) => q.then(({ count, error }) => { if (error) throw new Error(error.message); return count || 0; });
      const [joins24, leaves24, members, pending, wk] = await Promise.all([
        c(sb.from('member_events').select('id', { count: 'exact', head: true }).eq('type', 'join').gte('created_at', day)),
        c(sb.from('member_events').select('id', { count: 'exact', head: true }).in('type', ['leave', 'kick', 'ban']).gte('created_at', day)),
        c(sb.from('members').select('id', { count: 'exact', head: true }).eq('in_guild', true)),
        c(sb.from('role_actions').select('id', { count: 'exact', head: true }).in('status', ['pending', 'processing'])),
        sb.from('member_events').select('type,created_at').in('type', ['join', 'leave', 'kick', 'ban']).gte('created_at', week).limit(5000).then(ok),
      ]);
      return { joins24, leaves24, members, pending, week: wk };
    },
    async events({ type = 'all', q = '', memberId, limit = 200 } = {}) {
      let r = sb.from('member_events').select('*').order('created_at', { ascending: false }).limit(limit);
      if (type !== 'all') r = r.eq('type', type);
      if (memberId) r = r.eq('member_id', memberId);
      q = clean(q);
      if (q) r = /^\d{5,}$/.test(q) ? r.or(`member_id.eq.${q},actor_id.eq.${q}`) : r.or(`member_name.ilike.%${q}%,actor_name.ilike.%${q}%`);
      return ok(await r);
    },
    async members({ q = '', status = 'in' } = {}) {
      let r = sb.from('members').select('*').order('display_name', { ascending: true }).limit(400);
      if (status === 'in') r = r.eq('in_guild', true); else if (status === 'out') r = r.eq('in_guild', false);
      q = clean(q);
      if (q) r = /^\d{5,}$/.test(q) ? r.eq('id', q) : r.or(`username.ilike.%${q}%,display_name.ilike.%${q}%`);
      return ok(await r);
    },
    async member(id) { return ok(await sb.from('members').select('*').eq('id', id).maybeSingle()); },
    async roles() { return ok(await sb.from('guild_roles').select('*').order('position', { ascending: false })); },
    async roleActions({ memberId, limit = 150 } = {}) {
      let r = sb.from('role_actions').select('*').order('created_at', { ascending: false }).limit(limit);
      if (memberId) r = r.eq('member_id', memberId);
      return ok(await r);
    },
    async requestRole(a) {
      ok(await sb.from('role_actions').insert({ ...a, requested_by_id: state.me.id, status: 'pending' }));
    },
    async moderators() { return ok(await sb.from('moderators').select('*').order('created_at')); },
    async saveModerator(m) { ok(await sb.from('moderators').upsert(m, { onConflict: 'discord_id' })); },
    async removeModerator(id) { ok(await sb.from('moderators').delete().eq('discord_id', id)); },
    async updateRole(id, patch) { ok(await sb.from('guild_roles').update(patch).eq('id', id)); },
    async logins() { return ok(await sb.from('panel_logins').select('*').order('created_at', { ascending: false }).limit(200)); },
    async recordAccess(kind) {
      ok(await sb.from('panel_logins').insert({ kind, mod_id: state.me.id, user_agent: navigator.userAgent.slice(0, 220) }));
    },
    async guidelines() { return ok(await sb.from('guideline_entries').select('id,source,chapter,title,body,keywords,sort').order('sort')); },
    async cases({ memberId, limit = 100 } = {}) {
      let q = sb.from('mod_cases').select('*').order('created_at', { ascending: false }).limit(limit);
      if (memberId) q = q.eq('member_id', memberId);
      return ok(await q);
    },
    async addCase(row) { return ok(await sb.from('mod_cases').insert(row).select().single()); },
    async overturnCase(id, why) { ok(await sb.rpc('overturn_case', { case_id: id, why })); },
    subscribe(cb) {
      sb.channel('enmity')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'member_events' }, (p) => cb('member_events', p.eventType, p.new))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'role_actions' }, (p) => cb('role_actions', p.eventType, p.new))
        .subscribe();
    },
  };
}

// ════════════════ data layer: preview (no database yet) ════════════════
// Used while config.js has no Supabase project. It starts EMPTY: no fictional
// people, events or numbers — only what happens in this tab (your own login).
function makeDemo() {
  const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
  const iso = () => new Date().toISOString();
  const desc = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  const offline = () => Promise.reject(new Error('Preview mode: no database connected yet.'));
  let seq = 1, session = null;
  const authCbs = [];
  const me = { id: 'preview', name: 'Preview', avatar: null, rank: 'admin' };
  const mods = [{ discord_id: me.id, username: me.name, rank: me.rank, avatar_url: null, added_by: null, created_at: iso() }];
  const logins = [], events = [];

  return {
    async session() { return session; },
    onAuth(cb) { authCbs.push(cb); },
    async signIn(key) {
      await wait(300);
      if (!/^ENM[0-9A-Z]{4,}$/.test(String(key).toUpperCase().replace(/[^A-Z0-9]/g, ''))) throw new Error('That is not a valid key.');
      session = { preview: true }; authCbs.forEach((f) => f('SIGNED_IN'));
    },
    async signOut() { session = null; },
    async me() { await wait(); return { ...me }; },
    async avatars() { return {}; },
    async stats() { await wait(); return { joins24: 0, leaves24: 0, members: 0, pending: 0, week: [] }; },
    async events({ type = 'all', memberId, limit = 200 } = {}) {
      await wait();
      return events.filter((e) => (type === 'all' || e.type === type) && (!memberId || e.member_id === memberId)).sort(desc).slice(0, limit);
    },
    async members() { await wait(); return []; },
    async member() { return null; },
    async roles() { return []; },
    async roleActions() { await wait(); return []; },
    requestRole: offline,
    async moderators() { await wait(); return mods.map((m) => ({ ...m })); },
    saveModerator: offline,
    removeModerator: offline,
    updateRole: offline,
    async logins() { await wait(); return [...logins].sort(desc); },
    async recordAccess(kind) { logins.push({ id: seq++, mod_id: me.id, mod_name: me.name, kind, user_agent: navigator.userAgent.slice(0, 220), created_at: iso() }); },
    async guidelines() { return []; },   // the handbook is staff-only: it lives in the database
    async cases() { await wait(); return []; },
    addCase: offline,
    overturnCase: offline,
    subscribe() {},
  };
}

// ════════════════ components ════════════════
const roleColor = (c) => (c ? '#' + Number(c).toString(16).padStart(6, '0') : '#8a9b96');
function hue(s) { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }
function avatar(url, name, size = 40) {
  const init = esc((String(name || '?').trim()[0] || '?').toUpperCase());
  if (url) return `<img class="ava" style="--s:${size}px" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-init="${init}" data-hue="${hue(name)}">`;
  return `<span class="ava ava-fb" style="--s:${size}px;background:hsl(${hue(name)} 30% 20%)">${init}</span>`;
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.classList.contains('ava')) {
    const s = document.createElement('span');
    s.className = 'ava ava-fb'; s.style.cssText = img.style.cssText + `;background:hsl(${img.dataset.hue} 30% 20%)`; s.textContent = img.dataset.init || '?';
    img.replaceWith(s);
  }
}, true);

function roleChip(id, removable = false) {
  const r = state.rolesById[id];
  if (!r) return '';
  return `<span class="chip" style="--c:${roleColor(r.color)}"><i></i>${esc(r.name)}${removable ? `<button class="chip-x" data-unrole="${esc(id)}" title="Remove this role" aria-label="Remove ${esc(r.name)}">×</button>` : ''}</span>`;
}
const namedChip = (d) => state.rolesById[d.role_id] ? roleChip(d.role_id) : `<span class="chip"><i></i>${esc(d.role_name || d.role_id || '?')}</span>`;
const badge = (label, tone) => `<span class="badge ${tone}">${esc(label)}</span>`;
const typeBadge = (t) => { const x = EVENT_TYPES[t] || { label: t, tone: 'info' }; return badge(x.label, x.tone); };
const emptyBox = (msg) => `<div class="empty">${SIGIL}${esc(msg)}</div>`;
const loadingBox = (msg = 'Descending into the Depths…') => `<div class="loading">${esc(msg)}</div>`;
const lockedBox = (what) => `<div class="frame card locked-card"><span class="ribbon">Sealed · ${esc(what)}</span>
  <div class="empty">${SIGIL}<b>This chamber is sealed for now.</b><br>${esc(what)} reads data from the Discord bot, which is not running yet.
  It opens automatically once the owner turns the bot on.</div></div>`;
function labelTables(root) {
  root.querySelectorAll('table.tbl').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => {
      if (heads[i] && td.dataset.label !== heads[i]) td.dataset.label = heads[i];
    }));
  });
}
const isNewAccount =(iso) => iso && Date.now() - new Date(iso) < 7 * 864e5;
const canAssign = (r) => r && r.assignable && !r.managed && r.bot_can_manage !== false && lvl(state.me.rank) >= lvl(r.min_rank);

function evDetail(e) {
  const d = e.details || {};
  switch (e.type) {
    case 'join': return d.account_created_at ? `Account created ${esc(ago(d.account_created_at))}${isNewAccount(d.account_created_at) ? '<span class="warn-new">⚠ new account</span>' : ''}` : '';
    case 'role_add': case 'role_remove': return namedChip(d) + (d.reason ? ` <em>— ${esc(d.reason)}</em>` : '');
    case 'ban': case 'kick': return d.reason ? `<em>${esc(d.reason)}</em>` : '<span class="muted">no reason given</span>';
    case 'unban': return d.reason ? `<em>${esc(d.reason)}</em>` : '';
    case 'nickname': return `${esc(d.from || '—')} → ${esc(d.to || '—')}`;
    case 'panel_access': return ({ granted: `Access granted · ${esc(rankLabel(d.rank))}`, revoked: 'Access revoked', key_issued: 'New login key', key_revoked: 'Login key revoked', rank_changed: `${esc(rankLabel(d.from))} → ${esc(rankLabel(d.to))}` })[d.action] || '';
    default: return '';
  }
}
function actorCell(e) {
  if (!e.actor_id && !e.actor_name) return '<span class="muted">—</span>';
  if (e.actor_id && e.actor_id === e.member_id) return '<span class="muted">self</span>';
  return `<span class="actor">${esc(e.actor_name || e.actor_id)}</span>${e.source === 'panel' ? '<span class="src">panel</span>' : ''}`;
}
function eventsTable(rows, { member = true } = {}) {
  if (!rows.length) return emptyBox('Nothing stirs in the chronicles.');
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Event</th>${member ? '<th>Member</th>' : ''}<th>Details</th><th>By</th></tr></thead><tbody>
  ${rows.map((e) => `<tr><td class="when" title="${esc(fmt(e.created_at))}">${esc(ago(e.created_at))}</td><td>${typeBadge(e.type)}</td>
    ${member ? `<td>${e.member_id && e.type !== 'panel_access' ? `<button class="linkish" data-member="${esc(e.member_id)}">${esc(e.member_name || e.member_id)}</button>` : esc(e.member_name || e.member_id || '—')}</td>` : ''}
    <td>${evDetail(e)}</td><td>${actorCell(e)}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindMemberLinks(root) {
  $$('[data-member]', root).forEach((b) => b.addEventListener('click', async () => {
    const m = await api.member(b.dataset.member);
    if (m) openMember(m); else toast('This member has not been synced by the bot yet.', 'warn');
  }));
}

function toast(msg, tone = '') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`; el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 4200);
}

// ─── weekly chart ───
function weekChart(rows) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(start); d.setDate(d.getDate() - i); days.push({ t: d.getTime(), d, in: 0, out: 0 }); }
  rows.forEach((r) => {
    const t = new Date(r.created_at).getTime();
    for (let i = days.length - 1; i >= 0; i--) if (t >= days[i].t) { r.type === 'join' ? days[i].in++ : days[i].out++; break; }
  });
  const max = Math.max(3, ...days.flatMap((d) => [d.in, d.out]));
  const W = 560, Hh = 190, top = 18, left = 10, right = 10, slot = (W - left - right) / 7, bw = Math.min(26, slot * .3);
  const y = (v) => top + (Hh - top) * (1 - v / max);
  let g = '';
  [0.33, 0.66, 1].forEach((f) => { g += `<line x1="${left}" x2="${W - right}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="rgba(222,228,212,.12)" stroke-dasharray="3 5"/>`; });
  g += `<line x1="${left}" x2="${W - right}" y1="${Hh}" y2="${Hh}" stroke="rgba(222,228,212,.4)"/>`;
  days.forEach((d, i) => {
    const cx = left + slot * i + slot / 2;
    const bar = (v, x, fill) => v ? `<rect x="${x}" y="${y(v)}" width="${bw}" height="${Hh - y(v)}" fill="${fill}" rx="1"><title>${v}</title></rect><text class="val" x="${x + bw / 2}" y="${y(v) - 5}" text-anchor="middle">${v}</text>` : '';
    g += bar(d.in, cx - bw - 2, 'url(#gIn)') + bar(d.out, cx + 2, 'url(#gOut)');
    const lab = i === 6 ? 'TODAY' : d.d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
    g += `<text x="${cx}" y="${Hh + 18}" text-anchor="middle">${lab}</text>`;
  });
  const tIn = days.reduce((s, d) => s + d.in, 0), tOut = days.reduce((s, d) => s + d.out, 0);
  return `<svg class="chart" viewBox="0 0 ${W} ${Hh + 28}" role="img" aria-label="Joins and departures over the last 7 days: ${tIn} joins, ${tOut} departures">
  <defs><linearGradient id="gIn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d3e07e"/><stop offset="1" stop-color="#4f5a1e"/></linearGradient>
  <linearGradient id="gOut" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e0606f"/><stop offset="1" stop-color="#5a0f1c"/></linearGradient></defs>${g}</svg>
  <div class="legend"><span><i style="background:#a8b45e"></i>Joins (${tIn})</span><span><i style="background:#b3263a"></i>Leaves, kicks &amp; bans (${tOut})</span></div>`;
}

// ════════════════ views ════════════════
const VIEWS = {
  abyss:      { title: 'Overview',     sub: 'The state of the Depths',     fn: vAbyss },
  cases:      { title: 'Cases',        sub: 'Warns, wipes & strikes',      fn: vCases },
  chronicles: { title: 'Logs',         sub: 'Joins, leaves & actions',     fn: vChronicles },
  souls:      { title: 'Members',      sub: 'Search members & roles',      fn: vSouls },
  oaths:      { title: 'Role Queue',   sub: 'Requests sent to the bot',    fn: vOaths },
  watchlog:   { title: 'Staff Logins', sub: 'Login & logoff history',      fn: vWatchlog },
  wardens:    { title: 'Staff',        sub: 'Access, ranks & keys',        fn: vWardens },
  insignia:   { title: 'Roles',        sub: 'What the panel may assign',   fn: vInsignia },
  guide:      { title: 'Guidelines',   sub: 'Staff handbook & help desk',  fn: vGuide },
};

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 3l7 7-4 1-4 4 1 5-2 1-4-6-5 5-1-1 5-5-6-4 1-2 5 1 4-4z"/></svg>',
  skull: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 11a7 7 0 1 1 14 0v3l-2 1v4h-3v-2h-4v2H7v-4l-2-1z"/><circle cx="9" cy="11" r="1.6" fill="currentColor"/><circle cx="15" cy="11" r="1.6" fill="currentColor"/></svg>',
  quill: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 4C11 5 6 11 5 19l2 1c2-4 5-6 8-7l-3-1 5-2-2-1c3-1 4-3 5-5z"/></svg>',
};

const slotCard = ({ letter, icons, value, name, line, place, foot, view, on, locked }) => `
  <button class="slot ${on ? 'on' : ''} ${locked ? 'locked' : ''}" ${view ? `data-go="${view}"` : 'disabled'}>
    <div class="slot-side"><span class="slot-letter">${letter}</span>${icons.map((i) => `<span class="slot-ico">${ICONS[i]}</span>`).join('')}</div>
    <div class="slot-portrait ${String(value).length > 3 ? 'long' : ''}">${esc(value)}</div>
    <div class="slot-body"><div class="slot-name">${name}</div><div class="slot-line">${line}</div><div class="slot-place">${place}</div><div class="slot-foot">${foot}</div></div>
  </button>`;

// Overview without the bot: only what the panel itself knows (staff & logins)
async function vAbyssLimited(el) {
  const [mods, lg, evs] = await Promise.all([api.moderators(), api.logins(), api.events({ type: 'panel_access', limit: 10 })]);
  const last = {}; lg.forEach((l) => { if (!last[l.mod_id]) last[l.mod_id] = l; });
  const online = mods.filter((m) => m.discord_id === state.me.id || (last[m.discord_id] && last[m.discord_id].kind !== 'logout' && Date.now() - new Date(last[m.discord_id].created_at) < 3 * 36e5)).length;
  const week = lg.filter((l) => l.kind === 'login' && Date.now() - new Date(l.created_at) < 7 * 864e5);
  const byRank = (r) => mods.filter((m) => m.rank === r).length;
  el.innerHTML = `
  <div class="slots">
    ${slotCard({ letter: 'A', icons: ['pin'], value: mods.length, name: 'Staff', line: `<span class="hl">${byRank('admin')}</span> admin · <span class="hl">${byRank('mod')}</span> mod · <span class="hl">${byRank('helper')}</span> helper`, place: 'Sworn to the Depths', foot: 'Managed by the owner', view: 'wardens' })}
    ${slotCard({ letter: 'B', icons: ['eye'], value: online, name: 'Online now', line: '<span class="hl">Logged in</span> to the panel', place: 'Active in the last 3 hours', foot: `${mods.length - online} away`, view: 'wardens', on: true })}
    ${slotCard({ letter: 'C', icons: ['quill'], value: week.length, name: 'Logins', line: `Last 7 days · <span class="hl">${new Set(week.map((l) => l.mod_id)).size}</span> people`, place: 'Panel sessions opened', foot: 'Opens the history', view: 'watchlog' })}
    ${slotCard({ letter: 'D', icons: ['skull'], value: '🔒︎', name: 'Server stats', line: 'Joins, leaves, bans', place: 'Sealed — needs the bot', foot: 'Opens when the bot is online', locked: true })}
  </div>
  <div class="grid2">
    <div class="frame card"><span class="ribbon">Staff activity</span><div class="parch">${evs.length ? `<ul class="feed">${evs.map((e) => `<li>${typeBadge(e.type)}<span>${esc(e.member_name || '—')} <span class="muted">·</span> ${evDetail(e)}</span><time title="${esc(fmt(e.created_at))}">${esc(ago(e.created_at))}</time></li>`).join('')}</ul>` : emptyBox('No staff changes yet.')}</div></div>
    ${lockedBox('Tide of the week')}
  </div>
  <div class="frame card"><span class="ribbon">Recent staff logins</span><div class="parch">${loginsTable(lg.slice(0, 8))}</div></div>`;
  $$('[data-go]', el).forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
}

async function vAbyss(el) {
  el.innerHTML = loadingBox();
  if (!BOT) return vAbyssLimited(el);
  const [s, evs, lg] = await Promise.all([api.stats(), api.events({ limit: 10 }), api.logins()]);
  state.pending = s.pending; updateNavCount();
  const wk = (types) => s.week.filter((e) => types.includes(e.type)).length;
  const fresh = s.week.filter((e) => e.type === 'join').length;
  const bans = s.week.filter((e) => e.type === 'ban').length, kicks = s.week.filter((e) => e.type === 'kick').length;
  const slot = slotCard;
  el.innerHTML = `
  <div class="slots">
    ${slot({ letter: 'A', icons: ['eye', 'pin'], value: s.joins24, name: 'Arrivals', line: `Last 24h · <span class="hl">+${s.joins24}</span> joins`, place: 'Descended into the server', foot: `7 days: ${fresh}`, view: 'chronicles' })}
    ${slot({ letter: 'B', icons: ['eye', 'skull'], value: s.leaves24, name: 'Departures', line: `Last 24h · <span class="hl">${s.leaves24}</span> gone`, place: 'Leaves, kicks & bans', foot: `7 days: ${kicks} kicks · ${bans} bans`, view: 'chronicles', on: s.leaves24 > s.joins24 })}
    ${slot({ letter: 'C', icons: ['eye'], value: s.members.toLocaleString('en-US'), name: 'Members', line: `<span class="hl">${esc(SERVER)}</span>`, place: 'Present in the Depths', foot: `Net 7 days: ${fresh - wk(['leave', 'kick', 'ban']) >= 0 ? '+' : ''}${fresh - wk(['leave', 'kick', 'ban'])}`, view: 'souls' })}
    ${s.pending
      ? slot({ letter: 'D', icons: ['quill'], value: s.pending, name: 'Role Queue', line: '<span class="hl">Waiting</span> for the bot', place: 'Pending role requests', foot: 'Opens the queue', view: 'oaths', on: true })
      : `<button class="slot new" data-go="souls"><div class="slot-name">New Request</div><div class="plus">+</div><div class="slot-foot">Grant or revoke a role</div></button>`}
  </div>
  <div class="grid2">
    <div class="frame card"><span class="ribbon">Tide of the week</span>${weekChart(s.week)}</div>
    <div class="frame card"><span class="ribbon">Latest events</span><div class="parch">${evs.length ? `<ul class="feed">${evs.map((e) => `<li>${typeBadge(e.type)}<span>${esc(e.member_name || '—')}${e.actor_name && e.actor_id !== e.member_id ? ` <span class="muted">by</span> <b>${esc(e.actor_name)}</b>` : ''}</span><time title="${esc(fmt(e.created_at))}">${esc(ago(e.created_at))}</time></li>`).join('')}</ul>` : emptyBox('Silence, for now.')}</div></div>
  </div>
  <div class="frame card"><span class="ribbon">Recent staff logins</span><div class="parch">${loginsTable(lg.slice(0, 6))}</div></div>`;
  $$('[data-go]', el).forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
}

async function vChronicles(el) {
  const f = (state.logFilter ||= { type: 'all', q: '' });
  el.innerHTML = `<div class="frame card"><span class="ribbon">Server chronicles</span>
    <div class="toolbar"><div class="fchips" role="group" aria-label="Filter by type">${['all', ...Object.keys(EVENT_TYPES).filter((k) => !LOG_ONLY[k])].map((t) => `<button class="fchip ${f.type === t ? 'on' : ''}" data-type="${t}">${t === 'all' ? 'All' : EVENT_TYPES[t].label}</button>`).join('')}</div>
    <input class="input" id="logq" type="search" placeholder="Search member, moderator or ID…" value="${esc(f.q)}" aria-label="Search records"></div>
    <p class="count-line" id="logcount"></p><div class="parch" id="logbody">${loadingBox()}</div></div>`;
  const load = async () => {
    const rows = await api.events({ type: f.type, q: f.q, limit: 300 });
    $('#logcount').textContent = `${rows.length} record${rows.length === 1 ? '' : 's'}${rows.length >= 300 ? ' (showing the 300 most recent)' : ''}`;
    $('#logbody').innerHTML = eventsTable(rows); bindMemberLinks($('#logbody'));
  };
  $$('.fchip', el).forEach((b) => b.addEventListener('click', () => { f.type = b.dataset.type; $$('.fchip', el).forEach((x) => x.classList.toggle('on', x === b)); load(); }));
  $('#logq').addEventListener('input', debounce((e) => { f.q = e.target.value; load(); }, 300));
  await load();
  return load;
}

async function vSouls(el) {
  const f = (state.memFilter ||= { q: '', status: 'in' });
  el.innerHTML = `<div class="frame card"><span class="ribbon">Registry of souls</span>
    <div class="toolbar"><input class="input" id="memq" type="search" placeholder="Name, @username or ID…" value="${esc(f.q)}" aria-label="Search members">
    <select class="input" id="mems" aria-label="Status"><option value="in">In the server</option><option value="out">Departed</option><option value="all">Everyone</option></select></div>
    <p class="count-line" id="memcount"></p><div id="souls">${loadingBox()}</div></div>`;
  $('#mems').value = f.status;
  const load = async () => {
    const rows = await api.members(f);
    $('#memcount').textContent = `${rows.length} soul${rows.length === 1 ? '' : 's'} found${rows.length >= 400 ? ' — refine your search to see more' : ''}`;
    const box = $('#souls');
    if (!rows.length) { box.innerHTML = emptyBox('No one by that name walks these depths.'); return; }
    box.innerHTML = `<div class="souls">${rows.map((m, i) => `<button class="soul ${m.in_guild ? '' : 'gone'}" data-i="${i}">
      ${avatar(m.avatar_url, m.display_name || m.username, 44)}<div class="soul-body"><div class="soul-name">${esc(m.display_name || m.username)}</div>
      <div class="soul-user">@${esc(m.username)}</div>
      <div class="soul-roles">${[...m.roles].sort((a, b) => (state.rolesById[b]?.position || 0) - (state.rolesById[a]?.position || 0)).slice(0, 4).map((r) => roleChip(r)).join('')}${m.roles.length > 4 ? `<span class="chip">+${m.roles.length - 4}</span>` : ''}</div>
      <div class="soul-meta">${m.in_guild ? `Descended ${esc(ago(m.joined_at))}` : `Departed ${esc(ago(m.left_at))}`}${isNewAccount(m.account_created_at) ? ' · <span class="warn-new">new account</span>' : ''}</div></div></button>`).join('')}</div>`;
    $$('.soul', box).forEach((b) => b.addEventListener('click', () => openMember(rows[+b.dataset.i])));
  };
  $('#memq').addEventListener('input', debounce((e) => { f.q = e.target.value; load(); }, 300));
  $('#mems').addEventListener('change', (e) => { f.status = e.target.value; load(); });
  await load();
  return load;
}

function actionsTable(rows, { member = true } = {}) {
  if (!rows.length) return emptyBox('No oaths sworn yet.');
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Action</th><th>Role</th>${member ? '<th>Member</th>' : ''}<th>Requested by</th><th>Status</th><th>Reason / error</th></tr></thead><tbody>
  ${rows.map((a) => { const [l, t] = STATUS[a.status] || [a.status, 'info']; return `<tr><td class="when" title="${esc(fmt(a.created_at))}">${esc(ago(a.created_at))}</td>
    <td>${a.action === 'add' ? badge('Grant', 'good') : badge('Revoke', 'warn')}</td><td>${namedChip(a)}</td>
    ${member ? `<td><button class="linkish" data-member="${esc(a.member_id)}">${esc(a.member_name || a.member_id)}</button></td>` : ''}
    <td><span class="actor">${esc(a.requested_by_name || a.requested_by_id)}</span></td><td>${badge(l, t)}</td>
    <td>${a.error ? `<span class="err">${esc(a.error)}</span>` : a.reason ? `<em>${esc(a.reason)}</em>` : '<span class="muted">—</span>'}</td></tr>`; }).join('')}</tbody></table></div>`;
}

async function vOaths(el) {
  el.innerHTML = `<div class="frame card"><span class="ribbon">Oaths of insignia</span>
    <p class="count-line">Every role request made in the panel lands here. The bot carries it out in Discord and seals the result — always in the name of whoever asked.</p>
    <div class="parch" id="qbody">${loadingBox()}</div></div>`;
  const load = async () => {
    const rows = await api.roleActions({ limit: 150 });
    state.pending = rows.filter((r) => r.status === 'pending' || r.status === 'processing').length; updateNavCount();
    $('#qbody').innerHTML = actionsTable(rows); bindMemberLinks($('#qbody'));
  };
  await load();
  return load;
}

function uaShort(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  const o = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [b, o].filter(Boolean).join(' · ') || ua.slice(0, 40) || '—';
}
function loginsTable(rows) {
  if (!rows.length) return emptyBox('No watches recorded.');
  const K = { login: ['Login', 'good'], logout: ['Logoff', 'warn'], sessao: ['Session', 'info'] };
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Warden</th><th>Type</th><th>Device</th></tr></thead><tbody>
  ${rows.map((l) => { const [lab, t] = K[l.kind] || [l.kind, 'info']; return `<tr><td class="when" title="${esc(fmt(l.created_at))}">${esc(fmt(l.created_at))} · ${esc(ago(l.created_at))}</td>
  <td><span class="actor">${esc(l.mod_name || l.mod_id)}</span></td><td>${badge(lab, t)}</td><td>${esc(uaShort(l.user_agent))}</td></tr>`; }).join('')}</tbody></table></div>`;
}
async function vWatchlog(el) {
  el.innerHTML = `<div class="frame card"><span class="ribbon">Book of watches</span>
    <p class="count-line">Every login, logoff and session opened by each staff member on the panel.</p><div class="parch" id="lbody">${loadingBox()}</div></div>`;
  const load = async () => { $('#lbody').innerHTML = loginsTable(await api.logins()); };
  await load();
  return load;
}

async function vWardens(el) {
  el.innerHTML = `<div class="frame card"><span class="ribbon">Wardens of the Depths</span><div class="parch" id="gbody">${loadingBox()}</div></div>`;
  const load = async () => {
    const [mods, logs] = await Promise.all([api.moderators(), api.logins()]);
    const last = {}; logs.forEach((l) => { if (!last[l.mod_id]) last[l.mod_id] = l; });
    const order = [...mods].sort((a, b) => lvl(b.rank) - lvl(a.rank) || a.username.localeCompare(b.username));
    $('#gbody').innerHTML = `<div class="guards">${order.map((m) => `<div class="guard">${avatar(m.avatar_url, m.username, 44)}
      <div><div class="guard-name">${esc(m.username)}${m.discord_id === state.me.id ? ' <span class="muted">(you)</span>' : ''}</div>
      <div class="guard-meta">${esc(rankLabel(m.rank))} · since ${esc(ago(m.created_at))}</div>
      <div class="guard-meta">${last[m.discord_id] ? `last ${last[m.discord_id].kind === 'logout' ? 'logoff' : 'seen'} ${esc(ago(last[m.discord_id].created_at))}` : 'never logged in'}</div></div></div>`).join('')}</div>
      <p class="muted" style="margin:10px 0 0;font-size:14px">The staff list, names, avatars, ranks and login keys are managed by the server owner in the owner console.</p>`;
  };
  await load();
  return load;
}

// ════════════════ Cases: the staff log + warn counter (Handbook 2.0) ════════════════
// The panel does not punish anyone by itself (no bot yet): it tells the mod what
// the handbook says to apply, records it with proof, and keeps the count.
const CASE_KINDS = {
  warn:            { label: 'Warn',            tone: 'warn', min: 1 },
  provocation:     { label: 'Provocation',     tone: 'warn', min: 1 },
  wipe:            { label: 'Wipe',            tone: 'bad',  min: 2 },
  hoster_strike:   { label: 'Hoster strike',   tone: 'info', min: 2 },
  sentinel_strike: { label: 'Sentinel strike', tone: 'info', min: 2 },
  instant_ban:     { label: 'Instant ban',     tone: 'bad',  min: 2 },
  note:            { label: 'Note',            tone: '',     min: 1 },
};
const LADDER = ['No warns', 'Warn only', '1h mute', '2h mute', '4h mute', '8h mute', '12h mute', '24h mute', 'Ban (appealable)'];
const WIPE_STEP = (n) => (n <= 1 ? 'Warning role + warn' : n === 2 ? '2-week quarantine' : 'Enmity host blacklist');
const STRIKE_STEP = (n) => (n <= 1 ? 'Formal warning' : n === 2 ? 'Role suspended 7–14 days' : 'Role permanently removed');
const REASONS = {
  warn: ['Spam / flooding / excessive caps', 'Off-topic disruption', 'Unauthorized advertising', 'Disrespect / mild toxicity', 'AutoMod / filter evasion', 'NSFW (suggestive)', 'NSFW (explicit)',
    'Targeted harassment', 'Hate speech', 'Confirmed scam', 'Leaking private information', 'Exploit / bug abuse'],
  provocation: ['Provoking someone into a wipe'],
  wipe: ['Wiped without a valid reason'],
  hoster_strike: ['Carry promised and not delivered', 'Kept loot that belonged to someone else', 'Charged for unapproved services', 'Let friends skip the queue'],
  sentinel_strike: ['Targeted / harassed members with the role', 'Ignored a real request for help (bias)', 'Abused the role for personal benefit', 'Repeated no-shows to real incidents'],
  instant_ban: ['Illegal content', 'Real-life threat', 'Doxxing', 'Raiding', 'Malware / phishing'],
  note: [],
};
const SERIOUS = /harass|hate|scam|leak|exploit|bug abuse/i;
const DAY = 864e5;

function memberRecord(cases, now = Date.now()) {
  const act = cases.filter((c) => c.status === 'active').sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  let warns = 0, prev = null;
  for (const c of act.filter((x) => x.adds_warn)) {
    const t = +new Date(c.created_at);
    if (prev !== null && t - prev >= 30 * DAY) warns = 0;       // 30 clean days in a row → reset
    warns += 1; prev = t;
  }
  let resetAt = prev !== null ? prev + 30 * DAY : null;
  if (resetAt && now >= resetAt) { warns = 0; resetAt = null; }
  const n = (k) => act.filter((c) => c.kind === k).length;
  return { warns, resetAt, wipes: n('wipe'), hoster: n('hoster_strike'), sentinel: n('sentinel_strike'), banned: n('instant_ban') > 0, total: cases.length };
}

// what the handbook says the new case means, given the member's record
function casePlan(kind, rec, ledToWipe) {
  const nextWarn = Math.min(rec.warns + 1, 8);
  switch (kind) {
    case 'warn': return { adds: true, count: nextWarn, action: `Warn #${nextWarn} → ${LADDER[nextWarn]}` };
    case 'provocation': return ledToWipe
      ? { adds: false, count: rec.warns, action: 'Enmity host blacklist (provoked a wipe)' }
      : { adds: true, count: nextWarn, action: `Warn #${nextWarn} → ${LADDER[nextWarn]}` };
    case 'wipe': {
      const w = rec.wipes + 1;
      return w === 1 ? { adds: true, count: nextWarn, action: `Wipe #1 → warning role + warn #${nextWarn} (${LADDER[nextWarn]})` }
        : { adds: false, count: rec.warns, action: `Wipe #${w} → ${WIPE_STEP(w)}` };
    }
    case 'hoster_strike': case 'sentinel_strike': {
      const s = Math.min((kind === 'hoster_strike' ? rec.hoster : rec.sentinel) + 1, 3);
      return { adds: false, count: rec.warns, action: `Strike ${s} → ${STRIKE_STEP(s)}` };
    }
    case 'instant_ban': return { adds: false, count: rec.warns, action: 'Permanent ban · delete content · report at dis.gd/report' };
    default: return { adds: false, count: rec.warns, action: '' };
  }
}

const caseBadge = (c) => badge(CASE_KINDS[c.kind]?.label || c.kind, c.status === 'overturned' ? '' : CASE_KINDS[c.kind]?.tone || '');
const proofLink = (u) => (u ? `<a class="linkish" href="${esc(u)}" target="_blank" rel="noopener noreferrer">proof ↗</a>` : '<span class="muted">—</span>');

async function vCases(el) {
  const myLvl = lvl(state.me.rank);
  const kinds = Object.entries(CASE_KINDS).filter(([, k]) => myLvl >= k.min);
  el.innerHTML = `<div class="cases">
    <div class="frame card"><span class="ribbon">Log a case</span>
      <form class="case-form" id="cform" autocomplete="off">
        <label class="field">Member Discord ID<input class="input" name="member_id" inputmode="numeric" placeholder="e.g. 123456789012345678" required></label>
        <label class="field">Name (optional)<input class="input" name="member_name" maxlength="64" placeholder="As shown in Discord"></label>
        <label class="field">Type<select class="input" name="kind">${kinds.map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>
        <label class="field case-wide">Reason<input class="input" name="reason" list="creasons" maxlength="300" placeholder="Pick or type the rule broken" required><datalist id="creasons"></datalist></label>
        <label class="field case-wide">Proof link<input class="input" name="proof" type="url" maxlength="500" placeholder="https://discord.com/channels/… or screenshot link"></label>
        <label class="case-check" id="cwipe" hidden><input type="checkbox" name="led"> The provocation led to a wipe</label>
        <div class="case-plan case-wide" id="cplan"></div>
        <div class="case-actions case-wide"><button class="btn primary" type="submit">Log case</button>
          <span class="muted">Apply the punishment in Discord yourself — the panel records it.</span></div>
      </form>
      ${myLvl < 2 ? '<p class="count-line">Trial / helper: you can log warns and notes. Wipes, strikes and bans are logged by a Moderator+.</p>' : ''}
    </div>
    <div class="frame card"><span class="ribbon">Member record</span><div class="parch" id="crec"><div class="empty">${SIGIL}Type a member's Discord ID to see their warns, wipes and strikes.</div></div></div>
    <div class="frame card cases-recent"><span class="ribbon">Recent cases</span><div class="parch" id="crecent">${loadingBox()}</div></div>
  </div>`;

  const f = $('#cform');
  let rec = memberRecord([]), recCases = [], recFor = '';
  const val = (n) => f.elements[n].value.trim();

  const drawPlan = () => {
    const kind = val('kind');
    $('#cwipe').hidden = kind !== 'provocation';
    f.elements.proof.required = kind !== 'note';
    $('#creasons').innerHTML = (REASONS[kind] || []).map((r) => `<option value="${esc(r)}">`).join('');
    const id = val('member_id');
    if (!/^\d{15,21}$/.test(id)) { $('#cplan').innerHTML = '<span class="muted">Enter the member ID to see what the handbook says to apply.</span>'; return; }
    if (recFor !== id) { $('#cplan').innerHTML = '<span class="muted">Reading their record…</span>'; return; }
    const p = casePlan(kind, rec, f.elements.led.checked);
    const recent = recCases.find((c) => c.status === 'active' && c.mod_id !== state.me.id && Date.now() - new Date(c.created_at) < 15 * 60e3);
    $('#cplan').innerHTML = `${p.action ? `<div class="plan-main">⟶ ${esc(p.action)}</div>` : '<div class="plan-main">Note only — no punishment.</div>'}
      ${['warn', 'provocation', 'wipe'].includes(kind) && rec.warns ? `<div class="muted">Currently ${rec.warns} active warn${rec.warns > 1 ? 's' : ''}${rec.resetAt ? ` · resets ${esc(fmt(rec.resetAt))} if clean` : ''}.</div>` : ''}
      ${SERIOUS.test(val('reason')) ? '<div class="plan-warn">Serious case — log the warn, then bring it to Admin+ (they decide if it needs more).</div>' : ''}
      ${kind === 'instant_ban' ? '<div class="plan-warn">Ban first, then ping Admin+ with the user ID and report it. Never download or re-share illegal content — link only.</div>' : ''}
      ${p.count >= 8 && p.adds ? '<div class="plan-warn">8th warn: you apply the ban yourself — no approval needed. It can be appealed.</div>' : ''}
      ${recent ? `<div class="plan-warn">${esc(recent.mod_name || 'Someone')} already logged a case for this member ${esc(ago(recent.created_at))} — one case, one owner. Check it isn't the same incident.</div>` : ''}`;
  };

  const drawRecord = () => {
    const box = $('#crec');
    if (!recFor) return;
    const r = rec;
    box.innerHTML = `<div class="rec-head"><div><div class="rec-name">${esc(recCases.find((c) => c.member_name)?.member_name || 'Member')}</div>
        <div class="muted mono">${esc(recFor)}</div></div>${r.banned ? badge('Banned', 'bad') : ''}</div>
      <div class="rec-stats">
        <div><b>${r.warns}</b><span>active warns</span><small>${r.warns ? (r.resetAt ? 'reset ' + esc(fmt(r.resetAt)) : '') : 'clean'}</small></div>
        <div><b>${esc(LADDER[Math.min(r.warns + 1, 8)])}</b><span>next warn</span></div>
        <div><b>${r.wipes}</b><span>wipes</span><small>next: ${esc(WIPE_STEP(r.wipes + 1))}</small></div>
        <div><b>${r.hoster}/${r.sentinel}</b><span>hoster / sentinel strikes</span></div>
      </div>
      ${recCases.length ? `<ul class="feed rec-hist">${recCases.map((c) => `<li class="${c.status === 'overturned' ? 'overturned' : ''}">
        <span>${caseBadge(c)}</span><span class="rec-txt"><b>${esc(c.reason)}</b>${c.action ? ` · ${esc(c.action)}` : ''}
          <br><span class="muted">by ${esc(c.mod_name || '?')} · ${proofLink(c.proof)}${c.status === 'overturned' ? ` · <em>overturned by ${esc(c.overturned_by || '?')}: ${esc(c.overturn_reason || '')}</em>` : ''}</span></span>
        <time title="${esc(fmt(c.created_at))}">${esc(ago(c.created_at))}${c.status === 'active' && myLvl >= 3 ? `<br><button class="btn small danger" data-over="${c.id}">Overturn</button>` : ''}</time></li>`).join('')}</ul>`
        : `<div class="empty">No cases for this member yet.</div>`}`;
  };

  const lookup = async (id) => {
    if (!/^\d{15,21}$/.test(id)) { recFor = ''; drawPlan(); return; }
    if (id === recFor) { drawPlan(); return; }
    recFor = ''; drawPlan();
    try {
      const list = await api.cases({ memberId: id, limit: 200 });
      if (val('member_id') !== id) return;              // typed something else meanwhile
      recCases = list; rec = memberRecord(list); recFor = id;
      if (!val('member_name')) { const nm = list.find((c) => c.member_name)?.member_name; if (nm) f.elements.member_name.value = nm; }
      drawRecord(); drawPlan();
    } catch (e) { $('#crec').innerHTML = emptyBox('Could not read the record: ' + e.message); }
  };
  const lookupSoon = debounce(() => lookup(val('member_id')), 350);

  f.addEventListener('input', (e) => { if (e.target.name === 'member_id') { e.target.value = e.target.value.replace(/\D/g, ''); lookupSoon(); } drawPlan(); });
  f.addEventListener('change', drawPlan);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = val('member_id');
    if (!/^\d{15,21}$/.test(id)) { toast('The member ID must be the numeric Discord ID (15–21 digits).', 'bad'); return; }
    if (recFor !== id) await lookup(id);
    const kind = val('kind');
    const p = casePlan(kind, rec, f.elements.led.checked);
    const btn = $('button[type=submit]', f); btn.disabled = true;
    try {
      const row = await api.addCase({ member_id: id, member_name: val('member_name') || null, kind, adds_warn: p.adds,
        reason: val('reason'), action: p.action || null, proof: val('proof') || null, warn_count: p.count });
      toast(`Case #${row.id} logged${p.action ? ' — apply in Discord: ' + p.action : ''}`, 'good');
      f.elements.reason.value = ''; f.elements.proof.value = ''; f.elements.led.checked = false;
      recFor = ''; await lookup(id); await loadRecent();
    } catch (err) { toast('Not logged: ' + err.message, 'bad'); }
    finally { btn.disabled = false; }
  });

  el.querySelector('.cases').addEventListener('click', async (e) => {
    const m = e.target.closest('[data-member]');
    if (m) { f.elements.member_id.value = m.dataset.member; lookup(m.dataset.member); f.elements.member_id.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    const o = e.target.closest('[data-over]');
    if (o) {
      const { body, close } = openModal(`<span class="ribbon">Overturn case #${esc(o.dataset.over)}</span>
        <p class="muted">The case stays in the history, marked overturned, and stops counting. Use it for accepted appeals or mistakes.</p>
        <form id="oform" style="display:grid;gap:10px"><input class="input" name="why" maxlength="300" placeholder="Why? (e.g. appeal accepted — proof was cropped)" required>
        <div><button class="btn danger" type="submit">Overturn</button></div></form>`);
      $('#oform', body).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try { await api.overturnCase(+o.dataset.over, ev.target.elements.why.value.trim()); toast('Case overturned.', 'good'); close(); const id = recFor; recFor = ''; await lookup(id); await loadRecent(); }
        catch (err) { toast(err.message, 'bad'); }
      });
    }
  });

  const loadRecent = async () => {
    const list = await api.cases({ limit: 60 });
    $('#crecent').innerHTML = list.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Member</th><th>Type</th><th>Reason</th><th>Action</th><th>By</th><th>Proof</th></tr></thead><tbody>
      ${list.map((c) => `<tr class="${c.status === 'overturned' ? 'overturned' : ''}"><td class="when">${esc(ago(c.created_at))}</td>
        <td><button class="linkish" data-member="${esc(c.member_id)}">${esc(c.member_name || c.member_id)}</button></td>
        <td>${caseBadge(c)}</td><td>${esc(c.reason)}</td><td>${esc(c.action || '—')}${c.status === 'overturned' ? ' <em>(overturned)</em>' : ''}</td>
        <td>${esc(c.mod_name || '?')}</td><td>${proofLink(c.proof)}</td></tr>`).join('')}</tbody></table></div>`
      : emptyBox('No cases logged yet.');
  };
  drawPlan();
  await loadRecent();
  return async () => { await loadRecent(); };
}

// ════════════════ Guidelines: ECHO.EXE, the archive oracle ════════════════
// A scripted assistant (no AI model, nothing leaves the panel). It only knows the
// staff handbook entries stored in the database (supabase/guidelines.sql):
// Handbook 2.0 is current; 1.0-only topics are marked as the older edition.
const ECHO_SIGIL = `<svg class="echo-sigil" viewBox="0 0 64 64" aria-hidden="true">
  <circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1" opacity=".35"/>
  <path d="M32 5 L37 27 L59 32 L37 37 L32 59 L27 37 L5 32 L27 27 Z" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".55"/>
  <path d="M14 32 Q32 14 50 32 Q32 50 14 32 Z" fill="rgba(10,16,13,.85)" stroke="currentColor" stroke-width="1.6"/>
  <circle class="echo-pupil" cx="32" cy="32" r="5.5" fill="currentColor"/></svg>`;
const CH_NAMES = {
  '2.0': { '00': 'Start here', '01': 'Ranks & who decides', '02': 'Staff conduct', '03': 'Warns', '04': 'Instant bans', '05': 'Wipes',
           '06': 'Hosters & Sentinels', '07': 'Cases & appeals', '08': 'When staff break rules', '09': 'Breaks & becoming a mod', '10': 'Quick reference' },
  '1.0': {},
};
const ECHO_SUGGEST = ['How many warns until a ban?', 'What happens on a 2nd wipe?', 'When do I ping Admin+?', 'What counts as good evidence?',
  'Instant ban reasons', 'How do appeals work?', 'I need to take a break', 'Conflict of interest'];
const STOP = new Set('a an the is are am be to of and or for in on at by it its do does did i me my we you your can should what whats how when who which why where if this that with about there get got has have need someone somebody member user please tell explain'.split(' '));
const SYN = { timeout: 'mute', timeouts: 'mute', muted: 'mute', banned: 'ban', bans: 'ban', loa: 'break', absent: 'break', vacation: 'break',
  hacked: 'compromise', proof: 'evidence', screenshots: 'evidence', screenshot: 'evidence', gank: 'wipe', ganked: 'wipe', killed: 'wipe',
  promote: 'promotion', trial: 'trial', demote: 'demotion', appealing: 'appeal', strikes: 'strike', mods: 'mod', staffer: 'staff', bait: 'provoke', baited: 'provoke', baiting: 'provoke' };
const stem = (w) => { w = SYN[w] || w; if (w.length > 5) w = w.replace(/(ing|ed)$/, ''); if (w.length > 4) w = w.replace(/s$/, ''); return SYN[w] || w; };
const toks = (s) => String(s).toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map(stem);

function mdLite(s) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  let out = '', list = null;
  const open = (k) => { if (list !== k) { if (list) out += `</${list}>`; out += `<${k}>`; list = k; } };
  for (const ln of String(s).split('\n')) {
    let m;
    if ((m = ln.match(/^- (.*)/))) { open('ul'); out += `<li>${inline(m[1])}</li>`; }
    else if ((m = ln.match(/^\d+\. (.*)/))) { open('ol'); out += `<li>${inline(m[1])}</li>`; }
    else { if (list) { out += `</${list}>`; list = null; } if (ln.trim()) out += `<p>${inline(ln)}</p>`; }
  }
  if (list) out += `</${list}>`;
  return out;
}
const cite = (e) => `Handbook ${e.source} · Ch.${e.chapter} — ${e.title}`;

function echoIndex(entries) {
  return entries.map((e) => ({ e, kw: new Set(toks(e.keywords)), ti: new Set(toks(e.title)), bo: new Set(toks(e.body)) }));
}
function echoRank(idx, q) {
  const qt = [...new Set(toks(q))];
  if (!qt.length) return [];
  return idx.map((x) => {
    let s = 0;
    for (const t of qt) { if (x.kw.has(t)) s += 3; if (x.ti.has(t)) s += 3; else if (x.bo.has(t)) s += 1; }
    if (x.e.source === '1.0') s *= 0.8;
    return { e: x.e, s };
  }).filter((r) => r.s > 0).sort((a, b) => b.s - a.s || a.e.sort - b.e.sort);
}
// Exact answers computed from the rules (warn ladder, wipes, strikes).
function echoRule(q, byTitle) {
  const t = q.toLowerCase();
  const LADDER = ['', 'a warn only (no mute)', 'a 1 hour mute', 'a 2 hour mute', 'a 4 hour mute', 'an 8 hour mute', 'a 12 hour mute', 'a 24 hour mute', 'a ban (appealable)'];
  let m = t.match(/(\d+)\s*(?:st|nd|rd|th)?\s*(?:active\s*)?warn/) || t.match(/warn(?:s|ing)?\s*(?:number|#|count)?\s*(\d+)/);
  if (m && !/wipe|strike/.test(t)) {
    const n = Math.max(1, parseInt(m[1], 10));
    const what = n >= 8 ? LADDER[8] : LADDER[n];
    return { text: `At **${n} active warn${n > 1 ? 's' : ''}** the result is **${what}**.${n >= 8 ? ' A Moderator applies it without approval — just log it.' : ''}${n > 8 ? ' The ladder stops at 8: the ban is the outcome.' : ''}\nRemember: warns reset to 0 after 30 days in a row without a new infraction, so check the reset before counting.`, src: byTitle('The warn system') };
  }
  m = t.match(/(first|1st|second|2nd|third|3rd|fourth|4th|\d+)\s*(?:time\s*)?wipe/);
  if (m) {
    const n = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4 }[m[1]] || parseInt(m[1], 10) || 1;
    const r = n <= 1 ? '**warning role + a warn** (via the bot command)' : n === 2 ? 'a **2-week quarantine**' : 'an **Enmity host blacklist**';
    return { text: `A ${n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th'} wipe without a valid reason means ${r}. You apply it yourself — no approval needed — and log it.\nIf someone provoked it with evidence, the provoker gets a host blacklist too; the wipe still counts on the wiper's record.`, src: byTitle('Wipes: the rules') };
  }
  m = t.match(/strike\s*([1-3])|([1-3])(?:st|nd|rd)?\s*strike/);
  if (m) {
    const n = +(m[1] || m[2]);
    const r = ['', 'a **formal warning**, logged on their staff file', 'the **role suspended for 7–14 days**', 'the **role permanently removed**'][n];
    return { text: `Strike ${n} (Hoster or Sentinel) = ${r}. Moderators issue strikes 1–3 in order; skipping straight to Strike 3 needs Admin+.`, src: byTitle('Hoster & Sentinel strikes') };
  }
  return null;
}

function echoReply(q, idx, entries) {
  const t = q.trim().toLowerCase();
  const byTitle = (title) => entries.find((e) => e.title === title) || null;
  if (/^(hi|hello|hey|yo|sup|greetings|good (morning|evening|afternoon))\b/.test(t) && t.split(/\s+/).length <= 4)
    return { text: `Greetings, ${state.me?.name || 'warden'}. I am **ECHO** — what remains of the staff handbook, bound to this panel. Ask me about warns, wipes, bans, appeals, ranks or staff rules.` };
  if (/(who|what) are you|what can you do|help me$|^help$/.test(t))
    return { text: `I am **ECHO.EXE**, a scripted archive — not a person, and not a real AI. I can only repeat what the staff handbook says (Edition 2.0 first; a few extra notes from the older 1.0).\nIf I can't find something, it isn't written down: ask an Admin+ — that is never a mistake.` };
  if (/^(thanks|thank you|ty|thx|cheers|ok|okay|got it)\b/.test(t))
    return { text: 'Logged. Keep the Depths quiet.' };
  const rule = echoRule(t, byTitle);
  if (rule) return { ...rule, related: echoRank(idx, q).map((r) => r.e).filter((e) => e !== rule.src).slice(0, 2) };
  const hits = echoRank(idx, q);
  if (!hits.length || hits[0].s < 3)
    return { text: `That isn't in the archive. The handbook doesn't cover it — **ask an Admin+** (pinging on a real doubt is never a mistake), and don't guess.`, miss: true, related: hits.slice(0, 2).map((r) => r.e) };
  const top = hits[0].e;
  return { entry: top, src: top, related: hits.slice(1, 3).filter((r) => r.s >= 3).map((r) => r.e) };
}

function echoMsgHtml(m) {
  if (m.who === 'me') return `<div class="echo-msg me"><div class="echo-bubble">${esc(m.text)}</div></div>`;
  const body = m.entry ? `<div class="echo-entry-title">${esc(m.entry.title)}</div>${mdLite(m.entry.body)}` : mdLite(m.text);
  const old = m.src?.source === '1.0' ? `<div class="echo-old">From the older Handbook 1.0 — guidance only. If it ever conflicts with 2.0, 2.0 wins.</div>` : '';
  return `<div class="echo-msg bot${m.miss ? ' miss' : ''}"><span class="echo-ava">${ECHO_SIGIL}</span><div class="echo-bubble">
    <div class="echo-from">ECHO.EXE</div>${body}${old}
    ${m.src ? `<div class="echo-cite">⟡ ${esc(cite(m.src))}</div>` : ''}
    ${m.related?.length ? `<div class="echo-rel">See also: ${m.related.map((e) => `<button class="echo-chip" data-entry="${e.id}">${esc(e.title)}</button>`).join('')}</div>` : ''}
  </div></div>`;
}

async function vGuide(el) {
  el.innerHTML = `<div class="guide">
    <div class="frame card echo-card"><span class="ribbon">Help desk · ECHO.EXE</span>
      <div class="echo-head">${ECHO_SIGIL}<div><div class="echo-name">ECHO<span>.EXE</span></div>
        <div class="echo-status"><i></i>archive oracle · reads the staff handbook only</div></div></div>
      <div class="echo-log" id="echolog" aria-live="polite">${loadingBox('Unsealing the archive…')}</div>
      <div class="echo-sugg" id="echosugg"></div>
      <form class="echo-form" id="echoform" autocomplete="off"><input class="input" id="echoq" maxlength="200" placeholder="Ask about warns, wipes, bans, appeals, ranks…" aria-label="Ask ECHO">
        <button class="btn primary" type="submit">Ask</button></form>
    </div>
    <div class="frame card echo-index"><span class="ribbon">The handbook</span><div class="parch" id="echoidx"></div></div>
  </div>`;
  let entries;
  try { entries = state.guideEntries || (state.guideEntries = await api.guidelines()); }
  catch (e) { $('#echolog').innerHTML = emptyBox('Could not open the archive: ' + e.message); return async () => {}; }
  const log = $('#echolog');
  if (!entries.length) {
    log.innerHTML = emptyBox(DEMO ? 'The handbook is staff-only and lives in the database. Connect Supabase (and run supabase/guidelines.sql) to unseal it.' : 'The archive is empty — run supabase/guidelines.sql on the database.');
    $('#echoform').hidden = true; return async () => {};
  }
  const idx = echoIndex(entries);
  const byId = Object.fromEntries(entries.map((e) => [String(e.id), e]));
  state.guideLog ||= [{ who: 'bot', text: `Greetings, ${state.me?.name || 'warden'}. I am **ECHO** — the staff handbook, bound to this panel. Ask me anything it covers; I answer only from what is written, and I'll tell you when something isn't.` }];
  const paint = () => { log.innerHTML = state.guideLog.map(echoMsgHtml).join(''); log.scrollTop = log.scrollHeight; };
  paint();
  $('#echosugg').innerHTML = ECHO_SUGGEST.map((s) => `<button class="echo-chip" data-ask="${esc(s)}">${esc(s)}</button>`).join('');

  // chapter index (2.0 by chapter, then the 1.0 extras)
  const groups = [];
  for (const e of entries) {
    const key = e.source === '1.0' ? '1.0' : e.source + '·' + e.chapter;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push(g = { key, label: e.source === '1.0' ? 'Older notes (Handbook 1.0)' : `${e.chapter} · ${CH_NAMES['2.0'][e.chapter] || 'Chapter'}`, items: [] });
    g.items.push(e);
  }
  $('#echoidx').innerHTML = groups.map((g) => `<div class="echo-grp"><div class="echo-grp-h">${esc(g.label)}</div>${g.items.map((e) => `<button class="echo-link" data-entry="${e.id}">${esc(e.title)}</button>`).join('')}</div>`).join('');

  let busy = false;
  const think = async (userText, reply) => {
    if (busy) return; busy = true;
    state.guideLog.push({ who: 'me', text: userText }); paint();
    log.insertAdjacentHTML('beforeend', `<div class="echo-msg bot typing"><span class="echo-ava">${ECHO_SIGIL}</span><div class="echo-bubble"><span class="echo-dots"><i></i><i></i><i></i></span> decoding the archive…</div></div>`);
    log.scrollTop = log.scrollHeight;
    await new Promise((r) => setTimeout(r, 420 + Math.random() * 480));
    state.guideLog.push({ who: 'bot', ...reply() });
    if (state.guideLog.length > 60) state.guideLog.splice(1, state.guideLog.length - 60);
    busy = false;
    if (document.body.contains(log)) paint();
  };
  const ask = (q) => { q = q.trim(); if (q) think(q, () => echoReply(q, idx, entries)); };
  const open = (id) => { const e = byId[id]; if (e) think(e.title, () => ({ entry: e, src: e })); };

  $('#echoform').addEventListener('submit', (ev) => { ev.preventDefault(); const i = $('#echoq'); ask(i.value); i.value = ''; i.focus(); });
  el.querySelector('.guide').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ask],[data-entry]'); if (!b) return;
    if (b.dataset.ask) ask(b.dataset.ask); else open(b.dataset.entry);
  });
  return async () => {};   // nothing live here: don't wipe the conversation on refresh
}

async function vInsignia(el) {
  const admin = lvl(state.me.rank) >= 3;
  el.innerHTML = `<div class="frame card"><span class="ribbon">Insignia of the server</span>
    <p class="count-line">${admin ? 'Choose which roles can be granted from the panel and the minimum rank required.' : 'Only admins can change these rules.'} Roles above the bot's own role, or managed by integrations, cannot be applied.</p>
    <div class="parch" id="rbody">${loadingBox()}</div></div>`;
  const load = async () => {
    await loadRoles();
    const rows = state.roles;
    if (!rows.length) { $('#rbody').innerHTML = emptyBox('No roles synced yet — is the bot online?'); return; }
    $('#rbody').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Role</th><th>Position</th><th>Bot can reach</th><th>Enabled in panel</th><th>Minimum rank</th></tr></thead><tbody>
    ${rows.map((r) => { const lock = !admin || r.managed || r.bot_can_manage === false; return `<tr><td>${roleChip(r.id)}${r.managed ? ' <span class="muted">(integration)</span>' : ''}</td><td>${r.position}</td>
      <td>${r.bot_can_manage === false ? badge('No', 'bad') : badge('Yes', 'good')}</td>
      <td><input type="checkbox" class="toggle" data-rid="${esc(r.id)}" ${r.assignable ? 'checked' : ''} ${lock ? 'disabled' : ''} aria-label="Enable ${esc(r.name)}"></td>
      <td><select class="input" data-rank="${esc(r.id)}" ${lock ? 'disabled' : ''} aria-label="Minimum rank for ${esc(r.name)}">${Object.entries(RANKS).map(([k, v]) => `<option value="${k}" ${r.min_rank === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></td></tr>`; }).join('')}</tbody></table></div>`;
    const save = async (id, patch) => { try { await api.updateRole(id, patch); Object.assign(state.rolesById[id], patch); toast('Insignia updated.', 'good'); } catch (e) { toast(e.message, 'bad'); load(); } };
    $$('[data-rid]').forEach((c) => c.addEventListener('change', () => save(c.dataset.rid, { assignable: c.checked })));
    $$('[data-rank]').forEach((s) => s.addEventListener('change', () => save(s.dataset.rank, { min_rank: s.value })));
  };
  await load();
}

// ─── member sheet (modal) ───
function openModal(html) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="frame modal" role="dialog" aria-modal="true"><button class="modal-close" aria-label="Close">×</button><div class="m-body">${html}</div></div>`;
  const close = () => { ov.remove(); state.modalOpen = false; document.removeEventListener('keydown', onKey); if (state.dirty) { state.dirty = false; refreshView(); } };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  $('.modal-close', ov).addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(ov); state.modalOpen = true;
  return { body: $('.m-body', ov), close };
}

function openMember(m0) {
  const { body } = openModal(loadingBox());
  const draw = async (preset = {}) => {
    const [m, hist, acts] = await Promise.all([api.member(m0.id), api.events({ memberId: m0.id, limit: 60 }), api.roleActions({ memberId: m0.id, limit: 20 })]);
    const mm = m || m0;
    const held = [...mm.roles].sort((a, b) => (state.rolesById[b]?.position || 0) - (state.rolesById[a]?.position || 0));
    const addable = state.roles.filter((r) => canAssign(r) && !held.includes(r.id));
    const removable = state.roles.filter((r) => canAssign(r) && held.includes(r.id));
    const open = acts.filter((a) => a.status === 'pending' || a.status === 'processing');
    body.innerHTML = `<span class="ribbon">Soul record</span>
      <div class="m-head">${avatar(mm.avatar_url, mm.display_name || mm.username, 68)}<div><h2>${esc(mm.display_name || mm.username)}</h2>
        <div class="muted">@${esc(mm.username)} ${mm.in_guild ? badge('In server', 'good') : badge('Departed', 'warn')} ${mm.is_bot ? badge('Bot', 'info') : ''}</div></div></div>
      <div class="m-facts">
        <div><div class="fact-k">Discord ID</div><div class="fact-v">${esc(mm.id)}<button class="copy" data-copy="${esc(mm.id)}">copy</button></div></div>
        <div><div class="fact-k">Joined</div><div class="fact-v">${esc(fmt(mm.joined_at))}</div></div>
        <div><div class="fact-k">Account created</div><div class="fact-v">${esc(ago(mm.account_created_at))}${isNewAccount(mm.account_created_at) ? '<span class="warn-new">⚠ new</span>' : ''}</div></div>
        ${mm.left_at && !mm.in_guild ? `<div><div class="fact-k">Departed</div><div class="fact-v">${esc(fmt(mm.left_at))}</div></div>` : ''}
      </div>
      <div class="section-h">Insignia</div>
      <div>${held.length ? held.map((r) => roleChip(r, mm.in_guild && canAssign(state.rolesById[r]))).join('') : '<span class="muted">No roles.</span>'}</div>
      ${mm.in_guild ? `<div class="section-h">Seal an oath</div>
      ${addable.length || removable.length ? `<form class="oath-form" id="oform">
        <label class="field">Action<select class="input" name="action"><option value="add">Grant</option><option value="remove">Revoke</option></select></label>
        <label class="field">Role<select class="input" name="role" required></select></label>
        <label class="field">Reason<input class="input" name="reason" maxlength="300" placeholder="Recorded under your name"></label>
        <button class="btn primary" type="submit">Seal</button></form>` : '<p class="muted">Your rank cannot reach any role enabled in the panel.</p>'}
      ${open.length ? `<p class="muted" style="margin:10px 0 0">⏳ ${open.length} request(s) waiting for the bot.</p>` : ''}` : ''}
      <div class="section-h">Personal chronicle</div><div class="parch">${eventsTable(hist, { member: false })}</div>`;
    $$('[data-copy]', body).forEach((b) => b.addEventListener('click', () => { navigator.clipboard?.writeText(b.dataset.copy); toast('ID copied.'); }));
    const form = $('#oform', body);
    if (form) {
      const fill = () => {
        const list = form.action.value === 'add' ? addable : removable;
        form.role.innerHTML = list.length ? list.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('') : '<option value="">— none available —</option>';
      };
      form.action.addEventListener('change', fill);
      if (preset.action) form.action.value = preset.action;
      fill();
      if (preset.role) form.role.value = preset.role;
      if (preset.role) form.reason.focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!form.role.value) return;
        const btn = $('button[type=submit]', form); btn.disabled = true;
        try {
          await api.requestRole({ member_id: mm.id, member_name: mm.username, role_id: form.role.value, action: form.action.value, reason: form.reason.value.trim() || null });
          toast('Oath sealed and sent to the bot.', 'good'); state.dirty = true; draw();
        } catch (err) { toast(/row-level security/i.test(err.message) ? 'ACCESS DENIED — your rank cannot touch that role.' : err.message, 'bad'); btn.disabled = false; }
      });
    }
    $$('[data-unrole]', body).forEach((b) => b.addEventListener('click', () => draw({ action: 'remove', role: b.dataset.unrole })));
  };
  state.redrawModal = draw;
  draw().catch((e) => { body.innerHTML = emptyBox(e.message); });
}

// ════════════════ shell, navigation & session ════════════════
async function loadRoles() {
  state.roles = await api.roles();
  state.rolesById = Object.fromEntries(state.roles.map((r) => [r.id, r]));
}

function renderLogin() {
  $('#app').innerHTML = `<div class="gate"><div class="gate-inner">
    <h1 class="wordmark">${glitch('ENMITY')}<span class="exe">.exe</span><small>moderation of the depths</small></h1>
    <div class="frame keyslot"><span class="ribbon">Staff access</span>
      <div class="slot-inner"><div class="slot-side"><span class="slot-letter">K</span><span class="slot-ico">${ICONS.pin}</span></div>
      <div><h2>Enter your access key</h2>
        <p>Use the personal key the server owner sent you. Keep it private — if it leaks, ask the owner for a new one and the old key stops working.</p>
        <form id="kform" autocomplete="off"><input class="input" name="key" required maxlength="40" placeholder="ENM-XXXXX-XXXXX-XXXXX-XXXXX" aria-label="Access key" spellcheck="false">
        <button class="btn primary" type="submit">DESCEND</button></form>
        ${DEMO ? '<div class="demo-note">Preview mode — no database connected yet. Any key starting with ENM opens an empty preview.</div>' : ''}
      </div></div>
    </div>
    <div class="term">&gt; enmity.exe --watch <span class="caret">_</span></div></div></div>`;
  const form = $('#kform'), btn = $('button', form);
  form.key.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true; btn.textContent = 'OPENING THE RIFT…';
    state.freshLogin = true;
    try { await api.signIn(form.key.value.trim()); }
    catch (err) { state.freshLogin = false; toast(err.message, 'bad'); btn.disabled = false; btn.textContent = 'DESCEND'; form.key.select(); }
  });
}

function renderNoOath() {
  $('#app').innerHTML = `<div class="gate"><div class="gate-inner"><div class="frame keyslot"><span class="ribbon">Access revoked</span>
    <div class="slot-inner"><div class="slot-side"><span class="slot-letter">✕</span></div>
    <div><p>Your key was replaced or revoked by the owner, or you are no longer on the staff list. Ask the owner for a new key if you think this is a mistake.</p>
    <button class="btn" id="out">Leave</button></div></div></div></div></div>`;
  $('#out').addEventListener('click', signOut);
}

function renderShell() {
  $('#app').innerHTML = `<div class="shell">
    <aside class="left">
      <h1 class="wordmark">${glitch('ENMITY', 'soft')}<span class="exe">.exe</span></h1>
      <nav class="nav" aria-label="Sections">${Object.entries(VIEWS).map(([k, v]) => `<button data-view="${k}" title="${esc(!BOT && NEEDS_BOT.has(k) ? 'Locked — needs the bot' : v.sub)}" class="${!BOT && NEEDS_BOT.has(k) ? 'locked' : ''}">${v.title}${!BOT && NEEDS_BOT.has(k) ? '<span class="lock" aria-label="locked">🔒︎</span>' : ''}${k === 'oaths' ? '<span class="nav-count" id="qcount" hidden></span>' : ''}</button>`).join('')}</nav>
      <section class="frame loglist" aria-label="Live log"><div class="ribbon"><span>Live Chronicle</span><span class="live-dot" title="${DEMO ? 'Simulated' : 'Live'}"></span></div>
        <div class="loglist-body" id="livelog">${loadingBox('Listening…')}</div></section>
    </aside>
    <main>
      <div class="topbar">
        <span class="tab on" id="vtab"></span>${BOT ? `<button class="tab" data-tab="chronicles">Logs</button><button class="tab" data-tab="oaths">Queue</button>
        <input class="input search" id="gsearch" type="search" placeholder="Search member…" aria-label="Search member by name, @username or ID">`
        : `<button class="tab" data-tab="wardens">Staff</button><button class="tab" data-tab="watchlog">Logins</button><span class="tab sealed" title="Server tools need the Discord bot">Limited mode · bot offline</span>`}
        <div class="me">${avatar(state.me.avatar, state.me.name, 34)}<div><div class="me-name">${esc(state.me.name)}</div><div class="me-rank">${esc(rankLabel(state.me.rank))}</div></div>
        <button class="btn small ghost" id="out">Leave</button></div>
      </div>
      ${DEMO ? '<div class="demo-banner">Preview mode: no database connected yet — the panel is empty until config.js points to your Supabase project.</div>' : ''}
      <h2 class="view-title" id="vtitle"></h2>
      <section id="view"></section>
    </main>
    <aside class="rail" id="rail" aria-label="Staff"></aside></div>`;
  $$('.nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
  // tables turn into stacked cards on phones: each cell gets its column name
  const view = $('#view');
  new MutationObserver(() => labelTables(view)).observe(view, { childList: true, subtree: true });
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));
  $('#gsearch')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    state.memFilter = { q: e.target.value, status: 'all' }; e.target.value = ''; go('souls');
  });
  $('#out').addEventListener('click', signOut);
  renderLiveLog(); renderRail();
}

async function renderLiveLog() {
  const box = $('#livelog'); if (!box) return;
  try {
    let rows;
    if (BOT) rows = await api.events({ limit: 40 });
    else { // no bot: only staff activity exists — key changes + panel logins
      const [ev, lg] = await Promise.all([api.events({ type: 'panel_access', limit: 30 }), api.logins()]);
      rows = [...ev, ...lg.slice(0, 30).map((l) => ({ type: l.kind === 'logout' ? 'staff_logout' : 'staff_login', member_name: l.mod_name || l.mod_id, created_at: l.created_at }))]
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 40);
    }
    if (!rows.length) { box.innerHTML = emptyBox('Silence, for now.'); return; }
    box.innerHTML = rows.map((e) => { const t = EVENT_TYPES[e.type] || { label: e.type, tone: 'info' };
      return `<div class="logrow"><b class="${t.tone}">${esc(t.label)}</b><span class="who">${esc(e.member_name || e.member_id || '—')}</span>
      <span class="meta">${esc(ago(e.created_at))}${e.actor_name && e.actor_id !== e.member_id ? ` · ${esc(e.actor_name)}` : ''}</span>
      ${BOT && e.member_id && e.type !== 'panel_access' ? `<button class="btn small" data-member="${esc(e.member_id)}">VIEW</button>` : ''}</div>`; }).join('');
    bindMemberLinks(box);
  } catch { box.innerHTML = emptyBox('Could not read the log.'); }
}

async function renderRail() {
  const box = $('#rail'); if (!box) return;
  try {
    const [mods, logs] = await Promise.all([api.moderators(), api.logins()]);
    const ava = BOT ? await api.avatars(mods.map((m) => m.discord_id)).catch(() => ({})) : {};
    const last = {}; // most recent login/logout per staff member (logins come newest first)
    logs.forEach((l) => { if (!last[l.mod_id]) last[l.mod_id] = l; });
    const online = (id) => id === state.me.id || (last[id] && last[id].kind !== 'logout' && Date.now() - new Date(last[id].created_at) < 3 * 36e5);
    const seen = (id) => +new Date(last[id]?.created_at || 0);
    const rows = [...mods].sort((a, b) => online(b.discord_id) - online(a.discord_id) || seen(b.discord_id) - seen(a.discord_id));
    box.innerHTML = `<div class="rail-head">Staff</div>` + rows.map((m) => `<div class="rail-item" title="${esc(m.username)} · ${esc(rankLabel(m.rank))}">
      <span class="rail-ava">${avatar(m.avatar_url || ava[m.discord_id], m.username, 52)}<i class="dot ${online(m.discord_id) ? 'on' : ''}"></i></span>
      <span class="rail-name">${esc(m.username)}</span>
      <span class="rail-sub">${online(m.discord_id) ? 'online' : last[m.discord_id] ? esc(ago(last[m.discord_id].created_at)) : esc(rankLabel(m.rank))}</span></div>`).join('');
  } catch { box.innerHTML = ''; }
}

function updateNavCount() {
  const el = $('#qcount'); if (!el) return;
  el.hidden = !state.pending; el.textContent = state.pending;
}

async function go(view) {
  if (!VIEWS[view]) view = 'abyss';
  state.view = view; state.reload = null;
  try { history.replaceState(null, '', '#' + view); } catch {}
  $$('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  $('#vtitle').innerHTML = `${VIEWS[view].title}<small>${VIEWS[view].sub}</small>`;
  $('#vtab').textContent = VIEWS[view].title;
  const el = $('#view');
  if (!BOT && NEEDS_BOT.has(view)) { el.innerHTML = lockedBox(VIEWS[view].title); return; }
  try { state.reload = (await VIEWS[view].fn(el)) || null; }
  catch (e) { el.innerHTML = `<div class="frame card"><span class="ribbon">ERR · corrupted read</span><div class="parch">${emptyBox('Failed to load: ' + e.message)}</div></div>`; }
}

function refreshView() {
  if (state.modalOpen) { state.dirty = true; return; }
  if (state.reload) state.reload().catch(() => {}); else go(state.view);
}
const scheduleRefresh = debounce(refreshView, 700);
const refreshLiveLog = debounce(renderLiveLog, 900);

function onLive(table, type, row) {
  if (!state.me?.rank) return;
  if (table === 'member_events' && type === 'INSERT') {
    const t = EVENT_TYPES[row.type] || { label: row.type, tone: '' };
    if (BOT && ['join', 'leave', 'kick', 'ban'].includes(row.type)) toast(`${t.label}: ${row.member_name || row.member_id}`, t.tone);
  }
  if (table === 'role_actions' && type === 'UPDATE' && row.requested_by_id === state.me.id) {
    if (row.status === 'done') toast('Oath sealed — role applied in Discord.', 'good');
    if (row.status === 'failed') toast(`The bot refused: ${row.error || 'unknown error'}`, 'bad');
  }
  if (table === 'member_events') refreshLiveLog();
  if (state.modalOpen && table === 'role_actions' && state.redrawModal) state.redrawModal().catch(() => {});
  if (['abyss', 'chronicles', 'oaths', 'souls'].includes(state.view) || table === 'role_actions') scheduleRefresh();
}

let entering = null;
function enter(fresh) {
  return (entering ||= (async () => {
    $('#app').innerHTML = `<div class="gate">${loadingBox('Crossing the veil…')}</div>`;
    try { state.me = await api.me(); }
    catch (e) { $('#app').innerHTML = `<div class="gate"><div class="frame keyslot" style="width:min(480px,100%)"><span class="ribbon">ERR · the waters clouded</span><div class="parch">${esc(e.message)}</div><button class="btn" id="out">Leave</button></div></div>`; $('#out').addEventListener('click', signOut); return; }
    if (!state.me?.rank) { renderNoOath(); return; }
    try {
      if (fresh || !sessionStorage.getItem('enmity_session')) {
        await api.recordAccess(fresh ? 'login' : 'sessao');
        sessionStorage.setItem('enmity_session', '1');
      }
    } catch {}
    await loadRoles().catch(() => {});
    renderShell();
    if (!state.subscribed) { state.subscribed = true; api.subscribe(onLive); }
    go(location.hash.slice(1) || 'abyss');
  })().finally(() => { entering = null; }));
}

async function signOut() {
  try { if (state.me?.rank) await api.recordAccess('logout'); } catch {}
  try { sessionStorage.removeItem('enmity_session'); } catch {}
  state.me = null; state.guideLog = null; state.guideEntries = null;
  await api.signOut();
  renderLogin();
}

// ─── rising motes from the abyss ───
function initMotes() {
  const c = $('#ash'); if (!c?.getContext) return;
  const ctx = c.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w, h; const ps = [];
  const resize = () => { w = c.width = innerWidth * dpr; h = c.height = innerHeight * dpr; };
  resize(); addEventListener('resize', resize);
  const spawn = (any) => ({ x: Math.random() * w, y: any ? Math.random() * h : h + 10, r: (Math.random() * 1.4 + .35) * dpr, vy: -(Math.random() * .3 + .08) * dpr,
    vx: (Math.random() - .5) * .12 * dpr, a: Math.random() * .4 + .08, ph: Math.random() * 6.28, red: Math.random() < .14 });
  for (let i = 0, n = Math.min(80, Math.round(innerWidth / 18)); i < n; i++) ps.push(spawn(true));
  const frame = () => {
    ctx.clearRect(0, 0, w, h);
    for (const p of ps) {
      if (!still) { p.y += p.vy; p.ph += .01; p.x += p.vx + Math.sin(p.ph) * .2 * dpr; if (p.y < -10) Object.assign(p, spawn(false)); }
      const fade = Math.min(1, p.y / (h * .35)); // motes dissolve as they rise toward the light
      ctx.globalAlpha = p.a * fade; ctx.fillStyle = p.red ? '#d0394f' : '#e2ead0';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
    }
    if (!still && !document.hidden) requestAnimationFrame(frame);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !still) requestAnimationFrame(frame); });
  frame();
}

// ─── boot ───
async function boot() {
  initMotes();
  if (!DEMO && !window.supabase) { $('#app').innerHTML = `<div class="gate"><div class="frame keyslot" style="width:min(480px,100%)"><span class="ribbon">ERR · no connection</span><div class="parch">Could not load the Supabase client.</div></div></div>`; return; }
  api.onAuth((ev) => {
    if (ev === 'SIGNED_OUT') { if (state.me) { state.me = null; renderLogin(); } }
    else if (ev === 'SIGNED_IN' && !state.me) { enter(!!state.freshLogin); state.freshLogin = false; }
  });
  const s = await api.session().catch(() => null);
  if (s) enter(false); else renderLogin();
  setInterval(() => { if (state.me?.rank) renderRail(); }, 60e3);
}
boot();
})();
