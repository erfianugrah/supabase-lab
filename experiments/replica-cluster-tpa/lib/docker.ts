/**
 * Docker calls for the local rung: the Postgres trio's state, and the life
 * cycle of one PostgREST node (write its config, run it, reload it, restart it,
 * read its log). Everything talks to Docker through the CLI, as the other local
 * rigs do; no secret is involved (the database holds ten seed rows and listens
 * on a private network).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { JWKS_FILE, NODES, nodeContainer, nodeDir, nodeUrl, pgContainer, postgrestConf, runArgs, type NodeId, type Rig, type Version } from "./rig";
import { sleep } from "./probe";

export interface Sh {
  code: number;
  out: string;
  err: string;
}

export async function sh(cmd: string[], timeoutMs = 60_000): Promise<Sh> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  return { code, out, err };
}

/** psql inside a Postgres container; rows as arrays of text. */
export async function psql(n: NodeId, query: string): Promise<string[][]> {
  const r = await sh(["docker", "exec", pgContainer(n), "psql", "-U", "postgres", "-d", "postgres", "-At", "-F", "\t", "-c", query], 30_000);
  if (r.code !== 0) throw new Error(`psql on ${n}: ${r.err.trim().slice(0, 200)}`);
  return r.out
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"));
}

/** "" when the primary and both standbys are up and streaming, otherwise what is wrong. */
export async function clusterProblem(): Promise<string> {
  const rec: Record<string, string> = {};
  for (const n of NODES) {
    try {
      rec[n] = (await psql(n, "select pg_is_in_recovery()::text"))[0]?.[0] ?? "";
    } catch (e) {
      return `${pgContainer(n)} does not answer (${(e as Error).message.slice(0, 120)}); run \`make pg-up\``;
    }
  }
  if (rec.a !== "false" || rec.b !== "true" || rec.c !== "true") return `roles are not primary + two standbys (pg_is_in_recovery: a ${rec.a}, b ${rec.b}, c ${rec.c})`;
  const streaming = Number((await psql("a", "select count(*) from pg_stat_replication where state = 'streaming'"))[0]?.[0] ?? 0);
  return streaming === 2 ? "" : `${streaming} standbys streaming, expected 2`;
}

/**
 * True once the node answers with anything but 503. PostgREST 11.2.0 and 12.2.3
 * listen before their schema cache is loaded and answer 503 PGRST002 until it is,
 * so "answers at all" let RC02 fire its tokens into that window and grade a
 * PGRST002 as a JWT result (2026-12-01 runs; a hand-started 11.2.0 served 200
 * within 2 s). 16.6 was ready by its first answer.
 */
export async function waitAnswering(url: string, budgetMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < budgetMs) {
    const ok = await fetch(`${url}/`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status !== 503, () => false);
    if (ok) return true;
    await sleep(250);
  }
  return false;
}

export async function nodeLogs(v: Version, n: NodeId, tail = 12): Promise<string> {
  const r = await sh(["docker", "logs", "--tail", String(tail), nodeContainer(v, n)], 15_000);
  return `${r.out}${r.err}`.trim();
}

export async function removeNode(v: Version, n: NodeId): Promise<void> {
  await sh(["docker", "rm", "-f", nodeContainer(v, n)], 30_000);
}

/** Replace the node's key set on disk; a running node sees it only after a reload or restart. */
export async function setJwks(rig: Rig, v: Version, n: NodeId, jwks: string): Promise<void> {
  await writeFile(`${nodeDir(rig, v, n)}/${JWKS_FILE}`, jwks);
}

/** (Re)create one node with `jwks` and wait until it answers HTTP. `detail` is the container's log tail when it does not. */
export async function startNode(rig: Rig, v: Version, n: NodeId, jwks: string): Promise<{ ok: boolean; detail: string }> {
  await removeNode(v, n);
  await mkdir(nodeDir(rig, v, n), { recursive: true });
  await writeFile(`${nodeDir(rig, v, n)}/postgrest.conf`, postgrestConf(n));
  await setJwks(rig, v, n, jwks);
  // Docker Desktop can hold a just-removed container's published port for a moment.
  let r = await sh(runArgs(rig, v, n), 120_000);
  for (let i = 0; i < 5 && r.code !== 0 && /port is already allocated|address already in use/i.test(r.err); i++) {
    await sleep(1000);
    await removeNode(v, n);
    r = await sh(runArgs(rig, v, n), 120_000);
  }
  if (r.code !== 0) return { ok: false, detail: `docker run exited ${r.code}: ${r.err.trim().slice(0, 240)}` };
  const ok = await waitAnswering(nodeUrl(rig, v, n), 30_000);
  return { ok, detail: ok ? "" : `not answering after 30 s; log: ${(await nodeLogs(v, n, 6)).replace(/\s+/g, " ").slice(0, 300)}` };
}

/** SIGUSR2: PostgREST reloads its configuration file. */
export async function signalReload(v: Version, n: NodeId): Promise<boolean> {
  return (await sh(["docker", "kill", "--signal", "USR2", nodeContainer(v, n)], 15_000)).code === 0;
}

/** Stop and start the same container (its process restarts, its mounted config is read again). */
export async function restartNode(rig: Rig, v: Version, n: NodeId): Promise<boolean> {
  if ((await sh(["docker", "restart", "-t", "2", nodeContainer(v, n)], 30_000)).code !== 0) return false;
  return waitAnswering(nodeUrl(rig, v, n), 30_000);
}
