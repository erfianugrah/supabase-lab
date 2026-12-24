/**
 * Auth calls shared by SD16 and SD17, through the gateway with the stack's
 * opaque keys (Envoy translates them). Results carry status and error code,
 * never a token or a hash.
 */
import { http, jsonOr, scrub, type Rig } from "./rig";

const JSON_H = { "content-type": "application/json" };

export interface Created {
  status: number;
  id: string;
  errorCode: string;
  msg: string;
}

/** POST /auth/v1/admin/users with a plaintext password or a password_hash (or both, to see the refusal). */
export async function adminCreate(rig: Rig, body: { email: string; password?: string; password_hash?: string }): Promise<Created> {
  const r = await http(rig, "/auth/v1/admin/users", {
    method: "POST",
    headers: { ...JSON_H, apikey: rig.env.SUPABASE_SECRET_KEY ?? "" },
    body: JSON.stringify({ ...body, email_confirm: true }),
  });
  const j = jsonOr(r.body);
  return { status: r.status, id: String(j?.id ?? ""), errorCode: String(j?.error_code ?? j?.code ?? "none"), msg: scrub(rig, String(j?.msg ?? j?.message ?? "").slice(0, 160)) };
}

export interface Grant {
  status: number;
  token: string;
  errorCode: string;
  msg: string;
}

/** Password grant. `token` is the access token on success, else "". */
export async function passwordGrant(rig: Rig, email: string, password: string): Promise<Grant> {
  const r = await http(rig, "/auth/v1/token?grant_type=password", {
    method: "POST",
    headers: { ...JSON_H, apikey: rig.env.SUPABASE_PUBLISHABLE_KEY ?? "" },
    body: JSON.stringify({ email, password }),
  });
  const j = jsonOr(r.body);
  return { status: r.status, token: String(j?.access_token ?? ""), errorCode: String(j?.error_code ?? j?.code ?? "none"), msg: scrub(rig, String(j?.msg ?? j?.message ?? j?.error_description ?? "").slice(0, 160)) };
}

export async function adminDelete(rig: Rig, id: string): Promise<number> {
  if (!id) return 0;
  return (await http(rig, `/auth/v1/admin/users/${id}`, { method: "DELETE", headers: { apikey: rig.env.SUPABASE_SECRET_KEY ?? "" } })).status;
}

/** One-line status text for a result detail: `201`, or `500 unexpected_failure`. */
export const fmtCreate = (c: Created): string => (c.status < 300 ? `${c.status}` : `${c.status} ${c.errorCode}`);
export const fmtGrant = (g: Grant): string => (g.status === 200 ? "200" : `${g.status} ${g.errorCode}`);
