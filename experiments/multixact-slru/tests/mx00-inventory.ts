/**
 * MX00 - what each image is, and that the generator does what it says.
 *
 * Per image (stock 17, Supabase 17, stock 15, Supabase 15), one container at a
 * time on loopback:
 *   - server_version, architecture;
 *   - the SLRU buffer settings (name, default, context, min, max) or "absent";
 *   - the pg_stat_slru row names (PG17 renamed them to lower case with
 *     underscores; PG15 uses CamelCase);
 *   - the MultiXact wait-event names, where pg_wait_events exists (PG17) -
 *     the wait events actually seen under load are in MX01;
 *   - settings that differ from the built-in default (count, and the handful
 *     that matter to this workload);
 *   - the mechanism check: which lock modes sit in a multixact, and how many
 *     multixact ids a foreign-key insert, a savepoint, SELECT FOR SHARE and a
 *     non-key UPDATE create, read from pg_get_multixact_members() and the
 *     live counter (mxid_age('1'::xid)).
 *
 * Not settled here: anything about a hosted project (MX05 is the scaffold).
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { $ } from "bun";
import { CLIENT_IMAGE, ensureImage, IMAGES, one, PORT_FIRST, Server, skipReason, tryq, type Img } from "../lib/rig";

const ID = "MX00";

const SLRU_GUCS = [
  "multixact_member_buffers",
  "multixact_offset_buffers",
  "subtransaction_buffers",
  "transaction_buffers",
  "commit_timestamp_buffers",
];

const IMPORTANT = [
  "shared_buffers",
  "max_connections",
  "synchronous_commit",
  "fsync",
  "wal_level",
  "autovacuum",
  "max_wal_size",
  "checkpoint_timeout",
  "track_io_timing",
  "shared_preload_libraries",
  "jit",
  "max_worker_processes",
];

const live = async (c: Client) => Number(await one(c, "select mxid_age('1'::xid)"));

async function modesOf(adm: Client, table: string): Promise<{ multi: string; members: string; infomask: string }> {
  const x = await one<string>(adm, `select xmax::text from ${table} where id = 1`);
  const flags = await tryq(
    adm,
    `select array_to_string((heap_tuple_infomask_flags(t_infomask, t_infomask2)).raw_flags, ',') f from heap_page_items(get_raw_page('${table}', 0)) where t_xmax::text = $1 order by lp limit 1`,
    [x],
  );
  const f = String(flags.rows[0]?.f ?? "n/a");
  const m = await tryq(adm, "select string_agg(mode, ',' order by mode) m, count(*) n from pg_get_multixact_members($1::xid)", [x]);
  return {
    multi: f.includes("HEAP_XMAX_IS_MULTI") ? "yes" : "no",
    members: m.ok ? `${m.rows[0]?.m ?? ""} (${m.rows[0]?.n})` : `ERR ${m.code}`,
    infomask: f,
  };
}

async function openTx(srv: Server): Promise<Client> {
  const c = await srv.client("postgres");
  await c.query("begin");
  return c;
}

async function mechanism(srv: Server): Promise<Record<string, string | number>> {
  const m: Record<string, string | number> = {};
  const adm = await srv.client(srv.adminUser);
  const u = await srv.client("postgres");
  try {
    await adm.query("create extension if not exists pageinspect");
    const fresh = async () => {
      await u.query("drop table if exists child, parent cascade");
      await u.query("create table parent (id int primary key, hits bigint not null default 0)");
      await u.query("insert into parent values (1, 0)");
      await u.query("create table child (id bigint generated always as identity primary key, parent_id int references parent(id))");
    };

    // A: two sessions insert child rows for the same parent
    await fresh();
    const a1 = await openTx(srv);
    const a2 = await openTx(srv);
    const x0 = await live(adm);
    await a1.query("insert into child(parent_id) values (1)");
    const afterOne = await live(adm);
    await a2.query("insert into child(parent_id) values (1)");
    const afterTwo = await live(adm);
    const ma = await modesOf(adm, "parent");
    m.fk_one_session_new_multixacts = afterOne - x0;
    m.fk_second_session_new_multixacts = afterTwo - afterOne;
    m.fk_two_sessions_xmax_is_multi = ma.multi;
    m.fk_two_sessions_members = ma.members;
    // a savepoint in the first session, a second insert: does it make another one?
    await a1.query("savepoint s1");
    await a1.query("insert into child(parent_id) values (1)");
    await a1.query("release savepoint s1");
    const afterSp = await live(adm);
    await a1.query("savepoint s2");
    await a1.query("insert into child(parent_id) values (1)");
    await a1.query("release savepoint s2");
    const afterSp2 = await live(adm);
    m.fk_savepoint_insert_new_multixacts = afterSp - afterTwo;
    m.fk_second_savepoint_insert_new_multixacts = afterSp2 - afterSp;
    await a1.query("rollback");
    await a2.query("rollback");
    await a1.end();
    await a2.end();

    // B: FOR KEY SHARE holder then SELECT FOR SHARE
    await fresh();
    const b1 = await openTx(srv);
    const b2 = await openTx(srv);
    await b1.query("insert into child(parent_id) values (1)");
    await b2.query("select 1 from parent where id = 1 for share");
    const mb = await modesOf(adm, "parent");
    m.fk_plus_for_share_xmax_is_multi = mb.multi;
    m.fk_plus_for_share_members = mb.members;
    await b1.query("rollback");
    await b2.query("rollback");
    await b1.end();
    await b2.end();

    // C: FOR KEY SHARE holder then a non-key UPDATE of the parent row (the login-shaped write)
    await fresh();
    const c1 = await openTx(srv);
    const c2 = await openTx(srv);
    await c1.query("insert into child(parent_id) values (1)");
    const t0 = Date.now();
    await c2.query("update parent set hits = hits + 1 where id = 1");
    m.update_over_key_share_wait_ms = Date.now() - t0;
    const mc = await modesOf(adm, "parent");
    m.fk_plus_update_xmax_is_multi = mc.multi;
    m.fk_plus_update_members = mc.members;
    await c1.query("rollback");
    await c2.query("rollback");
    await c1.end();
    await c2.end();
    await u.query("drop table if exists child, parent cascade");
  } finally {
    await Promise.allSettled([adm.end(), u.end()]);
  }
  return m;
}

async function inventory(img: Img): Promise<Record<string, string | number>> {
  const srv = new Server(img, `lab365-inv-${img.key}`, PORT_FIRST);
  const m: Record<string, string | number> = { image: img.label, image_ref: img.ref };
  try {
    await srv.start();
    await srv.withClient(srv.adminUser, async (c) => {
      m.server_version = await one(c, "select current_setting('server_version')");
      m.version_string = await one(c, "select split_part(version(), ',', 1) || ',' || split_part(version(), ',', 2)");
      for (const g of SLRU_GUCS) {
        const r = await tryq(c, "select setting, unit, context, boot_val, min_val, max_val from pg_settings where name = $1", [g]);
        const row = r.rows[0];
        m[`guc_${g}`] = row
          ? `${row.setting} ${row.unit ?? ""} default ${row.boot_val}, ${row.context}, min ${row.min_val}, max ${row.max_val}`.replace(/\s+/g, " ")
          : "absent";
      }
      m.slru_row_names = await one(c, "select string_agg(name, ', ' order by name) from pg_stat_slru");
      const we = await tryq(c, "select string_agg(name, ', ' order by name) n from pg_wait_events where name ilike 'multixact%'");
      m.wait_event_names_multixact = we.ok ? String(we.rows[0]?.n ?? "none") : "pg_wait_events absent";
      const nd = await one(c, "select count(*) from pg_settings where source not in ('default', 'override')");
      m.settings_not_default_count = Number(nd);
      for (const n of IMPORTANT) {
        const r = await tryq(c, "select setting || coalesce(' ' || unit, '') || ' [' || source || ']' v from pg_settings where name = $1", [n]);
        m[`setting_${n}`] = String(r.rows[0]?.v ?? "absent");
      }
      m.live_counter_fresh = await live(c);
    });
    Object.assign(m, await mechanism(srv));
  } finally {
    await srv.remove();
  }
  return m;
}

const mod: TestModule = {
  id: ID,
  title: "Image inventory, SLRU names and settings, and the generator's lock modes",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const client = await $`docker run --rm --entrypoint pgbench ${CLIENT_IMAGE.ref} --version`.quiet().nothrow();
    const clientVer = client.stdout.toString().trim();
    for (const img of Object.values(IMAGES)) {
      const id = `${ID}-${img.key}`;
      if (!(await ensureImage(img.ref))) {
        out.push({ id, title: `${this.title} (${img.label})`, status: "skip", detail: `image not available: ${img.ref}` });
        continue;
      }
      try {
        const m = await inventory(img);
        m.pgbench_client = clientVer;
        out.push({
          id,
          title: `${this.title} (${img.label})`,
          status: "info",
          detail: `${m.server_version}; slru rows: ${m.slru_row_names}`,
          measurements: m,
        });
      } catch (e) {
        out.push({ id, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
