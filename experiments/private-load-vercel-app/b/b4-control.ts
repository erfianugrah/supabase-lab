// B4 control: does Storage validate the apikey at all? Deleted key vs a never-issued key vs none.
import { secret, req, log, redact } from "./lib";
const old = process.argv[2] === "old"; const k = secret("keys.json");
const cases: [string, Record<string, string>][] = [["never-issued sb_publishable_ key", { apikey: "sb_publishable_neverIssued0000000000000_00000000" }], ["non-key string", { apikey: "garbage" }], ["no apikey", {}], ["current publishable", { apikey: k.pub }]];
if (old) cases.unshift(["deleted publishable (later recheck)", { apikey: secret("oldkey.json").pub }]);
for (const [n, h] of cases) for (const [s, p] of [["Storage GET /bucket", "/storage/v1/bucket"], ["REST", "/rest/v1/notes?select=id"], ["Auth /settings", "/auth/v1/settings"]]) {
  const r = await req(p!, h); log(`| B4 | control: ${n} | ${s} ${r.status} ${redact(r.text).slice(0, 90)} |`);
}
