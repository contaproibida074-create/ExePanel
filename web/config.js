// Panel configuration.
// Leave SUPABASE_URL and SUPABASE_ANON_KEY empty to run in PREVIEW MODE
// (empty panel, no data, nothing is saved).
//
// The anon key is public by design: security comes from the RLS policies in schema.sql.
// NEVER put the service_role key here — it lives only in the bot.
window.PANEL_CONFIG = {
  SUPABASE_URL: "https://uncqhwiajarkvmnzyktj.supabase.co",   // project "exemod"
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVuY3Fod2lhamFya3Ztbnp5a3RqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0MDM3OTIsImV4cCI6MjExMTk3OTc5Mn0.NU7wollongthQ8SiqVbHZvW0lmMJ9et3yUPkoHm4V0o",
  GUILD_NAME: "Enmity .exe",
  // false = the Discord bot is not running yet: server logs, members, role
  // queue and server stats are shown as locked. Switch to true once it runs.
  BOT_ENABLED: false,
};
