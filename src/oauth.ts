// Signing a person in with Kula: OAuth 2.1 with PKCE (S256), Kula as the
// authorization server, the app a public client named by its client metadata
// document (docs/CONTRACT.md §2).

import { KulaSignedOut, KulaUnavailable } from "./errors.js";

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface Endpoints {
  authorization_endpoint: string;
  token_endpoint: string;
}

export interface Tokens {
  access: string;
  refresh: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
}

const discovered = new Map<string, { at: number; endpoints: Endpoints }>();
const DISCOVERY_TTL = 60 * 60 * 1000;

/** Kula's addresses, from its metadata; kept an hour per isolate. */
export async function endpoints(issuer: string, fetcher: Fetch): Promise<Endpoints> {
  const base = issuer.replace(/\/+$/, "");
  const hit = discovered.get(base);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL) return hit.endpoints;
  let res: Response;
  try {
    res = await fetcher(base + "/.well-known/oauth-authorization-server", { headers: { accept: "application/json" } });
  } catch {
    throw new KulaUnavailable();
  }
  if (!res.ok) throw new KulaUnavailable();
  const meta = (await res.json()) as Partial<Endpoints>;
  if (!meta.authorization_endpoint || !meta.token_endpoint) throw new KulaUnavailable("Kula's sign-in addresses could not be read.");
  const out = { authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint };
  discovered.set(base, { at: Date.now(), endpoints: out });
  return out;
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A random string for state, verifiers and session ids. */
export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** The PKCE pair: a verifier the app keeps, and its S256 challenge Kula keeps. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

/**
 * Where the browser goes to sign in. `loginHint` names a sign-in Kula started
 * and the person already approved on their phone: Kula answers it without
 * asking again, or shows its usual sign-in page when the hint is no good.
 */
export function authorizeURL(e: Endpoints, p: { clientId: string; redirectUri: string; challenge: string; state: string; resource: string; loginHint?: string }): string {
  const u = new URL(e.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", p.state);
  u.searchParams.set("resource", p.resource);
  if (p.loginHint) u.searchParams.set("login_hint", p.loginHint);
  return u.toString();
}

async function token(e: Endpoints, fetcher: Fetch, form: Record<string, string>): Promise<Tokens> {
  let res: Response;
  try {
    res = await fetcher(e.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new KulaUnavailable();
  }
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (res.ok && body.access_token && body.refresh_token) {
    return { access: body.access_token, refresh: body.refresh_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  }
  // A grant Kula will not honour again (used, expired, the person may no
  // longer use the app) ends the sign-in; anything else is worth another try.
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new KulaSignedOut(body.error_description || "Sign in with Kula again.");
  }
  throw new KulaUnavailable();
}

/** Swaps the callback's code for the person's tokens. */
export function exchangeCode(e: Endpoints, fetcher: Fetch, p: { code: string; redirectUri: string; clientId: string; verifier: string }): Promise<Tokens> {
  return token(e, fetcher, {
    grant_type: "authorization_code",
    code: p.code,
    redirect_uri: p.redirectUri,
    client_id: p.clientId,
    code_verifier: p.verifier,
  });
}

/** A new access token for the refresh token; the refresh token is replaced too. */
export function refreshTokens(e: Endpoints, fetcher: Fetch, p: { refresh: string; clientId: string }): Promise<Tokens> {
  return token(e, fetcher, { grant_type: "refresh_token", refresh_token: p.refresh, client_id: p.clientId });
}
