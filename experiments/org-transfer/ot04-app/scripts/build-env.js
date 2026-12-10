// OT04 build step: records which Supabase env vars the BUILD saw (names only), so a build made
// during the env-var gap shows an empty list in /build-env.json.
const fs = require("node:fs");
const out = process.env.OT04_OUT || "public";
fs.mkdirSync(out, { recursive: true });
const names = Object.keys(process.env).filter((k) => /SUPABASE|POSTGRES/.test(k)).sort();
fs.writeFileSync(
  `${out}/build-env.json`,
  JSON.stringify({ built_at: new Date().toISOString(), supabase_vars: names }, null, 2),
);
console.log(`build saw ${names.length} Supabase/Postgres vars`);
