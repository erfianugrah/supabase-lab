import { expect, test } from "bun:test";
import { waitAnswering } from "./docker";

// A node that listens before its schema cache is loaded answers 503 PGRST002
// first; readiness must wait for the first non-503 answer.
test("waitAnswering waits past 503 answers", async () => {
  let n = 0;
  const srv = Bun.serve({ port: 0, fetch: () => (++n <= 3 ? new Response("", { status: 503 }) : new Response("[]", { status: 200 })) });
  try {
    expect(await waitAnswering(`http://127.0.0.1:${srv.port}`, 10_000)).toBe(true);
    expect(n).toBeGreaterThanOrEqual(4);
  } finally {
    srv.stop(true);
  }
});

test("waitAnswering gives up on a node that only answers 503", async () => {
  const srv = Bun.serve({ port: 0, fetch: () => new Response("", { status: 503 }) });
  try {
    expect(await waitAnswering(`http://127.0.0.1:${srv.port}`, 1_200)).toBe(false);
  } finally {
    srv.stop(true);
  }
});
