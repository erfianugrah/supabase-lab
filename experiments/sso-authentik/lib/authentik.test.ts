import { expect, test } from "bun:test";
import { parseSamlForm, redact, tokensFrom } from "./authentik.js";

test("parseSamlForm reads action, SAMLResponse and RelayState with entities decoded", () => {
  const html = `<form method="post" action="http://localhost:8000/auth/v1/sso/saml/acs?a=1&amp;b=2"><input type="hidden" name="SAMLResponse" value="PHNhbWw&#x2B;x&#x3D;" /><input type="hidden" name="RelayState" value="r1" /></form>`;
  expect(parseSamlForm(html)).toEqual({ action: "http://localhost:8000/auth/v1/sso/saml/acs?a=1&b=2", samlResponse: "PHNhbWw+x=", relayState: "r1" });
});

test("parseSamlForm accepts value before name and a missing RelayState", () => {
  expect(parseSamlForm(`<form action="https://sp/acs"><input value="abc" name="SAMLResponse"></form>`)).toEqual({ action: "https://sp/acs", samlResponse: "abc", relayState: "" });
});

test("parseSamlForm returns undefined without a SAMLResponse", () => {
  expect(parseSamlForm(`<form action="https://sp/acs"></form>`)).toBeUndefined();
});

test("redact keeps parameter names and drops values", () => {
  expect(redact(new URL("https://idp/x/?SAMLRequest=secret&RelayState=y"))).toBe("https://idp/x/?SAMLRequest&RelayState");
});

test("tokensFrom reads fragment first, then query", () => {
  expect(tokensFrom("http://s/#access_token=a&refresh_token=r").access).toBe("a");
  expect(tokensFrom("http://s/?error=e&error_description=d")).toMatchObject({ error: "e", errorDescription: "d" });
});
