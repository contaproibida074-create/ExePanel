# ENMITY.EXE — Depths moderation panel

A dark web panel for the **Enmity .exe** Discord staff, laid out like a game main menu:
wordmark and text menu on the left with a live log, figure "slots" in the middle, staff rail on the right.

| Section | Needs the bot? | What it shows |
|---|---|---|
| **Overview** | partly | staff, online now, logins (always) · joins/leaves/members/chart (bot) |
| **Cases** | no | case log with proof + warn counter (Handbook 2.0 ladder, 30-day reset, wipes, Hoster/Sentinel strikes); admins can overturn, nothing is deleted |
| **Staff Logins** | no | every login, logoff and session of each staff member |
| **Staff** | no | who has access, rank, avatar, last seen (read-only; the owner manages it) |
| **Guidelines** | no | the staff handbook + ECHO.EXE, a scripted help-desk bot that answers only from it (no AI model; data in `guideline_entries`, staff-only) |
| **Logs** | yes | joins, leaves, kicks, bans, unbans, role changes, nicknames, each with who did it |
| **Members** | yes | member search, record and history |
| **Role Queue** | yes | role requests made in the panel, applied by the bot |
| **Roles** | yes | which roles the panel may assign and the minimum rank |

While `BOT_ENABLED` is `false` in `web/config.js` (current setting) the bot-dependent sections are shown
**sealed** and the panel runs in **limited mode**. Set it to `true` once the bot is running.

## Login: personal keys issued by the owner

- The owner runs the **owner console** on their own computer (`owner/owner.py`, `http://127.0.0.1:8787`).
- There the owner adds each staff member (name, avatar link, rank, optional Discord ID) and clicks
  **Generate key**. The key (`ENM-XXXXX-XXXXX-XXXXX-XXXXX`) is shown **once**; the owner sends it privately.
- The key is that person's login until the owner generates a new one or revokes it. Either action logs
  them out **immediately**, even on devices already signed in.
- Only the SHA-256 hash of each key is stored (`panel_tokens`).
- The site sends the key to the Edge Function `redeem-key`, which opens a Supabase session stamped with
  `discord_id` and `key_id` in `app_metadata` (users cannot edit it). The database only honours the session
  while `key_id` is the person's current key.

### Why the owner console is safe
- It listens on **127.0.0.1 only** — nothing else on the network or internet can reach it.
- It rejects requests addressed to any other host name (DNS-rebinding protection) and requires a custom
  header on every change (other websites open in your browser cannot drive it).
- It is the only place that holds the `service_role` key (in `owner/.env`). Never publish that folder's `.env`.

```
 owner console (127.0.0.1) ──service_role──▶ Supabase ◀──anon key + RLS── static site (web/)
   add staff · keys                          ▲    ▲                         │ key → redeem-key
                                             │    └── Edge Function ◀───────┘
 Discord ──events──▶ bot (later) ────────────┘
```

## Try it now (demo mode)

- Site: serve `web/` (`python -m http.server` inside it). Any key starting with `ENM` logs in.
- Owner console: `python owner/owner.py`, then open http://127.0.0.1:8787. Without `owner/.env` it runs on
  in-memory data (keys made there don't work on a real panel).

## Going live

### 1. Supabase
1. Create a project at supabase.com.
2. In the **SQL Editor**, paste and run `supabase/schema.sql`, then `supabase/cases.sql` (case log) and `supabase/guidelines.sql` (the handbook for the Guidelines section; re-run it after editing the text).
3. Deploy the Edge Function (Supabase CLI):
   ```bash
   supabase login
   supabase link --project-ref YOUR-PROJECT-REF
   supabase functions deploy redeem-key --no-verify-jwt
   supabase secrets set PANEL_ORIGIN=https://your-panel.example   # optional: only your site may call it
   ```

### 2. Owner console (your computer)
1. `copy owner\.env.example owner\.env` and fill `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
2. `python owner/owner.py` (Python 3, no packages needed) and open http://127.0.0.1:8787.
3. Add yourself as **Admin**, generate your key, then add the rest of the staff.

### 3. Site
1. In `web/config.js`, fill `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the **anon** key, never service_role).
2. Publish `web/` on GitHub Pages, Netlify or Cloudflare Pages.

### 4. Bot (later — unlocks the sealed sections)
1. At discord.com/developers create an application → **Bot**: token + **Server Members Intent**.
2. Invite it with **Manage Roles** and **View Audit Log**; put its role above the roles it applies.
3. `cd bot`, `cp .env.example .env`, fill it, `npm install`, `npm start`. Keep it online 24/7.
4. Fill the staff members' real Discord IDs in the owner console, then set `BOT_ENABLED: true` in `web/config.js`.

## Notes
- Free Supabase projects pause after a week without activity.
- "Online" on the staff rail means "logged in to the panel in the last 3 hours", not Discord presence.
- The look is inspired by Deepwoken's menus, but logo, sigil and texts are original. Don't use official game art without permission.
