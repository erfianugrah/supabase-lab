/**
 * CD05 - same image, two CPU architectures. Question: does the recorded or
 * computed collation version, or the sort order, depend on linux/amd64 versus
 * linux/arm64 for the same image tag (here postgres:17-bookworm, pinned by
 * the manifest-list digest; the two platform manifests are pinned below)?
 *
 * The host is an arm64 Docker Desktop VM, so linux/amd64 runs under
 * emulation: it is slow, every fixture here is small, and no timing is
 * reported. Three results:
 *
 *   CD05-native-arm64   a fresh cluster on the arm64 image: versions of the
 *                       libc and ICU collations, fingerprint of the corpus and
 *                       of the code points, server `version()`.
 *   CD05-emulated-amd64 the same on a fresh cluster of the amd64 image.
 *   CD05-cross-start    the data directory the arm64 image created (with the
 *                       fixture) is started by the amd64 image: does it start,
 *                       what warnings and versions does a connection see, do
 *                       the index checks and lookups agree with the sequential
 *                       path. This is the shape of a physical replica or a
 *                       restored base backup on another architecture, minus
 *                       the replication stream (CD06 does that on one
 *                       architecture).
 *
 * Pass band: the two fresh clusters report identical versions and identical
 * fingerprints, and the cross-started cluster raises no mismatch warning and
 * shows no wrong lookups. A deviation is recorded as `fail`. The expectation
 * is for glibc and ICU releases that carry the same locale data on both
 * architectures; it says nothing about other images (the supabase image's
 * amd64 build was not pulled, see RUNLOG).
 *
 * Not measured here: any image other than postgres:17-bookworm; the supabase
 * images on amd64; native amd64 hardware (timings and floating point
 * behaviour could differ from emulation); char signedness effects on other
 * index types.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { IMG, skipReason, type Arm, type Image } from "../lib/rig";
import { DB, PROVIDERS, flippedGroups, measure, versions, withDrift } from "../lib/drift";

const ID = "CD05";

// Per-platform manifests of the manifest list in IMG.bookworm17 (sha256:1eff563f...),
// read with `docker manifest inspect` on 2026-12-03. Running the list digest with
// --platform linux/amd64 on an arm64 host fails ("cannot overwrite digest"), the
// per-platform manifest digests do not.
const ARM64: Image = { ...IMG.bookworm17, id: "deb12-17-arm64", platform: "linux/arm64", label: "postgres:17-bookworm linux/arm64", ref: "postgres@sha256:f3f92abad8b8105cb7e2bb5d76433640025be3221ce9758ba0ebcf0e115a73a9" };
const AMD64: Image = { ...IMG.bookworm17, id: "deb12-17-amd64", platform: "linux/amd64", label: "postgres:17-bookworm linux/amd64", ref: "postgres@sha256:c7a16500f728a9c09731e772f228ee7a29615585e8019772f05b620522f62d03" };

const ROWS = 300;

async function fresh(img: Image): Promise<{ id: string; title: string; status: "pass" | "fail" | "info"; detail: string; measurements: Record<string, string | number> }> {
  const arm: Arm = { id: `fresh-${img.id}`, title: img.label, a: img, b: img };
  const m: Record<string, string | number> = { image: img.label };
  await withDrift(
    arm,
    async (d) => {
      for (const p of PROVIDERS) {
        const a = d.a[p];
        m[`${p}_server_version`] = a.versions.server;
        m[`${p}_recorded_version`] = a.versions.recorded;
        m[`${p}_computed_version`] = a.versions.actual;
        m[`${p}_explicit_collation_version`] = `${a.versions.explCollation} ${a.versions.explRecorded}`;
        m[`${p}_corpus_md5_12`] = a.corpus.md5.slice(0, 12);
        m[`${p}_codepoints_md5_12`] = a.codepoints.md5.slice(0, 12);
        m[`${p}_groups_recorded`] = a.orientation;
        m[`${p}_mapped_libc`] = a.mapped.libc;
      }
      await d.rig.withClient("postgres", async (k) => {
        m.version_text = String((await k.c.query("select version() v")).rows[0]?.v).replace(/^PostgreSQL (\S+) on (\S+),.*$/, "$1 on $2");
      });
    },
    { rows: ROWS },
  );
  return { id: `${ID}-${img.platform === "linux/amd64" ? "emulated-amd64" : "native-arm64"}`, title: `Fresh cluster, ${img.label}`, status: "info", detail: "versions and fingerprints of a fresh cluster", measurements: m };
}

async function cross(): Promise<TestResult> {
  const arm: Arm = { id: "cross-arch", title: "arm64 data directory, amd64 server", a: ARM64, b: AMD64 };
  const m: Record<string, string | number> = { a_image: ARM64.label, b_image: AMD64.label };
  const dev: string[] = [];
  try {
    await withDrift(
      arm,
      async (d) => {
        for (const p of PROVIDERS) {
          const k = await d.rig.client(DB[p]);
          m[`${p}_connect_warnings`] = k.notices.length ? k.notices.join(" || ") : "(none)";
          const v = await versions(k.c, p);
          m[`${p}_recorded_on_arm64`] = v.recorded;
          m[`${p}_computed_on_amd64`] = v.actual;
          m[`${p}_groups_that_changed_side`] = (await flippedGroups(k.c, p)).join(" ") || "(none)";
          const r = await measure(k.c, p, "b");
          m[`${p}_order_violations_via_index`] = r.b_order_violations_via_index ?? "";
          m[`${p}_point_lookups_missed_via_index`] = r.b_point_lookups_missed_via_index ?? "";
          m[`${p}_bt_index_check_t_bt`] = r.b_bt_index_check_t_bt ?? "";
          m[`${p}_bt_index_parent_check_t_bt`] = r.b_bt_index_parent_check_t_bt ?? "";
          if (k.notices.length) dev.push(`${p}: warning on the amd64 server`);
          if (Number(r.b_point_lookups_missed_via_index) !== 0 || r.b_bt_index_check_t_bt !== "ok") dev.push(`${p}: wrong index results on the amd64 server`);
          await k.c.end();
        }
        await d.rig.withClient("postgres", async (k) => {
          m.amd64_version_text = String((await k.c.query("select version() v")).rows[0]?.v).replace(/^PostgreSQL (\S+) on (\S+),.*$/, "$1 on $2");
        });
      },
      { rows: ROWS },
    );
  } catch (e) {
    return { id: `${ID}-cross-start`, title: "arm64 data directory started by an amd64 server", status: "fail", detail: `threw: ${(e as Error).message}`, measurements: m };
  }
  return {
    id: `${ID}-cross-start`,
    title: "arm64 data directory started by an amd64 server",
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "started, no mismatch warning, index results agree with the sequential path",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "linux/amd64 versus linux/arm64: collation versions, sort order, foreign-architecture data directory",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const img of [ARM64, AMD64]) {
      try {
        out.push(await fresh(img));
      } catch (e) {
        out.push({ id: `${ID}-${img.platform === "linux/amd64" ? "emulated-amd64" : "native-arm64"}`, title: `Fresh cluster, ${img.label}`, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    const [a, b] = out;
    if (a?.measurements && b?.measurements) {
      const diff = Object.keys(a.measurements).filter((k) => !["image", "version_text"].includes(k) && !k.endsWith("_mapped_libc") && a.measurements?.[k] !== b.measurements?.[k]);
      out.push({
        id: `${ID}-compare`,
        title: "arm64 and amd64 fresh clusters compared",
        status: diff.length ? "fail" : "pass",
        detail: diff.length ? `differing cells: ${diff.join(", ")}` : "every version and fingerprint cell is identical",
        measurements: { compared_cells: Object.keys(a.measurements).filter((k) => !k.endsWith("_mapped_libc")).length - 2, differing_cells: diff.length },
      });
    }
    out.push(await cross());
    return out;
  },
};

export default mod;
