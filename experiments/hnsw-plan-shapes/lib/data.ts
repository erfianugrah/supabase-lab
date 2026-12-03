/**
 * The synthetic dataset: DIM-dimensional unit vectors drawn around CLUSTERS
 * random centres, with a deterministic PRNG so every run and every image loads
 * the same rows.
 *
 * Why clustered and not uniform Gaussian: in 384 dimensions the distances
 * between independent Gaussian vectors concentrate, so every neighbour is about
 * as far as every other and an approximate index has nothing to find. Real
 * embeddings have neighbourhoods; a mixture of tight clusters has them too.
 * The vectors are synthetic, so recall figures describe THIS data (cluster
 * members differ from each other by independent noise); plan shapes, index
 * use, build time and size do not depend on the values.
 *
 * Two tenant columns on the same rows:
 *   tenant    assigned independently of the embedding (a shuffle): a tenant's
 *             rows are scattered over every cluster. The worst case for a
 *             filter applied after an approximate index scan.
 *   tenant_c  derived from the cluster: a tenant's rows are whole clusters, as
 *             when each tenant embeds its own topics.
 * Sizes, tenant: t0 30,000 rows (30%), t1..t9 4,000 each (4%), t10..t49 850
 * each (0.85%). tenant_c: t0 clusters 0-29 (30%), t1..t9 four clusters each
 * (4%), t10..t43 one cluster each (1%).
 */
import type { Client } from "pg";

export const DIM = 384;
export const N_ROWS = 100_000;
export const N_CLUSTERS = 100;
/** Per-component noise: cos(row, centre) is about 0.79, row-to-row inside a cluster about 0.62. */
export const SIGMA = 0.04;

/** mulberry32: small, fast, seedable; the same sequence on every JS engine. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal by Box-Muller (one value per call; the pair's second value is discarded). */
export function gauss(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function normalize(v: Float64Array): Float64Array {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

export function makeCenters(rng: () => number, k = N_CLUSTERS, dim = DIM): Float64Array[] {
  const out: Float64Array[] = [];
  for (let i = 0; i < k; i++) {
    const v = new Float64Array(dim);
    for (let j = 0; j < dim; j++) v[j] = gauss(rng);
    out.push(normalize(v));
  }
  return out;
}

/** A unit vector around `centre`: centre + SIGMA * noise, renormalised. */
export function sampleAround(rng: () => number, centre: Float64Array, sigma = SIGMA): Float64Array {
  const v = new Float64Array(centre.length);
  for (let j = 0; j < v.length; j++) v[j] = centre[j]! + sigma * gauss(rng);
  return normalize(v);
}

/** pgvector text form, four decimals: `[0.1234,-0.0567,...]`. */
export function vecLiteral(v: ArrayLike<number>): string {
  const parts: string[] = new Array(v.length);
  for (let i = 0; i < v.length; i++) parts[i] = (Math.round(v[i]! * 1e4) / 1e4).toString();
  return `[${parts.join(",")}]`;
}

/** Tenant sizes for the independent `tenant` column; sums to N_ROWS. */
export function tenantSizes(): number[] {
  return [30_000, ...Array(9).fill(4_000), ...Array(40).fill(850)];
}

/** Deterministic shuffle: row index -> tenant id, with exactly `tenantSizes()` rows each. */
export function tenantAssignment(rng: () => number, n = N_ROWS): number[] {
  const list: number[] = [];
  tenantSizes().forEach((size, t) => {
    for (let i = 0; i < size; i++) list.push(t);
  });
  if (list.length !== n) throw new Error(`tenant layout has ${list.length} rows, expected ${n}`);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

/** Clusters whose rows form tenant_c `t`: t0 is 0-29, t1..t9 four each, t10.. one each. */
export function clustersOfTenantC(t: number): number[] {
  if (t === 0) return Array.from({ length: 30 }, (_, i) => i);
  if (t >= 1 && t <= 9) return Array.from({ length: 4 }, (_, i) => 30 + (t - 1) * 4 + i);
  if (t >= 10 && t <= 43) return [66 + (t - 10)];
  return [];
}

export function tenantCOfCluster(cluster: number): number {
  if (cluster < 30) return 0;
  if (cluster < 66) return 1 + Math.floor((cluster - 30) / 4);
  return 10 + (cluster - 66);
}

export interface Rows {
  id: number;
  tenant: number;
  tenantC: number;
  cluster: number;
  lit: string;
}

/** Row i (1-based id) lives in cluster (i-1) % N_CLUSTERS; the embedding is drawn on demand. */
export function* generateRows(seed = 368): Generator<Rows> {
  const rng = mulberry32(seed);
  const centers = makeCenters(rng);
  const tenants = tenantAssignment(mulberry32(seed + 1));
  for (let i = 0; i < N_ROWS; i++) {
    const cluster = i % N_CLUSTERS;
    yield {
      id: i + 1,
      tenant: tenants[i]!,
      tenantC: tenantCOfCluster(cluster),
      cluster,
      lit: vecLiteral(sampleAround(rng, centers[cluster]!)),
    };
  }
}

export interface Query {
  /** 0-based index within its set. */
  n: number;
  lit: string;
}

/**
 * Held-out query vectors from the same mixture (a separate seed, so none is a
 * row of the table). `clusters` restricts which clusters the queries come from
 * (a tenant's own topics for the correlated column); default is all clusters.
 */
export function makeQueries(count: number, clusters?: number[], seed = 368): Query[] {
  const centers = makeCenters(mulberry32(seed));
  const rng = mulberry32(seed + 1000 + (clusters?.[0] ?? 0));
  const out: Query[] = [];
  for (let n = 0; n < count; n++) {
    const cl = clusters ? clusters[n % clusters.length]! : (n * 7) % N_CLUSTERS;
    out.push({ n, lit: vecLiteral(sampleAround(rng, centers[cl]!)) });
  }
  return out;
}

/** Create the table and load every row. The index is the caller's business. Returns load time in ms. */
export async function loadTable(c: Client, table = "items", maxRows = N_ROWS): Promise<number> {
  const t0 = performance.now();
  await c.query(`drop table if exists ${table}`);
  await c.query(
    `create table ${table} (id int primary key, tenant int not null, tenant_c int not null, embedding vector(${DIM}) not null)`,
  );
  const BATCH = 2000;
  let ids: number[] = [];
  let tenants: number[] = [];
  let tenantCs: number[] = [];
  let lits: string[] = [];
  const flush = async () => {
    if (!ids.length) return;
    await c.query(
      `insert into ${table} (id, tenant, tenant_c, embedding)
       select i, t, tc, e::vector from unnest($1::int[], $2::int[], $3::int[], $4::text[]) as u(i, t, tc, e)`,
      [ids, tenants, tenantCs, lits],
    );
    ids = [];
    tenants = [];
    tenantCs = [];
    lits = [];
  };
  for (const r of generateRows()) {
    if (r.id > maxRows) break;
    ids.push(r.id);
    tenants.push(r.tenant);
    tenantCs.push(r.tenantC);
    lits.push(r.lit);
    if (ids.length >= BATCH) await flush();
  }
  await flush();
  await c.query(`create index ${table}_tenant_idx on ${table} (tenant)`);
  await c.query(`create index ${table}_tenant_c_idx on ${table} (tenant_c)`);
  await c.query(`analyze ${table}`);
  return Math.round(performance.now() - t0);
}
