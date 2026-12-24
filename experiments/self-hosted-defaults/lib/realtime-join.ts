/**
 * One Phoenix join on a public Realtime channel through the gateway: the stack's
 * publishable key as the `apikey` query parameter (Envoy translates it) and a
 * user access token in the join payload, which is where Realtime verifies it.
 * Returns "ok", or the error reply / close reason, scrubbed.
 */
import { jsonOr, scrub, type Rig } from "./rig";

export async function joinPublic(rig: Rig, topic: string, accessToken: string, timeoutMs = 10_000): Promise<string> {
  const url = `${rig.gw.replace(/^http/, "ws")}/realtime/v1/websocket?vsn=1.0.0&apikey=${encodeURIComponent(rig.env.SUPABASE_PUBLISHABLE_KEY ?? "")}`;
  return new Promise<string>((resolve) => {
    let ws: WebSocket;
    let settled = false;
    const finish = (s: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(scrub(rig, s));
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    };
    const timer = setTimeout(() => finish("no reply"), timeoutMs);
    try {
      ws = new WebSocket(url);
    } catch (e) {
      clearTimeout(timer);
      return resolve(`client error ${String(e)}`);
    }
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          topic: `realtime:${topic}`,
          event: "phx_join",
          ref: "1",
          join_ref: "1",
          payload: { config: { broadcast: { self: false, ack: false }, presence: { key: "" }, postgres_changes: [], private: false }, access_token: accessToken },
        }),
      );
    ws.onmessage = (ev) => {
      const m = jsonOr(String(ev.data));
      if (m?.event === "phx_reply" && m.ref === "1") finish(m.payload?.status === "ok" ? "ok" : `${m.payload?.status}: ${JSON.stringify(m.payload?.response ?? {}).slice(0, 200)}`);
      else if (m?.event === "system" && /error/i.test(String(m.payload?.status ?? ""))) finish(`system error: ${JSON.stringify(m.payload).slice(0, 200)}`);
    };
    ws.onerror = () => finish("socket error (handshake refused or connection failed)");
    ws.onclose = (e) => finish(`socket closed ${e.code} ${e.reason}`);
  });
}
