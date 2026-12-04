// ═══════════ ENMITY.EXE — redeem-key (Supabase Edge Function) ═══════════
// Trades a staff access key (ENM-XXXXX-…) for a Supabase session.
//   1. hashes the key and looks it up (keys are issued by the owner console)
//   2. checks the owner is still staff
//   3. makes sure an auth user exists for that staff member and stamps
//      app_metadata { discord_id, key_id } — the database only honours the
//      session while key_id is that person's current key
//   4. returns a magic-link token_hash; the browser calls auth.verifyOtp() with it
// Deploy:  supabase functions deploy redeem-key --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';

// Sites allowed to log in: the public panel + local testing. Override with the
// PANEL_ORIGIN secret (comma-separated list) if the site address changes.
const ORIGINS = (Deno.env.get('PANEL_ORIGIN') ?? 'https://exepanel.vercel.app,http://localhost:5522,http://127.0.0.1:5522')
  .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const allowed = !origin || ORIGINS.includes(origin);
  const CORS = {
    'Access-Control-Allow-Origin': origin && allowed ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!allowed) return json({ error: 'This site is not allowed to log in.' }, 403);
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  const { key } = await req.json().catch(() => ({ key: null }));
  const norm = typeof key === 'string' ? key.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  if (!/^ENM[0-9A-F]{20}$/.test(norm)) return json({ error: 'That is not a valid key.' }, 400);

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const hash = await sha256(norm);
  const { data: tok } = await sb.from('panel_tokens').select('discord_id,expires_at').eq('token_hash', hash).maybeSingle();
  if (!tok || (tok.expires_at && new Date(tok.expires_at) < new Date())) {
    return json({ error: 'Key is invalid, revoked or replaced. Ask the owner for a new one.' }, 401);
  }
  const { data: mod } = await sb.from('moderators').select('discord_id').eq('discord_id', tok.discord_id).maybeSingle();
  if (!mod) return json({ error: 'You are no longer on the staff list.' }, 403);

  const meta = { discord_id: mod.discord_id, key_id: hash, provider: 'panel-key' };
  // synthetic e-mail: never receives mail, only identifies the auth user
  const email = `${mod.discord_id.toLowerCase().replace(/[^a-z0-9-]/g, '')}@panel.enmity.example.com`;
  const created = await sb.auth.admin.createUser({ email, email_confirm: true, app_metadata: meta });
  if (created.error && !/already/i.test(created.error.message)) return json({ error: 'Could not open a session.' }, 500);

  const { data: link, error } = await sb.auth.admin.generateLink({ type: 'magiclink', email });
  if (error || !link?.properties?.hashed_token || !link.user) return json({ error: 'Could not open a session.' }, 500);
  const upd = await sb.auth.admin.updateUserById(link.user.id, { app_metadata: meta });
  if (upd.error) return json({ error: 'Could not open a session.' }, 500);

  await sb.from('panel_tokens').update({ last_used_at: new Date().toISOString() }).eq('token_hash', hash);
  return json({ token_hash: link.properties.hashed_token });
});
