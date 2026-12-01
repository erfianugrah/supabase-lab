import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { figuresOnLine, isMeasuredLine, liveModuleBases, moduleIdPattern, runFigures } from "./doc-numbers";

const EXPERIMENTS = resolve(import.meta.dir, "../../experiments");
const live = moduleIdPattern(liveModuleBases(EXPERIMENTS));

describe("liveModuleBases", () => {
  test("reads the module ids off experiments/*/tests file names, upper-cased", () => {
    const bases = new Set(liveModuleBases(EXPERIMENTS));
    for (const id of ["EF01", "DC01", "TPA01", "OB03", "RR01", "RP08", "CK01", "RT01", "AR01", "NL01", "IT01", "SP01", "LO01", "MS01", "TL01", "AU01", "Z01", "ITL1"]) {
      expect(bases.has(id)).toBe(true);
    }
    expect([...bases].every((b) => /^[A-Z]+\d+$/.test(b))).toBe(true);
  });
});

describe("isMeasuredLine", () => {
  test("multi-letter module ids on main mark a line as measured", () => {
    for (const line of [
      "| DC16 | 4XL | 12,019 req/s |",
      "- TPA08: JWKS fetch took 412 ms",
      "OB03d polled 37 times over 600 s",
      "| RR04 | same-region replica lag 180 ms |",
      "CK06 re-run: 3 of 3 checkpoints in 9.4 s",
      "RT05a held 2,500 channels",
      "- RP08 returned 1,204 rows",
      "Z01e woke in 1,850 ms",
      "ITL1 remapped 400 stored copies",
      "SD11 took 312 s",
      "CR01a4 and S21b2 sub-results",
      "L10E-a refused at 1,001",
    ]) {
      expect({ line, measured: isMeasuredLine(line, live) }).toEqual({ line, measured: true });
    }
  });

  test("a prefix in the registry covers ids not yet in the tree (prefix and digit width, not the exact id)", () => {
    const withUi = moduleIdPattern(["UI01", "DC01", "H01", "R01"]);
    for (const line of ["UI03 upgrade took 1,234 s", "H04 idle drop at 600 s", "R27 is 512 MB", "DC01b at 3,000 req/s"]) {
      expect({ line, measured: isMeasuredLine(line, withUi) }).toEqual({ line, measured: true });
    }
  });

  test("the word measured still counts", () => {
    expect(isMeasuredLine("We measured 1,234 ms end to end.", live)).toBe(true);
  });

  test("ordinary prose with numbers is not read as a module id", () => {
    for (const line of [
      "Run on 2026-10-26 from ap-southeast-1.",
      "The pooler listens on port 6543 and 5432.",
      "Fixed in commit 7600c61 (and a808c1a).",
      "Tracked as card #236 and #257.",
      "Store the dump in S3 over IPv4 and HTTP/2.",
      "Built for x86_64 and arm64, Node 22, Postgres 17.6.",
      "e2e test, sha256 digest, base64 body, UTF8 text",
    ]) {
      expect({ line, measured: isMeasuredLine(line, live) }).toEqual({ line, measured: false });
    }
  });
});

describe("figuresOnLine", () => {
  test("thousands separators dropped; dates, small counts and HTTP codes skipped", () => {
    expect(figuresOnLine("| DC16 | 12,019 req/s, 429 after 1,500 on 2026-10-26, 30 s |")).toEqual(["12019", "1500"]);
  });

  test("commit ids, run artifact names and version strings are not figures", () => {
    expect(figuresOnLine("lab commit 353bfb7 plus 38a0f9c, `oha` 1.16.0 for DC07, 4.5 s receiver")).toEqual(["4.5"]);
    expect(figuresOnLine("| `run-2026-10-26T00-24-19-000Z` | AR06d | `out/2026-10-23/run-2026-10-23T08-17-52-950Z.json` |")).toEqual([]);
  });
});

describe("figuresOnLine: all-digit commit ids (#261)", () => {
  test("digits after commit or sha are an id, whatever the letters", () => {
    expect(figuresOnLine("DC04 at lab commit 4141477 plus the uncommitted DC04")).toEqual([]);
    expect(figuresOnLine('"labCommit": "4141477", DC04')).toEqual([]);
    expect(figuresOnLine("commits 5897025 and 4771889 for DC04")).toEqual(["4771889"]);
    expect(figuresOnLine("image studio:2026.09.07-sha-7996410 on DC04")).toEqual([]);
  });

  test("a long bare integer elsewhere is still a figure", () => {
    expect(figuresOnLine("TD08 moved 154484736 bytes and counted 9639906 rows")).toEqual(["154484736", "9639906"]);
    expect(figuresOnLine("commit latency 1234567 ms on DC04")).toEqual(["1234567"]);
  });
});

describe("figuresOnLine: shortened artifact names (#261)", () => {
  test("a timestamp tail with its milliseconds is a name, not a figure", () => {
    expect(figuresOnLine("DC04 `01-28-01-903Z`, `...-626Z-facts.md` and `37-06-485Z`")).toEqual([]);
    expect(figuresOnLine("`bff-local-2026-10-08T09-59-19-565Z.json` for DC04")).toEqual([]);
  });

  test("a figure next to a name, or ending in Z by chance, is kept", () => {
    expect(figuresOnLine("DC04 took 4,903 ms in `run-2026-10-23T00-37-06-485Z`")).toEqual(["4903"]);
    expect(figuresOnLine("DC04 read 1500Z")).toEqual(["1500"]);
  });
});

describe("figuresOnLine: comma lists (#261)", () => {
  test("a run that is not a thousands grouping is a list of figures", () => {
    expect(figuresOnLine("DC04 | 4000,4000,4000 | 3.8,2.7,4.2 | 11,12.8,11.5 |")).toEqual(["4000", "3.8", "2.7", "4.2", "12.8", "11.5"]);
    expect(figuresOnLine("DC04 gaps 1000,4000, then 30,")).toEqual(["1000", "4000"]);
  });

  test("a run in a code span or alone in parentheses is a list even when it could be a grouping", () => {
    expect(figuresOnLine("DC14 at each of `PVLAB_DC14_POOLS` (140,200): bursts")).toEqual([]);
    expect(figuresOnLine("DC22 at each of `PVLAB_DC22_RATES` (110,220,440); probe")).toEqual([]);
    expect(figuresOnLine("DC14 set `1,2` and `4096,8192`")).toEqual(["4096", "8192"]);
  });

  test("a thousands grouping in prose stays one figure", () => {
    expect(figuresOnLine("DC04 sent 12,019 and 1,234,567.5 and 1,500, then stopped")).toEqual(["12019", "1234567.5", "1500"]);
  });
});

describe("runFigures", () => {
  test("separates a list from a grouping", () => {
    expect(runFigures("12,019")).toEqual(["12019"]);
    expect(runFigures("-1,000")).toEqual(["-1000"]);
    expect(runFigures("140,200")).toEqual(["140200"]);
    expect(runFigures("140,200", true)).toEqual(["140", "200"]);
    expect(runFigures("4000,4000")).toEqual(["4000", "4000"]);
    expect(runFigures("1,000,000", true)).toEqual(["1"]);
    expect(runFigures("4096")).toEqual(["4096"]);
  });
});

