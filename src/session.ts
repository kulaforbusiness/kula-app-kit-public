// One browser's sign-in, kept in a Durable Object (one per session).
//
// The browser holds only a cookie naming the session. The person's Kula
// tokens never leave the server: they live here, and this object refreshes
// the access token when it is about to lapse — one refresh at a time, however
// many requests ask at once, so a rotated refresh token is never spent twice.
// A session nobody has used for 31 days is forgotten.

import { DurableObject } from "cloudflare:workers";
import { KulaSignedOut } from "./errors.js";
import { refreshTokens, type Tokens } from "./oauth.js";
import { kitFetch } from "./runtime.js";

interface Login {
  state: string;
  verifier: string;
  returnTo: string;
  at: number;
}

/** How long a sign-in may take between leaving for Kula and coming back. */
const LOGIN_TTL = 10 * 60 * 1000;
/** A session unused this long is forgotten. */
const IDLE = 31 * 24 * 60 * 60 * 1000;
/** An access token this close to lapsing is refreshed first. */
const EARLY = 60 * 1000;

export class KulaSession extends DurableObject {
  private refreshing?: Promise<string | null>;

  /** The app sends the browser to Kula: remember what comes back with it. */
  async beginLogin(state: string, verifier: string, returnTo: string): Promise<void> {
    await this.ctx.storage.put("login", { state, verifier, returnTo, at: Date.now() } satisfies Login);
    await this.touch();
  }

  /** The browser came back: the verifier and where it was going, once, for its own state only. */
  async finishLogin(state: string): Promise<{ verifier: string; returnTo: string } | null> {
    const login = await this.ctx.storage.get<Login>("login");
    await this.ctx.storage.delete("login");
    if (!login || login.state !== state || Date.now() - login.at > LOGIN_TTL) return null;
    return { verifier: login.verifier, returnTo: login.returnTo };
  }

  async keep(tokens: Tokens): Promise<void> {
    await this.ctx.storage.put("tokens", tokens);
    await this.touch();
  }

  /**
   * A good access token, refreshed first when it is about to lapse, or when
   * Kula refused `rejected` and it is still the one kept (a request that was
   * refused a moment after another refreshed is handed the new one, and no
   * second refresh spends the new refresh token). Null when nobody is signed
   * in, or Kula ended the sign-in.
   */
  async accessToken(p: { tokenEndpoint: string; clientId: string; rejected?: string }): Promise<string | null> {
    const t = await this.ctx.storage.get<Tokens>("tokens");
    if (!t) return null;
    const refused = p.rejected !== undefined && p.rejected === t.access;
    if (!refused && t.expiresAt - Date.now() > EARLY) return t.access;
    if (!this.refreshing) {
      this.refreshing = this.refresh(t, p).finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  private async refresh(t: Tokens, p: { tokenEndpoint: string; clientId: string }): Promise<string | null> {
    try {
      const next = await refreshTokens({ authorization_endpoint: "", token_endpoint: p.tokenEndpoint }, kitFetch(), {
        refresh: t.refresh,
        clientId: p.clientId,
      });
      await this.keep(next);
      return next.access;
    } catch (e) {
      if (e instanceof KulaSignedOut) {
        await this.ctx.storage.deleteAll();
        return null;
      }
      throw e;
    }
  }

  async signOut(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private async touch(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + IDLE);
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
