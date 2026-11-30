/**
 * TPA07 - is an Ed25519 (JWS `EdDSA`, JWK `kty: OKP`) issuer accepted as
 * third-party auth on a managed project, end to end? TPA01-TPA06 used ES256
 * only. Plan docs/plans/2026-10-02-replica-cluster-tpa.md H5.
 *
 *   TPA07-control  an ES256 issuer (the TPA01 shape) registered first, so a
 *                  refusal of the EdDSA token below is not a broken fixture:
 *                  its token on PostgREST, Storage and Realtime.
 *   TPA07a         register a second issuer whose JWKS holds one Ed25519 key:
 *                  the Management API's answer verbatim, then the
 *                  integration's resolved_jwks (kids, kty) and resolved_at.
 *   TPA07b-<side>  an EdDSA token from that issuer on PostgREST, Storage and
 *                  Realtime, polled every 5 s for up to 180 s after
 *                  registration; every distinct answer is kept verbatim.
 *   TPA07c-<side>  negative controls, only meaningful where TPA07b accepted:
 *                  `forged` (the registered Ed25519 kid, signed by another
 *                  Ed25519 key) and `unknownkid` (another Ed25519 key with its
 *                  own kid).
 *   TPA07d-<side>  regression check after the Ed25519 registration: the ES256
 *                  control token again, and the legacy anon key as bearer on
 *                  PostgREST - does an OKP key in the trusted set break the
 *                  verifiers for tokens that worked before?
 *   TPA07e         GoTrue `/auth/v1/user` with the EdDSA token (expected 403,
 *                  as TPA01 for ES256).
 *
 * n = 1 per run; the RUNLOG states how many runs. DESTRUCTIVE: deploys two
 * JWKS functions, registers two issuers, creates a table, a bucket and three
 * policies; all removed in finally. Runs against PVLAB_REF.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { fetchKeys } from "../../../harness/src/platform";
import { cleanupPrefix } from "../../edge-function-limits/lib/ef";
import { apiGet, deleteTpa, generateIdp, getTpa, mint, publishJwks, registerTpa, setupIssuer, sleep } from "../lib/idp";
import { SIDES, type Side, SideProber, setupSides, teardownSides, type SideResult } from "../lib/sides";

const P = "pvlab-tpa07-";
const NAME = "tpa07";

const fmt = (r: SideResult) => `${r.status} ${r.text}`;

const mod: TestModule = {
  id: "TPA07",
  title: "Ed25519 (EdDSA) issuer as third-party auth: PostgREST, Storage, Realtime",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.ref) return [{ id: "TPA07", title: this.title, status: "skip", detail: "no project ref (PVLAB_REF)" }];
    const keys = await fetchKeys(ctx);
    const out: TestResult[] = [];
    const ids: string[] = [];
    let prober: SideProber | null = null;
    try {
      await cleanupPrefix(ctx, P);
      const fx = await setupSides(ctx, NAME, keys.service);
      prober = new SideProber(ctx, keys.anon, fx);
      const probe = (side: Side, tok: string) => prober![side](tok);

      // Control: ES256 issuer, the shape TPA01-TPA06 proved.
      const es = await setupIssuer(ctx, `${P}es`, keys.anon, `/rest/v1/${fx.table}?select=id`);
      if (es.tpaId) ids.push(es.tpaId);
      const esTok = await mint(es.idp, { sub: crypto.randomUUID(), iss: es.iss });
      const ctl: Record<string, SideResult> = {};
      for (const s of SIDES) ctl[s] = await probe(s, esTok);
      out.push({
        id: "TPA07-control",
        title: "ES256 control issuer: its token on each side",
        status: SIDES.every((s) => ctl[s]!.ok) ? "pass" : "fail",
        detail: `fixtures ${fx.notes}; jwks ${es.jwksStatus}; register ${es.regStatus}; PostgREST first 200 ${es.restAcceptedAfterS}s after registration; ${SIDES.map((s) => `${s} ${fmt(ctl[s]!)}`).join("; ")}`,
        measurements: { register_status: es.regStatus, rest_accepted_after_s: es.restAcceptedAfterS },
      });
      if (!es.tpaId) return out;

      // TPA07a - register the Ed25519 issuer.
      const ed = await generateIdp("EdDSA");
      const pub = await publishJwks(ctx, `${P}ed`, ed.publicJwk);
      const reg = pub.ok ? await registerTpa(ctx, pub.url) : { status: 0, id: "", body: "jwks function not live" };
      if (reg.id) ids.push(reg.id);
      const t0 = Date.now();
      await sleep(3_000);
      const info = reg.id ? await getTpa(ctx, reg.id) : null;
      out.push({
        id: "TPA07a",
        title: "register a jwks_url issuer whose JWKS holds one Ed25519 (OKP) key",
        status: reg.id ? "pass" : "fail",
        detail: `jwks ${pub.status}; POST third-party-auth ${reg.status} ${reg.body}; 3 s later the integration: resolved_jwks kids ${info ? JSON.stringify(info.kids) : "-"} kty ${info ? JSON.stringify(info.ktys) : "-"} (registered kid ${ed.kid === info?.kids[0] ? "listed" : "not listed"}), resolved_at ${info?.resolvedAt || "empty"}; row ${info?.text ?? "-"}`,
        measurements: { register_status: reg.status, resolved_keys: info?.kids.length ?? -1 },
      });
      if (!reg.id) return out;

      // TPA07b - EdDSA token per side, polled up to 180 s after registration.
      const edTok = await mint(ed, { sub: crypto.randomUUID(), iss: pub.url });
      const firstOk: Record<string, number> = { rest: -1, storage: -1, realtime: -1 };
      const seen: Record<string, Set<string>> = { rest: new Set(), storage: new Set(), realtime: new Set() };
      const last: Record<string, SideResult> = {};
      while (Date.now() - t0 < 180_000) {
        for (const s of SIDES) {
          if (firstOk[s]! >= 0) continue;
          const r = await probe(s, edTok);
          last[s] = r;
          if (r.ok) firstOk[s] = Math.round((Date.now() - t0) / 1000);
          else seen[s]!.add(fmt(r));
        }
        if (SIDES.every((s) => firstOk[s]! >= 0)) break;
        await sleep(5_000);
      }
      for (const s of SIDES) {
        out.push({
          id: `TPA07b-${s}`,
          title: `EdDSA token from the registered Ed25519 issuer on ${s}`,
          status: firstOk[s]! >= 0 ? "pass" : "fail",
          detail: `${firstOk[s]! >= 0 ? `accepted ${firstOk[s]}s after registration` : "never accepted in 180 s"}; last ${fmt(last[s]!)}; distinct refusals: ${seen[s]!.size ? [...seen[s]!].join(" | ") : "none"}`,
          measurements: { accepted: firstOk[s]! >= 0 ? 1 : 0, accepted_after_s: firstOk[s]! },
        });
      }

      // TPA07c - negative controls.
      const other = await generateIdp("EdDSA");
      const forged = await mint({ ...other, kid: ed.kid }, { sub: crypto.randomUUID(), iss: pub.url });
      const unknownkid = await mint(other, { sub: crypto.randomUUID(), iss: pub.url });
      for (const s of SIDES) {
        const f = await probe(s, forged);
        const u = await probe(s, unknownkid);
        out.push({
          id: `TPA07c-${s}`,
          title: `forged and unknown-kid EdDSA tokens on ${s}`,
          status: !f.ok && !u.ok ? "pass" : "fail",
          detail: `forged ${fmt(f)}; unknownkid ${fmt(u)} (expected both refused${firstOk[s]! < 0 ? "; the genuine EdDSA token was refused too, so this row cannot show signature checking" : ""})`,
          measurements: { forged_accepted: f.ok ? 1 : 0, unknownkid_accepted: u.ok ? 1 : 0 },
        });
      }

      // TPA07d - the ES256 control and the anon key after the OKP registration.
      for (const s of SIDES) {
        const r = await probe(s, esTok);
        out.push({
          id: `TPA07d-${s}`,
          title: `ES256 control token on ${s} after the Ed25519 issuer is registered`,
          status: r.ok ? "pass" : "fail",
          detail: `${fmt(r)} (expected accepted, as in TPA07-control)`,
          measurements: { accepted: r.ok ? 1 : 0 },
        });
      }
      // The anon role has no read policy here, so 200 [] or a permission
      // error both mean the JWT verified; a PGRST3xx code means it did not.
      const anonRest = await apiGet(ctx, `/rest/v1/${fx.table}?select=id`, keys.anon, keys.anon);
      out.push({
        id: "TPA07d-anon-rest",
        title: "legacy anon key as bearer on PostgREST after the Ed25519 issuer is registered",
        status: anonRest.status !== 0 && !anonRest.code.startsWith("PGRST3") ? "pass" : "fail",
        detail: `${anonRest.status} ${anonRest.text} (expected no JWT error: PGRST3xx would mean the anon JWT stopped verifying)`,
        measurements: { status: anonRest.status },
      });

      // TPA07e - GoTrue control.
      const gt = await prober.gotrue(edTok);
      out.push({
        id: "TPA07e",
        title: "GoTrue /auth/v1/user with the EdDSA token",
        status: gt.ok ? "fail" : "pass",
        detail: `${fmt(gt)} (expected refused, as TPA01 for ES256)`,
        measurements: { status: Number(gt.status) },
      });
    } catch (e) {
      out.push({ id: "TPA07", title: this.title, status: "fail", detail: `threw: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      prober?.close();
      const notes: string[] = [];
      for (const id of ids) notes.push(`tpa delete ${await deleteTpa(ctx, id)}`);
      notes.push(await teardownSides(ctx, NAME, keys.service).catch((e) => `teardown threw ${String(e)}`));
      const c = await cleanupPrefix(ctx, P).catch(() => ({ deleted: 0, left: ["threw"] }));
      notes.push(`functions deleted ${c.deleted}${c.left.length ? ` LEFT ${c.left.join(",")}` : ""}`);
      out.push({ id: "TPA07z", title: "cleanup: issuers, bucket, policies, table, JWKS functions", status: c.left.length ? "fail" : "pass", detail: notes.join("; ") });
    }
    return out;
  },
};

export default mod;
