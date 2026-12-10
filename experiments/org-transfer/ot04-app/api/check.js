// OT04 probe: reports which Supabase env vars this deployment carries (names only, never values)
// and whether the project answers with them. Env vars are fixed per deployment at deploy time.
module.exports = async (req, res) => {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const present = Object.keys(process.env).filter((k) => /SUPABASE|POSTGRES/.test(k)).sort();
  let health = null;
  if (url && key) {
    try {
      const r = await fetch(`${url}/auth/v1/health`, { headers: { apikey: key } });
      health = r.status;
    } catch (e) {
      health = `error: ${e.message}`;
    }
  }
  res.setHeader("cache-control", "no-store");
  res.status(200).json({
    deployment: process.env.VERCEL_DEPLOYMENT_ID || null,
    env: process.env.VERCEL_ENV || null,
    supabase_vars: present,
    has_url: Boolean(url),
    has_key: Boolean(key),
    auth_health: health,
  });
};
