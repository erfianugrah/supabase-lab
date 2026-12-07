/**
 * OB09 pure helpers: what to record about a logs-endpoint row without keeping
 * a personal value. A row's flattened `log_attributes` carries the client
 * address, a user agent and geolocation strings, so nothing leaves memory as a
 * value except an allowlist of keys that hold only the module's own markers or
 * platform vocabulary; every other value is recorded as its length.
 */

export interface LRow {
  source: string;
  id: string;
  timestamp: string;
  event_message: string;
  log_attributes: Record<string, unknown>;
}

/** Keys whose values are kept verbatim in evidence (markers, SQL, status vocabulary). */
export const KEEP_KEYS = new Set([
  "request.method",
  "request.path",
  "request.search",
  "response.status_code",
  "request.cf.colo",
  "parsed.detail",
  "parsed.query",
  "parsed.user_name",
  "parsed.application_name",
  "parsed.error_severity",
  "parsed.sql_state_code",
]);

/** Sources whose `event_message` is kept (a request line or an SQL error); others record a length. */
const KEEP_MESSAGE = new Set(["edge_logs", "postgres_logs"]);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export const redact = (s: string, ref: string): string => s.replaceAll(ref, "<ref>").replace(UUID, "<uuid>");

export function sanitizeRow(r: LRow, ref: string): Record<string, unknown> {
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.log_attributes ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const s = String(v ?? "");
    attrs[k] = KEEP_KEYS.has(k) ? redact(s, ref) : `<len ${s.length}>`;
  }
  return {
    source: r.source,
    timestamp: r.timestamp,
    event_message: KEEP_MESSAGE.has(r.source) ? redact(r.event_message ?? "", ref) : `<len ${(r.event_message ?? "").length}>`,
    attrs,
  };
}

/** Everything a row says, as one string: the search surface for "is the marker anywhere in this row". */
export const blob = (r: LRow): string => JSON.stringify([r.event_message, r.log_attributes]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `ip` appears in `text` as a whole address, not as a prefix or suffix of a longer one. */
export function ipHit(text: string, ip: string): boolean {
  if (!ip) return false;
  return new RegExp(`(?<![0-9A-Fa-f:.])${escapeRe(ip)}(?![0-9A-Fa-f:])`).test(text);
}

/** Geolocation and identity fields checked under `request.cf.` (key name, case-insensitive). */
export const CF_CHECKLIST = [
  "latitude",
  "longitude",
  "city",
  "postalCode",
  "region",
  "regionCode",
  "country",
  "continent",
  "timezone",
  "metroCode",
  "isEUCountry",
  "asn",
  "asOrganization",
  "colo",
  "clientTrustScore",
  "botManagement.ja4",
  "tlsVersion",
  "tlsCipher",
  "httpProtocol",
] as const;

export interface CfFacts {
  /** Names of every `request.cf.*` key, sorted, without the prefix. */
  cfKeys: string[];
  /** `name=1|0` for each checklist field. */
  checklist: string;
  /** Every `request.headers.*` key, sorted, without the prefix. */
  requestHeaderKeys: string[];
  /** Every `response.headers.*` key, sorted. */
  responseHeaderKeys: string[];
  /** `request.sb.jwt.*` key names. */
  jwtKeys: string[];
  /** Every key of the row. */
  allKeys: string[];
}

export function cfFacts(attrs: Record<string, unknown>): CfFacts {
  const keys = Object.keys(attrs).sort();
  const strip = (p: string) => keys.filter((k) => k.startsWith(p)).map((k) => k.slice(p.length));
  const cfKeys = strip("request.cf.");
  const lower = new Set(cfKeys.map((k) => k.toLowerCase()));
  return {
    cfKeys,
    checklist: CF_CHECKLIST.map((f) => `${f}=${lower.has(f.toLowerCase()) ? 1 : 0}`).join(","),
    requestHeaderKeys: strip("request.headers."),
    responseHeaderKeys: strip("response.headers."),
    jwtKeys: strip("request.sb.jwt."),
    allKeys: keys,
  };
}

/** Union of cf keys over several rows (a key present in only some rows still shows). */
export function cfUnion(rows: Array<Record<string, unknown>>): string[] {
  const s = new Set<string>();
  for (const a of rows) for (const k of Object.keys(a)) if (k.startsWith("request.cf.")) s.add(k.slice("request.cf.".length));
  return [...s].sort();
}

export interface SearchFacts {
  sentLen: number;
  loggedLen: number;
  /** Logged `request.search` is byte-equal to the sent query string. */
  equal: boolean;
  /** Equal after percent-decoding both. */
  equalDecoded: boolean;
  tailKept: boolean;
  markerInSearch: boolean;
  markerInUrl: boolean;
  markerInMessage: boolean;
  messageLen: number;
  urlLen: number;
}

export function searchFacts(sent: string, marker: string, attrs: Record<string, unknown>, message: string): SearchFacts {
  const logged = String(attrs["request.search"] ?? "");
  const url = String(attrs["request.url"] ?? "");
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return {
    sentLen: sent.length,
    loggedLen: logged.length,
    equal: logged === sent,
    equalDecoded: dec(logged) === dec(sent),
    tailKept: logged.endsWith(sent.slice(-24)),
    markerInSearch: logged.includes(marker) || dec(logged).includes(marker),
    markerInUrl: url.includes(marker) || dec(url).includes(marker),
    markerInMessage: message.includes(marker) || dec(message).includes(marker),
    messageLen: message.length,
    urlLen: url.length,
  };
}

/** Compact `k=v` string for a flat record, for one measurement cell. */
export const kv = (o: Record<string, string | number | boolean | undefined>): string =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${typeof v === "boolean" ? (v ? 1 : 0) : (v ?? "")}`)
    .join(" ");
