// Create the throwaway project in the named Team-plan org and fetch its keys.
import { randomBytes } from "node:crypto";
import { mgmt, saveSecret, log, sleep, secret } from "./lib";
const ORG_NAME = process.env.LAB_ORG_NAME!;
const orgs = (await mgmt("GET", "/organizations")).json as any[];
const org = orgs.find((o) => o.name === ORG_NAME);
if (!org) throw new Error("org not found");
const slug = org.slug ?? org.id;
const detail = (await mgmt("GET", `/organizations/${slug}`)).json;
log(`org plan=${detail.plan}`);
if (detail.plan !== "team") throw new Error("not a team org");
const db_pass = randomBytes(24).toString("base64url");
const name = `lab-plva-b-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
saveSecret("project.json", { db_pass, name });
const c = await mgmt("POST", "/projects", { name, organization_slug: slug, db_pass, region: "ap-southeast-1", desired_instance_size: "micro" });
if (c.status >= 300) throw new Error(`create ${c.status} ${c.text}`);
const ref = c.json.id ?? c.json.ref;
saveSecret("project.json", { db_pass, name, ref });
log(`project created ${name} at ${new Date().toISOString()} http=${c.status}`);
for (;;) {
  const p = (await mgmt("GET", `/projects/${ref}`)).json;
  if (p.status === "ACTIVE_HEALTHY") break;
  await sleep(10000);
}
log(`ACTIVE_HEALTHY at ${new Date().toISOString()}`);
