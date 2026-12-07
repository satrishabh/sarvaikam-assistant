// Sign in with a Sarvaikam profile (Keycloak at profile.sarvaikam.com), using OpenID Connect
// authorization code + PKCE: the flow for a browser app with no server and no client secret.
// Tokens stay in this browser. API keys are unaffected: they never leave the browser either way.

export const AUTH = {
  issuer: "https://profile.sarvaikam.com/realms/aio",          // the AIO platform realm: one account for AIO and Sarvaikam
  clientId: "sarvaikam-assistant",
  scope: "openid profile email",
};

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function pkceChallenge(verifier) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
/** Decode a JWT's payload (no signature check: tokens come straight from the token endpoint over TLS). */
export function claims(jwt) {
  try {
    const p = String(jwt).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(p + "=".repeat((4 - p.length % 4) % 4)))));
  } catch { return null; }
}

export function makeAuth({ cfg = AUTH, ls = globalThis.localStorage, ss = globalThis.sessionStorage, fetchFn = globalThis.fetch?.bind(globalThis), now = () => Date.now(), loc = globalThis.location, hist = globalThis.history } = {}) {
  const KEY = "sv.auth", FLOW = "sv.auth.flow";
  let meta = null;
  const read = () => { try { return JSON.parse(ls.getItem(KEY) || "null"); } catch { return null; } };
  const write = v => v ? ls.setItem(KEY, JSON.stringify(v)) : ls.removeItem(KEY);
  const discovery = async () => meta ??= await (await fetchFn(`${cfg.issuer}/.well-known/openid-configuration`)).json();
  const redirectUri = () => loc.origin + loc.pathname;

  async function tokenRequest(params) {
    const r = await fetchFn((await discovery()).token_endpoint, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: cfg.clientId, ...params }).toString() });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || `sign-in failed (${r.status})`);
    return j;
  }
  function save(t, nonce) {
    const c = claims(t.id_token) || read()?.user && {};
    if (t.id_token) {
      if (!c || c.iss !== cfg.issuer || ![].concat(c.aud).includes(cfg.clientId)) throw new Error("the sign-in reply wasn't meant for this app");
      if (nonce && c.nonce !== nonce) throw new Error("the sign-in reply didn't match this request");
    }
    const prev = read();
    const user = t.id_token ? { name: c.name || c.preferred_username || c.email || "You", username: c.preferred_username || "", email: c.email || "", sub: c.sub } : prev?.user;
    const v = { user, access: t.access_token, refresh: t.refresh_token || prev?.refresh, idToken: t.id_token || prev?.idToken,
      expires: now() + (t.expires_in ?? 300) * 1000, refreshExpires: t.refresh_expires_in ? now() + t.refresh_expires_in * 1000 : prev?.refreshExpires ?? null };
    write(v); return v;
  }

  return {
    cfg,
    /** The signed-in user ({name, username, email, sub}) or null. */
    user() { const v = read(); if (!v) return null; if (v.refreshExpires && v.refreshExpires < now()) { write(null); return null; } return v.user; },
    /** Go to the sign-in page. Comes back to this page, keeping its #hash. */
    async signIn({ register = false } = {}) {
      const m = await discovery(), verifier = random(48), state = random(16), nonce = random(16);
      ss.setItem(FLOW, JSON.stringify({ verifier, state, nonce, hash: loc.hash, redirect: redirectUri() }));
      const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri(), response_type: "code", scope: cfg.scope,
        state, nonce, code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256", ...(register ? { prompt: "create" } : {}) });
      loc.assign(`${m.authorization_endpoint}?${q}`);   // prompt=create opens Keycloak's sign-up form
    },
    /** Call on page load: finishes a sign-in if the URL carries ?code=…&state=…. Returns the user, or throws. */
    async handleRedirect() {
      const q = new URLSearchParams(loc.search);
      if (!q.has("state") || !(q.has("code") || q.has("error"))) return null;
      const flow = (() => { try { return JSON.parse(ss.getItem(FLOW) || "null"); } catch { return null; } })();
      ss.removeItem(FLOW);
      hist.replaceState(null, "", loc.pathname + (flow?.hash || loc.hash || ""));      // clean the URL either way
      if (!flow || flow.state !== q.get("state")) throw new Error("this sign-in link is out of date; please sign in again");
      if (q.has("error")) throw new Error(q.get("error_description") || q.get("error"));
      const t = await tokenRequest({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: flow.redirect, code_verifier: flow.verifier });
      return save(t, flow.nonce).user;
    },
    /** A fresh access token (refreshed when needed), or null when signed out. */
    async accessToken() {
      const v = read(); if (!v) return null;
      if (v.expires - 30000 > now()) return v.access;
      if (!v.refresh) { write(null); return null; }
      try { return save(await tokenRequest({ grant_type: "refresh_token", refresh_token: v.refresh })).access; }
      catch { write(null); return null; }
    },
    /** Forget the tokens here and end the Keycloak session too. */
    async signOut() {
      const v = read(); write(null);
      const m = await discovery().catch(() => null);
      if (m?.end_session_endpoint) loc.assign(`${m.end_session_endpoint}?${new URLSearchParams({ client_id: cfg.clientId, post_logout_redirect_uri: redirectUri(), ...(v?.idToken ? { id_token_hint: v.idToken } : {}) })}`);
    },
    accountUrl: () => `${cfg.issuer}/account`,
  };
}
