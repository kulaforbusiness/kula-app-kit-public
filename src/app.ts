// What an app's Worker calls: `createKula(config)` once at the top of its
// module, then `kula.handle(request, env)` first in its fetch handler and
// `kula.person(request, env)` wherever it needs the signed-in person.
//
//   GET  /kula/install       the app's install link: the manifest for Kula, which
//                            asks for JSON; a short page for a person who opens it
//   GET  /kula/app.json      the manifest (the link's first address, still answered)
//   GET  <client_id's path>  the client metadata document Kula reads
//   GET  /auth/login         off to Kula's sign-in page (?return=/where/next), or
//                            a sign-in Kula started (?iss=&login_hint=&target_link_uri=)
//   GET  /auth/callback      back from Kula: the session keeps the tokens
//   POST /auth/logout        the session forgets them (GET too, for a link)
//
// The browser holds one HttpOnly cookie naming its session; the tokens are in
// the session's Durable Object (KulaSession), never in the browser.

import { KulaConnection } from "./connection.js";
import { KulaSignedOut } from "./errors.js";
import { clientMetadata, defineManifest, type Manifest } from "./manifest.js";
import { authorizeURL, endpoints, exchangeCode, pkce, randomToken, type Fetch } from "./oauth.js";
import { kitFetch, setKitFetch } from "./runtime.js";
import type { KulaSession } from "./session.js";

export interface KulaConfig {
  manifest: Manifest;
  /**
   * Kula's sign-in server (for example https://kula.example). A sign-in Kula
   * starts names it as `iss`, character for character.
   */
  issuer: string;
  /** Kula's app connection (for example https://kula.example/apps/mcp). */
  connection: string;
  /** Where Kula sends the browser back (default /auth/callback). */
  callbackPath?: string;
  /** Where a person lands after signing in when they were going nowhere in particular (default /). */
  home?: string;
  /** How the kit reaches Kula: `fetch`, or a stand-in in tests. */
  fetch?: Fetch;
}

/** What the app's Worker env must have. */
export interface KulaEnv {
  KULA_SESSIONS: DurableObjectNamespace<KulaSession>;
}

export interface KulaPerson {
  connection: KulaConnection;
  /** Forget this browser's sign-in (the response still has to clear the cookie: use `kula.signOutResponse`). */
  signOut(): Promise<void>;
}

const COOKIE = "kula_session";

function cookieName(secure: boolean): string {
  // __Host- binds the cookie to this origin over https; a developer's
  // http://localhost cannot carry it.
  return secure ? "__Host-" + COOKIE : COOKIE;
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

function setCookie(name: string, value: string, secure: boolean, maxAge: number): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/**
 * Where to come back to after signing in: a path on this website, or a full
 * address on its own origin (Kula's `target_link_uri` is one), as a path.
 * Anything on another site, or that a browser would read as one, is `fallback`.
 */
function ownPlace(raw: string | null, website: string, fallback: string): string {
  if (!raw) return fallback;
  let u: URL;
  try {
    u = new URL(raw, website);
  } catch {
    return fallback;
  }
  // "//elsewhere" as a Location is another site, even when it parsed as a path here.
  if (u.origin !== new URL(website).origin || u.pathname.startsWith("//")) return fallback;
  return u.pathname + u.search + u.hash;
}

export function createKula(config: KulaConfig) {
  const manifest = defineManifest(config.manifest);
  const callbackPath = config.callbackPath ?? "/auth/callback";
  const home = config.home ?? "/";
  const redirectUri = manifest.website + callbackPath;
  const clientPath = new URL(manifest.client_id).pathname;
  const secure = manifest.website.startsWith("https://");
  const name = cookieName(secure);
  setKitFetch(config.fetch);

  // A sign-in under way keeps its own cookie until it finishes, so the
  // browser's session is never the one a new sign-in writes into.
  const loginName = name + "_login";

  function sessionID(request: Request): string | undefined {
    const v = readCookie(request, name);
    return v && /^[A-Za-z0-9_-]{32,64}$/.test(v) ? v : undefined;
  }

  function loginID(request: Request): string | undefined {
    const v = readCookie(request, loginName);
    return v && /^[A-Za-z0-9_-]{32,64}$/.test(v) ? v : undefined;
  }

  function stub(env: KulaEnv, id: string) {
    return env.KULA_SESSIONS.get(env.KULA_SESSIONS.idFromName(id));
  }

  const json = (body: unknown, vary = false) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "no-store", ...(vary ? { vary: "accept" } : {}) } });

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

  /**
   * The install link as a person sees it in a browser: what the app is and
   * where the link goes. Kula reads the same address asking for JSON and gets
   * the manifest.
   */
  function installPage(link: string): Response {
    const asks = manifest.permissions.map((p) => `<li>${esc(p.summary)}</li>`).join("");
    const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Add ${esc(manifest.name)} to your studio</title>
<main style="font:16px/1.5 system-ui,sans-serif;margin:40px auto;max-width:560px;padding:0 16px">
<h1 style="font-size:24px;margin:0 0 8px">Add ${esc(manifest.name)} to your studio</h1>
${manifest.summary ? `<p style="margin:0 0 20px">${esc(manifest.summary)}</p>` : ""}
<p style="margin:0 0 8px">This is ${esc(manifest.name)}'s install link. To add it, your studio's owner copies the link and pastes it on the <strong>Apps</strong> page of the Kula console, then approves what it asks for.</p>
<input readonly value="${esc(link)}" onclick="this.select()" aria-label="Install link" style="width:100%;box-sizing:border-box;font:15px ui-monospace,monospace;padding:10px;margin:8px 0 20px;border:1px solid #8884;border-radius:8px;background:transparent;color:inherit">
<p style="margin:0 0 4px">People it lets do:</p><ul style="margin:0 0 20px">${asks}</ul>
<p style="margin:0">Once it is added, people sign in with Kula at <a href="${esc(manifest.website)}">${esc(manifest.website.replace(/^https:\/\//, ""))}</a>.</p>
</main></html>`;
    return new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", vary: "accept" } });
  }

  /** Sends the browser to Kula's sign-in page; `returnTo` is a path on this site. */
  function signIn(request: Request, env: KulaEnv, returnTo = home): Promise<Response> {
    return begin(request, env, returnTo);
  }

  /**
   * The sign-in, always in a new session of its own: it is written into only
   * when Kula answers, and only then does it become the browser's session (the
   * old one is forgotten at that moment). A session id the browser already had
   * is never signed into, so nobody can set one in advance and share it.
   * With `loginHint`, a sign-in Kula started, the browser's old session is
   * forgotten at once: whoever the Kula app opened the website for may not be
   * the person, or the business, signed in here.
   */
  async function begin(request: Request, env: KulaEnv, returnTo: string, loginHint?: string): Promise<Response> {
    const had = sessionID(request);
    const pending = loginID(request);
    if (pending) await stub(env, pending).signOut();
    const headers = new Headers({ "cache-control": "no-store" });
    if (loginHint && had) {
      await stub(env, had).signOut();
      headers.append("set-cookie", setCookie(name, "", secure, 0));
    }
    const id = randomToken(32);
    const state = randomToken(24);
    const { verifier, challenge } = await pkce();
    await stub(env, id).beginLogin(state, verifier, ownPlace(returnTo, manifest.website, home));
    const e = await endpoints(config.issuer, kitFetch());
    const to = authorizeURL(e, { clientId: manifest.client_id, redirectUri, challenge, state, resource: config.connection, loginHint });
    // A bare redirect: no page ever shows the hint in its address.
    headers.set("location", to);
    headers.append("set-cookie", setCookie(loginName, id, secure, 15 * 60));
    return new Response(null, { status: 302, headers });
  }

  /**
   * GET /auth/login. The website's own "Sign in" sends `?return=/path`. Kula
   * starting a sign-in (the Kula app opening the website: OIDC's third-party
   * initiated login) sends `iss`, `login_hint` and perhaps `target_link_uri`.
   * The hint goes on to Kula only when `iss` is exactly the Kula this app
   * signs in with; from anyone else it is dropped and the sign-in is the usual
   * one. The hint is never logged.
   */
  function login(request: Request, env: KulaEnv, url: URL): Promise<Response> {
    const q = url.searchParams;
    const hint = q.get("login_hint");
    const loginHint = hint && q.get("iss") === config.issuer ? hint : undefined;
    return begin(request, env, q.get("target_link_uri") ?? q.get("return") ?? home, loginHint);
  }

  function page(status: number, words: string, clearLogin = false): Response {
    const safe = words.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
    const headers = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    if (clearLogin) headers.append("set-cookie", setCookie(loginName, "", secure, 0));
    return new Response(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${manifest.name}</title><p style="font:16px system-ui;margin:40px auto;max-width:440px;padding:0 16px">${safe} <a href="/auth/login">Sign in again</a></p>`,
      { status, headers },
    );
  }

  async function callback(request: Request, env: KulaEnv): Promise<Response> {
    const url = new URL(request.url);
    const id = loginID(request);
    if (!id) return page(400, "This sign-in has ended.");
    if (url.searchParams.get("error")) {
      await stub(env, id).finishLogin(url.searchParams.get("state") ?? "");
      await stub(env, id).signOut();
      return page(403, url.searchParams.get("error") === "access_denied" ? "The sign-in was turned away on the phone." : "The sign-in did not finish.", true);
    }
    const code = url.searchParams.get("code");
    const login = await stub(env, id).finishLogin(url.searchParams.get("state") ?? "");
    if (!code || !login) return page(400, "This sign-in has ended.");
    const e = await endpoints(config.issuer, kitFetch());
    try {
      const tokens = await exchangeCode(e, kitFetch(), { code, redirectUri, clientId: manifest.client_id, verifier: login.verifier });
      await stub(env, id).keep(tokens);
    } catch (err) {
      await stub(env, id).signOut();
      return page(err instanceof KulaSignedOut ? 403 : 502, err instanceof KulaSignedOut ? err.message : "Kula could not be reached just now.", true);
    }
    // The new sign-in becomes the browser's session; the one it had is forgotten.
    const had = sessionID(request);
    if (had && had !== id) await stub(env, had).signOut();
    const headers = new Headers({ location: login.returnTo, "cache-control": "no-store" });
    headers.append("set-cookie", setCookie(name, id, secure, 31 * 24 * 3600));
    headers.append("set-cookie", setCookie(loginName, "", secure, 0));
    return new Response(null, { status: 302, headers });
  }

  /**
   * A change an app's own page asks for: refused unless it comes from the
   * website itself. SameSite=Lax keeps other sites' forms out, but not a page
   * on a sibling subdomain (the same "site"), nor a plain-text POST that needs
   * no preflight; so a write must say it is from this origin and be JSON.
   */
  function refuseCrossSite(request: Request): Response | null {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return null;
    const own = new URL(manifest.website).origin;
    const origin = request.headers.get("origin");
    const fetchSite = request.headers.get("sec-fetch-site");
    const fromHere = origin ? origin === own : fetchSite === "same-origin";
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (fromHere && type === "application/json") return null;
    return new Response(JSON.stringify({ error: "not_from_here", message: "This change must come from " + manifest.name + "'s own page." }), {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }

  /** A response that forgets this browser's sign-in and clears its cookie. */
  async function signOutResponse(request: Request, env: KulaEnv, location = home): Promise<Response> {
    const id = sessionID(request);
    if (id) await stub(env, id).signOut();
    return new Response(null, { status: 303, headers: { location, "set-cookie": setCookie(name, "", secure, 0), "cache-control": "no-store" } });
  }

  return {
    manifest,

    /** Answers the kit's own routes; null for any other request. */
    async handle(request: Request, env: KulaEnv): Promise<Response | null> {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/kula/install") {
        // Kula asks for JSON; a browser asks for a page.
        const accept = request.headers.get("accept") ?? "";
        return accept.includes("text/html") ? installPage(url.origin + "/kula/install") : json(manifest, true);
      }
      if (request.method === "GET" && url.pathname === "/kula/app.json") return json(manifest);
      if (request.method === "GET" && url.pathname === clientPath) return json(clientMetadata(manifest, callbackPath));
      if (request.method === "GET" && url.pathname === "/auth/login") return login(request, env, url);
      if (request.method === "GET" && url.pathname === callbackPath) return callback(request, env);
      if (url.pathname === "/auth/logout" && (request.method === "POST" || request.method === "GET")) return signOutResponse(request, env);
      return null;
    },

    signIn,
    signOutResponse,
    refuseCrossSite,

    /** The signed-in person on this request, or null (send them to `signIn`). */
    async person(request: Request, env: KulaEnv): Promise<KulaPerson | null> {
      const id = sessionID(request);
      if (!id) return null;
      const session = stub(env, id);
      const e = await endpoints(config.issuer, kitFetch());
      const first = await session.accessToken({ tokenEndpoint: e.token_endpoint, clientId: manifest.client_id });
      if (!first) return null;
      let token: string | null = first;
      const connection = new KulaConnection({
        url: config.connection,
        fetch: kitFetch(),
        token: async () => token,
        refreshed: async () => {
          token = await session.accessToken({ tokenEndpoint: e.token_endpoint, clientId: manifest.client_id, rejected: token ?? "" });
          return token;
        },
      });
      return { connection, signOut: () => session.signOut() };
    },
  };
}

export type Kula = ReturnType<typeof createKula>;
