"use strict";
const req = require("./http.js");
module.exports = async () => {
  const r = await req(`https://${process.env.SB_HOST}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: process.env.SB_PUB, "content-type": "application/json" },
    body: JSON.stringify({ email: process.env.DEMO_EMAIL, password: process.env.DEMO_PASS }),
  });
  return JSON.parse(r.body || "{}").access_token;
};
