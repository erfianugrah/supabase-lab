/**
 * TPA08 - when a jwks_url issuer rotates its Ed25519 key, when does each
 * managed verifier start accepting the new kid and stop accepting the old
 * one? Plan docs/plans/2026-10-02-replica-cluster-tpa.md H6. key-rotation R02
 * found the consumer's resolved key set frozen at integration creation for an
 * `oidc_issuer_url` issuer (a Supabase project as IdP); this is the same
 * question for a `jwks_url` issuer, asked of PostgREST, Storage and Realtime
 * separately.
 *
 * Per round (TPA08_ROUNDS, default 2, run one after the other):
 *   setup   JWKS {k1} served by an Edge Function, registered, polled until
 *           all three sides accept a k1 token.
 *   add     the function is redeployed to serve {k1, k2}. From the first
 *           moment the URL serves both kids, every ~2 s: a k1 token and a k2
 *           token on each side; every ~10 s the integration's resolved_jwks
 *           kids. Ends when k2 is accepted on every side or after
 *           TPA08_PHASE_MS (default 600 000).
 *   remove  redeployed to serve {k2} only; same polling until k1 is refused on
 *           every side or TPA08_PHASE_MS.
 *   rereg   only if add or remove did not converge on every side: delete the
 *           integration and register the same jwks_url again, then poll until
 *           k2 is accepted and k1 refused everywhere, or TPA08_REREG_MS
 *           (default 900 000). This is the operator's lever if the key set is
 *           frozen.
 *
 * A tick probes all six (side, token) pairs concurrently, then sleeps ~2 s;
 * the effective cadence is phase seconds / ticks, reported on each phase's
 * resolved row. Every row is `info`: the times are the measurement. Each side keeps its
 * state transitions (token, accepted/refused, seconds since the phase's JWKS
 * was first served) and the first refusal text verbatim; the rereg rows also
 * list every distinct non-accepting answer per token. A Realtime probe that
 * reached no verifier (socket did not open, probe threw) is counted apart and
 * does not change the token's state: on 2026-10-26 a `no_socket` right after
 * the re-register was first recorded as k1 "refused@6s".
 *
 * DESTRUCTIVE: deploys one JWKS function per round, registers one issuer per
 * round, creates a table, a bucket and three policies; all removed in finally.
 * Runs against PVLAB_REF.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { fetchKeys } from "../../../harness/src/platform";
import { cleanupPrefix } from "../../edge-function-limits/lib/ef";
import { deleteTpa, generateIdp, getTpa, type Idp, jwksKids, listTpa, mint, publishJwks, registerTpa, sleep } from "../lib/idp";
import { SIDES, type Side, SideProber, setupSides, teardownSides } from "../lib/sides";

const P = "pvlab-tpa08-";
const NAME = "tpa08";
const TICK_MS = 2_000;

interface Track {
  /** seconds since phase start of each accepted/refused change, per token */
  transitions: string[];
  state: boolean | null;
  firstOk: number;
  firstRefused: number;
  firstRefusedText: string;
  /** every distinct non-accepting answer, "<text> @<first s>", in order seen (capped at 6) */
  answers: string[];
  /** probes that reached no verifier (Realtime socket did not open, probe threw): not counted as refused */
  inconclusive: number;
}

const newTrack = (): Track => ({ transitions: [], state: null, firstOk: -1, firstRefused: -1, firstRefusedText: "", answers: [], inconclusive: 0 });

function note(t: Track, ok: boolean, at: number, text: string, reached = true): void {
  if (!ok && !t.answers.some((a) => a.startsWith(`${text} @`)) && t.answers.length < 6) t.answers.push(`${text} @${at}s`);
  if (!reached) {
    t.inconclusive++;
    return;
  }
  if (t.state !== ok) t.transitions.push(`${ok ? "ok" : "refused"}@${at}s`);
  t.state = ok;
  if (ok && t.firstOk < 0) t.firstOk = at;
  if (!ok && t.firstRefused < 0) {
    t.firstRefused = at;
    t.firstRefusedText = text;
  }
}

const mod: TestModule = {
  id: "TPA08",
  title: "Ed25519 issuer key rotation: when each side accepts the new kid and drops the old",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.ref) return [{ id: "TPA08", title: this.title, status: "skip", detail: "no project ref (PVLAB_REF)" }];
    const rounds = Number(process.env.TPA08_ROUNDS ?? 2);
    const phaseMs = Number(process.env.TPA08_PHASE_MS ?? 600_000);
    const reregMs = Number(process.env.TPA08_REREG_MS ?? 900_000);
    const keys = await fetchKeys(ctx);
    const out: TestResult[] = [];
    const ids: string[] = [];
    let prober: SideProber | null = null;
    try {
      await cleanupPrefix(ctx, P);
      const fx = await setupSides(ctx, NAME, keys.service);
      prober = new SideProber(ctx, keys.anon, fx);
      const pr = prober;

      for (let round = 1; round <= rounds; round++) {
        const R = `TPA08-r${round}`;
        const slug = `${P}r${round}`;
        const k1 = await generateIdp("EdDSA");
        const k2 = await generateIdp("EdDSA");
        const pub = await publishJwks(ctx, slug, k1.publicJwk);
        const reg = pub.ok ? await registerTpa(ctx, pub.url) : { status: 0, id: "", body: "jwks function not live" };
        let tpaId = reg.id;
        if (tpaId) ids.push(tpaId);
        const tok = (k: Idp) => mint(k, { sub: crypto.randomUUID(), iss: pub.url });
        const t1 = await tok(k1);
        const t2 = await tok(k2);

        // setup: k1 accepted everywhere
        const tS = Date.now();
        const setupOk: Record<string, number> = { rest: -1, storage: -1, realtime: -1 };
        while (tpaId && Date.now() - tS < 180_000 && SIDES.some((s) => setupOk[s]! < 0)) {
          for (const s of SIDES) if (setupOk[s]! < 0 && (await pr[s](t1)).ok) setupOk[s] = Math.round((Date.now() - tS) / 1000);
          if (SIDES.some((s) => setupOk[s]! < 0)) await sleep(TICK_MS);
        }
        const setupDone = SIDES.every((s) => setupOk[s]! >= 0);
        out.push({
          id: `${R}-setup`,
          title: `round ${round}: issuer with JWKS {k1} registered, k1 accepted on every side`,
          status: setupDone ? "pass" : "fail",
          detail: `jwks ${pub.status}; register ${reg.status}${reg.id ? "" : ` ${reg.body}`}; k1 first accepted (s after registration): ${SIDES.map((s) => `${s} ${setupOk[s]}`).join(", ")}`,
          measurements: Object.fromEntries(SIDES.map((s) => [`${s}_k1_ok_s`, setupOk[s]!])),
        });
        if (!setupDone) continue;

        /** One poll: k1 and k2 on every side, all six probes concurrently so a tick stays near TICK_MS. */
        const tick = async (tr: Record<string, { k1: Track; k2: Track }>, at: number) => {
          const res = await Promise.all(SIDES.flatMap((s) => [t1, t2].map((t) => pr[s as Side](t))));
          SIDES.forEach((s, i) => {
            const a = res[2 * i]!;
            const b = res[2 * i + 1]!;
            // A Realtime probe that never reached the verifier (no socket, threw) is not a refusal.
            const reached = (r: { status: number | string }) => r.status !== "no_socket" && r.status !== "threw";
            note(tr[s]!.k1, a.ok, at, `${a.status} ${a.text}`, reached(a));
            note(tr[s]!.k2, b.ok, at, `${b.status} ${b.text}`, reached(b));
          });
        };

        /** Redeploy the JWKS, wait until the URL serves exactly `want`, then poll. */
        const phase = async (label: string, keysServed: Idp[], done: (tr: Record<string, { k1: Track; k2: Track }>) => boolean) => {
          const want = keysServed.map((k) => k.kid).sort().join(",");
          const tD = Date.now();
          const dep = await publishJwks(ctx, slug, keysServed.map((k) => k.publicJwk));
          let served = "";
          while (Date.now() - tD < 180_000) {
            served = (await jwksKids(pub.url)).sort().join(",");
            if (served === want) break;
            await sleep(1_000);
          }
          const servedAfter = Math.round((Date.now() - tD) / 1000);
          const t0 = Date.now();
          const tr: Record<string, { k1: Track; k2: Track }> = Object.fromEntries(SIDES.map((s) => [s, { k1: newTrack(), k2: newTrack() }]));
          const resolved: string[] = [];
          let lastResolved = "";
          let ticks = 0;
          while (Date.now() - t0 < phaseMs) {
            const at = Math.round((Date.now() - t0) / 1000);
            await tick(tr, at);
            if (ticks % 5 === 0 && tpaId) {
              const g = await getTpa(ctx, tpaId);
              const kids = g.kids.map((k) => (k === k1.kid ? "k1" : k === k2.kid ? "k2" : "other")).join("+") || "none";
              if (kids !== lastResolved) resolved.push(`${kids}@${at}s`);
              lastResolved = kids;
            }
            ticks++;
            if (done(tr)) break;
            await sleep(TICK_MS);
          }
          return { tr, resolved, served, want, servedAfter, deployStatus: dep.status, durationS: Math.round((Date.now() - t0) / 1000), ticks };
        };

        // add: {k1, k2}
        const add = await phase("add", [k1, k2], (tr) => SIDES.every((s) => tr[s]!.k2.state === true));
        for (const s of SIDES) {
          const x = add.tr[s]!;
          out.push({
            id: `${R}-add-${s}`,
            title: `round ${round}, JWKS now {k1, k2}: ${s}`,
            status: "info",
            detail: `k2 ${x.k2.firstOk >= 0 ? `first accepted ${x.k2.firstOk}s after the URL served both kids` : `never accepted in ${add.durationS}s`}; k2 transitions ${x.k2.transitions.join(" ")}; k2 first refusal ${x.k2.firstRefusedText || "none"}; k1 transitions ${x.k1.transitions.join(" ")}`,
            measurements: { k2_ok_s: x.k2.firstOk, k1_refused_s: x.k1.firstRefused, phase_s: add.durationS },
          });
        }
        out.push({
          id: `${R}-add-resolved`,
          title: `round ${round}, JWKS now {k1, k2}: the integration's resolved_jwks`,
          status: "info",
          detail: `redeploy ${add.deployStatus}; URL served {k1,k2} ${add.servedAfter}s after the redeploy call (${add.served === add.want ? "matched" : `last served ${add.served}`}); resolved_jwks kids over the phase: ${add.resolved.join(" ")}; phase ${add.durationS}s, ${add.ticks} ticks`,
          measurements: { url_served_s: add.servedAfter, phase_s: add.durationS },
        });

        // remove: {k2}
        const rm = await phase("remove", [k2], (tr) => SIDES.every((s) => tr[s]!.k1.state === false));
        for (const s of SIDES) {
          const x = rm.tr[s]!;
          out.push({
            id: `${R}-remove-${s}`,
            title: `round ${round}, JWKS now {k2}: ${s}`,
            status: "info",
            detail: `k1 ${x.k1.firstRefused >= 0 ? `first refused ${x.k1.firstRefused}s after the URL served only k2: ${x.k1.firstRefusedText}` : `still accepted after ${rm.durationS}s`}; k1 transitions ${x.k1.transitions.join(" ")}; k2 transitions ${x.k2.transitions.join(" ")}${x.k2.firstRefusedText ? `; k2 first refusal ${x.k2.firstRefusedText}` : ""}`,
            measurements: { k1_refused_s: x.k1.firstRefused, k2_ok_s: x.k2.firstOk, phase_s: rm.durationS },
          });
        }
        out.push({
          id: `${R}-remove-resolved`,
          title: `round ${round}, JWKS now {k2}: the integration's resolved_jwks`,
          status: "info",
          detail: `redeploy ${rm.deployStatus}; URL served {k2} ${rm.servedAfter}s after the redeploy call (${rm.served === rm.want ? "matched" : `last served ${rm.served}`}); resolved_jwks kids over the phase: ${rm.resolved.join(" ")}; phase ${rm.durationS}s, ${rm.ticks} ticks`,
          measurements: { url_served_s: rm.servedAfter, phase_s: rm.durationS },
        });

        // rereg: only if a side did not converge
        const converged = SIDES.every((s) => add.tr[s]!.k2.firstOk >= 0 && rm.tr[s]!.k1.state === false);
        if (!converged && tpaId) {
          const del = await deleteTpa(ctx, tpaId);
          ids.splice(ids.indexOf(tpaId), 1);
          const re = await registerTpa(ctx, pub.url);
          tpaId = re.id;
          if (tpaId) ids.push(tpaId);
          const tR = Date.now();
          const tr: Record<string, { k1: Track; k2: Track }> = Object.fromEntries(SIDES.map((s) => [s, { k1: newTrack(), k2: newTrack() }]));
          while (tpaId && Date.now() - tR < reregMs) {
            const at = Math.round((Date.now() - tR) / 1000);
            await tick(tr, at);
            if (SIDES.every((s) => tr[s]!.k2.state === true && tr[s]!.k1.state === false)) break;
            await sleep(TICK_MS);
          }
          const reregS = Math.round((Date.now() - tR) / 1000);
          const g = tpaId ? await getTpa(ctx, tpaId) : null;
          const kids = g ? g.kids.map((k) => (k === k1.kid ? "k1" : k === k2.kid ? "k2" : "other")).join("+") || "none" : "-";
          const all = await listTpa(ctx);
          const integrations = `${all.rows.length} integration(s) listed (${all.status})`;
          for (const s of SIDES) {
            const x = tr[s]!;
            out.push({
              id: `${R}-rereg-${s}`,
              title: `round ${round}, issuer deleted and registered again with the same jwks_url: ${s}`,
              status: "info",
              detail: `delete ${del}, register ${re.status}; seconds below count from the register call; polled ${reregS}s; resolved_jwks ${kids}; ${integrations}; k2 transitions ${x.k2.transitions.join(" ")}; k1 transitions ${x.k1.transitions.join(" ")}; k2 answers when not accepted: ${x.k2.answers.join(" | ") || "none"}; k1 answers when not accepted: ${x.k1.answers.join(" | ") || "none"}; probes that reached no verifier: k1 ${x.k1.inconclusive}, k2 ${x.k2.inconclusive}`,
              measurements: { k2_ok_s: x.k2.firstOk, k1_refused_s: x.k1.firstRefused, phase_s: reregS, k1_inconclusive: x.k1.inconclusive, k2_inconclusive: x.k2.inconclusive },
            });
          }
        }
        if (tpaId) {
          await deleteTpa(ctx, tpaId);
          ids.splice(ids.indexOf(tpaId), 1);
        }
      }
    } catch (e) {
      out.push({ id: "TPA08", title: this.title, status: "fail", detail: `threw: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      prober?.close();
      const notes: string[] = [];
      for (const id of ids) notes.push(`tpa delete ${await deleteTpa(ctx, id)}`);
      notes.push(await teardownSides(ctx, NAME, keys.service).catch((e) => `teardown threw ${String(e)}`));
      const c = await cleanupPrefix(ctx, P).catch(() => ({ deleted: 0, left: ["threw"] }));
      notes.push(`functions deleted ${c.deleted}${c.left.length ? ` LEFT ${c.left.join(",")}` : ""}`);
      if (prober?.socketEvents.length) notes.push(`Realtime socket reopened ${prober.socketEvents.length}x: ${prober.socketEvents.join(" | ")}`);
      out.push({ id: "TPA08z", title: "cleanup: issuers, bucket, policies, table, JWKS functions", status: c.left.length ? "fail" : "pass", detail: notes.join("; ") });
    }
    return out;
  },
};

export default mod;
