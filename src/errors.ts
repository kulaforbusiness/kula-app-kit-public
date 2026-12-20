// The kit's refusals, each one an app can act on.

/** The app's manifest is not one Kula would serve. Thrown when the app starts. */
export class KulaManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KulaManifestError";
  }
}

/** Nobody is signed in on this browser, or Kula ended the sign-in: send the person to sign in again. */
export class KulaSignedOut extends Error {
  constructor(message = "Sign in with Kula.") {
    super(message);
    this.name = "KulaSignedOut";
  }
}

/**
 * Signed in, but this person may not use the app now (their role changed, or
 * the studio removed the app). Kula answered 403 `not_allowed`: sign them out
 * and say so.
 */
export class KulaNotAllowed extends Error {
  constructor(message = "This person cannot use this app now. Ask the studio's owner.") {
    super(message);
    this.name = "KulaNotAllowed";
  }
}

/**
 * A tool refused, in Kula's words: `code` is what the app acts on
 * (`not_permitted`, `read_only`, `conflict`, `not_found`, `invalid`,
 * `cap_reached`, `rate_limited`, `unavailable`), `message` what a person reads.
 */
export class KulaToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "KulaToolError";
    this.code = code;
  }
}

/** Kula could not be reached, or answered something the kit cannot read. Try again. */
export class KulaUnavailable extends Error {
  constructor(message = "Kula could not be reached just now. Try again.") {
    super(message);
    this.name = "KulaUnavailable";
  }
}
