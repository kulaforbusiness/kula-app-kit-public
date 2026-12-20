// How the kit reaches Kula: `fetch`, unless a test hands it a stand-in.
// Kept per isolate and set when the app calls `createKula`, which a worker does
// at the top of its module — so the session objects, which run the same module,
// reach Kula the same way.

import type { Fetch } from "./oauth.js";

let current: Fetch = (input, init) => fetch(input, init);

export function setKitFetch(f: Fetch | undefined): void {
  current = f ?? ((input, init) => fetch(input, init));
}

export function kitFetch(): Fetch {
  return current;
}
