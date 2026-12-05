import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { makeAuth, claims, pkceChallenge, AUTH } from "./auth.js";

const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const jwt = c => `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.sig`;
const META = { authorization_endpoint: `${AUTH.issuer}/protocol/openid-connect/auth`, token_endpoint: `${AUTH.issuer}/protocol/openid-connect/token`, end_session_endpoint: `${AUTH.issuer}/protocol/openid-connect/logout` };

function env(tokenReply) {
  const ls = mem(), ss = mem(), sent = [], went = [];
  const loc = { origin: "https://satrishabh.github.io", pathname: "/sarvaikam-assistant/code.html", search: "", hash: "#build", assign: u => went.push(u) };
  const hist = { replaceState: (_, __, u) => { loc.search = ""; loc.hash = u.includes("#") ? u.slice(u.indexOf("#")) : ""; } };
  let t = 1_000_000;
  const fetchFn = async (url, init) => {
    if (url.endsWith("openid-configuration")) return { ok: true, json: async () => META };
    sent.push(Object.fromEntries(new URLSearchParams(init.body)));
    const r = tokenReply(sent.at(-1)); return { ok: !r.error, status: r.error ? 400 : 200, json: async () => r };
  };
  return { ls, ss, sent, went, loc, auth: makeAuth({ ls, ss, loc, hist, fetchFn, now: () => t }), tick: ms => (t += ms) };
}

test("PKCE challenge is base64url(SHA-256(verifier)); claims decode unicode", async () => {
  const v = "dBjftJeZ4CVP-mJ92K1ss-yhD6kSlADDvSBAVuJHxQ";
  assert.equal(await pkceChallenge(v), createHash("sha256").update(v).digest("base64url"));
  assert.equal(claims(jwt({ name: "ऋषभ" })).name, "ऋषभ");
  assert.equal(claims("garbage"), null);
});

test("sign in: redirect with PKCE, then code exchange, user from the id token, hash kept", async () => {
  let nonce;
  const e = env(p => p.grant_type === "authorization_code"
    ? { access_token: "A1", refresh_token: "R1", expires_in: 300, refresh_expires_in: 1800, id_token: jwt({ iss: AUTH.issuer, aud: AUTH.clientId, nonce, sub: "u1", name: "Asha Rao", preferred_username: "asha", email: "a@example.com" }) }
    : { access_token: "A2", expires_in: 300 });
  await e.auth.signIn();
  const u = new URL(e.went[0]);
  assert.equal(u.origin + u.pathname, META.authorization_endpoint);
  assert.equal(u.searchParams.get("client_id"), "sarvaikam-assistant");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("redirect_uri"), "https://satrishabh.github.io/sarvaikam-assistant/code.html");
  nonce = u.searchParams.get("nonce");
  assert.equal(u.searchParams.get("prompt"), null);
  await e.auth.signIn({ register: true });
  const reg = new URL(e.went[1]);
  assert.equal(reg.origin + reg.pathname, META.authorization_endpoint, "sign-up uses the normal login endpoint");
  assert.equal(reg.searchParams.get("prompt"), "create");
  await e.auth.signIn(); const u2 = new URL(e.went[2]); nonce = u2.searchParams.get("nonce");
  u.searchParams.set("state", u2.searchParams.get("state")); u.searchParams.set("code_challenge", u2.searchParams.get("code_challenge"));
  e.loc.search = `?state=${u.searchParams.get("state")}&code=C1`; e.loc.hash = "";
  const user = await e.auth.handleRedirect();
  assert.equal(user.name, "Asha Rao"); assert.equal(e.loc.hash, "#build", "came back to where the user was");
  const flow = e.sent[0];
  assert.equal(flow.code, "C1"); assert.equal(await pkceChallenge(flow.code_verifier), u.searchParams.get("code_challenge"));
  assert.equal(await e.auth.accessToken(), "A1");
  e.tick(301_000);
  assert.equal(await e.auth.accessToken(), "A2", "refreshed");
  assert.equal(e.sent[1].refresh_token, "R1");
  assert.equal(e.auth.user().name, "Asha Rao", "user kept across refresh");
  e.tick(2_000_000);
  assert.equal(e.auth.user(), null, "session over once the refresh token expires");
});

test("rejects a stale state, a wrong audience or nonce, and Keycloak errors", async () => {
  const e = env(() => ({ access_token: "A", id_token: jwt({ iss: AUTH.issuer, aud: "someone-else", nonce: "n" }) }));
  e.loc.search = "?state=zzz&code=C"; await assert.rejects(e.auth.handleRedirect(), /out of date/);
  await e.auth.signIn(); const s = new URL(e.went[0]).searchParams.get("state");
  e.loc.search = `?state=${s}&code=C`; await assert.rejects(e.auth.handleRedirect(), /meant for this app/);
  assert.equal(e.auth.user(), null);
  await e.auth.signIn(); const s2 = new URL(e.went[1]).searchParams.get("state");
  e.loc.search = `?state=${s2}&error=access_denied&error_description=Cancelled`; await assert.rejects(e.auth.handleRedirect(), /Cancelled/);
  e.loc.search = ""; assert.equal(await e.auth.handleRedirect(), null, "no-op on a normal page load");
});

test("sign out clears tokens and ends the Keycloak session", async () => {
  const e = env(() => ({}));
  e.ls.setItem("sv.auth", JSON.stringify({ user: { name: "A" }, idToken: "ID", access: "A", expires: 9e15 }));
  await e.auth.signOut();
  assert.equal(e.auth.user(), null);
  const u = new URL(e.went[0]);
  assert.equal(u.origin + u.pathname, META.end_session_endpoint);
  assert.equal(u.searchParams.get("id_token_hint"), "ID");
  assert.equal(u.searchParams.get("post_logout_redirect_uri"), "https://satrishabh.github.io/sarvaikam-assistant/code.html");
});
