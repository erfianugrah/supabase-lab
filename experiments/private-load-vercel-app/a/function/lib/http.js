"use strict";
const https = require("node:https");
const { performance } = require("node:perf_hooks");
/** HTTPS request returning {status, body, ms} or {error}. */
module.exports = function req(url, { method = "GET", headers = {}, body, cert, key, ms = 10000 } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const done = (o) => resolve({ ...o, ms: Math.round(performance.now() - t0) });
    const r = https.request(url, { method, headers, cert, key, timeout: ms, agent: false }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => done({ status: res.statusCode, body: b.slice(0, 8000) }));
    });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", (e) => done({ error: `${e.code || ""} ${e.message}`.trim() }));
    r.end(body);
  });
};
