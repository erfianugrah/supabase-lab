import { describe, expect, test } from "bun:test";
import { IMAGES, LABEL, NAMES, PGB_DEFAULTS, REST_DEFAULTS, defaultOpts, initSql, pgArgs, pgbArgs, pgbouncerIni, ports, restArgs, userlist } from "./stack";

describe("pgbouncerIni", () => {
  const ini = pgbouncerIni({ ...PGB_DEFAULTS, poolSize: 3, queryWaitTimeout: 7, queryTimeout: 5, serverLoginRetry: 1 });
  test("transaction mode and the knobs the arms vary", () => {
    expect(ini).toContain("pool_mode = transaction");
    expect(ini).toContain("default_pool_size = 3");
    expect(ini).toContain("query_wait_timeout = 7");
    expect(ini).toContain("query_timeout = 5");
    expect(ini).toContain("server_login_retry = 1");
    expect(ini).toContain("reserve_pool_size = 0");
  });
  test("points the one database at the postgres container", () => {
    expect(ini).toContain(`lqdb = host=${NAMES.pg} port=5432 dbname=postgres`);
  });
  test("the defaults are the experiment's documented ones", () => {
    expect(PGB_DEFAULTS).toEqual({ poolSize: 10, queryWaitTimeout: 30, queryTimeout: 0, serverLoginRetry: 15, maxClientConn: 500 });
    expect(REST_DEFAULTS).toEqual({ pool: 20, acquisitionTimeout: 10 });
  });
});

describe("userlist and initSql", () => {
  test("one quoted line per login role", () => {
    expect(userlist("pw")).toBe('"authenticator" "pw"\n"app_reader" "pw"\n"pgbadmin" "pw"\n');
  });
  test("no statement_timeout unless asked", () => {
    expect(initSql("pw")).not.toContain("statement_timeout");
    const s = initSql("pw", 3000);
    expect(s).toContain("alter role anon set statement_timeout = '3000ms'");
    expect(s).toContain("alter role app_reader set statement_timeout = '3000ms'");
  });
  test("creates the table the load reads", () => {
    expect(initSql("pw")).toContain("create table public.lq_items");
  });
});

describe("docker argv", () => {
  test("every container is named lab369-*, labelled, capped at 1g, on lab369-net", () => {
    const sets = [pgArgs(defaultOpts()), pgbArgs("/x"), restArgs(REST_DEFAULTS)];
    for (const a of sets) {
      expect(a[a.indexOf("--name") + 1]).toMatch(/^lab369-/);
      expect(a[a.indexOf("--memory") + 1]).toBe("1g");
      expect(a[a.indexOf("--network") + 1]).toBe(NAMES.net);
      expect(a[a.indexOf("--label") + 1]).toBe(LABEL);
    }
  });
  test("only loopback ports, from the base port", () => {
    const p = ports(55482);
    expect(p).toEqual({ pg: 55482, pgb: 55483, rest: 55484, restAdmin: 55485 });
    for (const a of [pgArgs(defaultOpts()), pgbArgs("/x"), restArgs(REST_DEFAULTS)]) {
      a.forEach((x, i) => {
        if (x === "-p") expect(a[i + 1]).toMatch(/^127\.0\.0\.1:5548[2-5]:/);
      });
    }
  });
  test("the password is never an argv value", () => {
    const joined = [...pgArgs(defaultOpts()), ...pgbArgs("/x"), ...restArgs(REST_DEFAULTS)].join(" ");
    expect(joined).not.toMatch(/PASSWORD=|PGRST_DB_URI=/);
    expect(joined).toContain("-e POSTGRES_PASSWORD ");
    expect(joined).toContain("-e PGRST_DB_URI ");
  });
  test("images are pinned by digest", () => {
    for (const ref of Object.values(IMAGES)) expect(ref).toMatch(/@sha256:[0-9a-f]{64}$/);
  });
  test("max_connections follows the option", () => {
    expect(pgArgs({ ...defaultOpts(), maxConnections: 40 }).join(" ")).toContain("max_connections=40");
    expect(pgArgs(defaultOpts()).join(" ")).toContain("max_connections=100");
  });
  test("PgBouncer runs the binary directly on the mounted ini", () => {
    const a = pgbArgs("/x");
    expect(a[a.indexOf("--entrypoint") + 1]).toBe("/usr/bin/pgbouncer");
    expect(a[a.length - 1]).toBe("/etc/pgbouncer/pgbouncer.ini");
  });
  test("PostgREST goes through a transaction pool: no prepared statements, no LISTEN", () => {
    const j = restArgs(REST_DEFAULTS).join(" ");
    expect(j).toContain("PGRST_DB_PREPARED_STATEMENTS=false");
    expect(j).toContain("PGRST_DB_CHANNEL_ENABLED=false");
  });
});
