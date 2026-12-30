"use strict";
// The "application": the server signs a demo user in and renders that user's rows.
const req = require("../lib/http.js");
const signin = require("../lib/signin.js");
module.exports = async (q, res) => {
  const jwt = await signin();
  const r = await req(`https://${process.env.SB_HOST}/rest/v1/lab_notes?select=body&order=id`, {
    headers: { apikey: process.env.SB_PUB, authorization: `Bearer ${jwt}` },
  });
  const rows = JSON.parse(r.body || "[]");
  if (q.query.format === "json") return res.status(r.status).json(rows);
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.status(200).send(`<!doctype html><title>lab</title><ul>${rows.map((x) => `<li>${x.body}</li>`).join("")}</ul><script src="/app.js"></script>`);
};
