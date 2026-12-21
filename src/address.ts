// An app's website and client_id as Kula reads an address. Not the browser's
// URL: that drops a default port, reads "https:example.com" as an address and
// tidies "/a/../b", and Kula does none of these. Kula compares client_id's
// scheme, host and port with the website's as they are written.

interface Address {
  scheme: string;
  /** With its port, as written. */
  host: string;
  /** As Kula writes it back. */
  path: string;
  query: string;
  /** It ends in a "?" with nothing after it. */
  bareQuery: boolean;
}

const LOOPBACK = ["localhost", "127.0.0.1", "::1"];
/** Lower case letter by letter: "İ" is "i", as Kula has it, not "i̇". */
export const lower = (s: string) => s.replace(/[A-Z\u0130\u212a]|[^\u0000-\u007f]/gu, (c) => (c === "\u0130" ? "i" : c.toLowerCase()));

function parse(raw: string): Address | undefined {
  const hash = raw.indexOf("#");
  if (hash >= 0 && hash < raw.length - 1) return undefined; // neither address has a fragment
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?]*)([^?]*)(\?.*)?$/is.exec(hash < 0 ? raw : raw.slice(0, hash));
  if (!m || /[\u0000-\u001f\u007f]/.test(m[0])) return undefined;
  const [, scheme, host, path, query = ""] = m;
  // A name or an [IPv6] address, then perhaps a port of digits. No person's
  // name before an "@", and no "%" escape, which no app's address has.
  const port = host.startsWith("[") ? /\](:[0-9]*)?$/ : /^[^:]*$|:[0-9]*$/;
  if (/[ @%\\^`{|}]/.test(host.replace(/[^\u0000-\u007f]|"/g, "")) || (host && !port.test(host))) return undefined;
  if (host.startsWith("[") && !URL.canParse(`http://${host.replace(/:[0-9]*$/, "")}`)) return undefined;
  if (/%(?![0-9a-f]{2})/i.test(path)) return undefined;
  return { scheme: scheme.toLowerCase(), host, path: written(path), query: query.slice(1), bareQuery: query === "?" };
}

/** A path as Kula writes it: as it is when every character may stand in one, else escaped. */
function written(path: string): string {
  if (/^[\w.~!$&'()*+,;=:@[\]%/-]*$/.test(path)) return path;
  const plain = new TextEncoder().encode(path);
  let out = "";
  for (let i = 0; i < plain.length; i++) {
    let b = plain[i];
    if (b === 0x25) {
      b = parseInt(String.fromCharCode(plain[i + 1], plain[i + 2]), 16);
      i += 2;
    }
    const c = String.fromCharCode(b);
    out += b < 0x80 && /[\w.~$&+,/:;=@-]/.test(c) ? c : escaped(b);
  }
  return out;
}

const escaped = (b: number) => "%" + b.toString(16).toUpperCase().padStart(2, "0");
const writtenHost = (host: string) => host.replace(/[^\u0000-\u007f]+/g, (s) => [...new TextEncoder().encode(s)].map(escaped).join(""));

/** The app's website as an origin, or undefined when Kula would refuse it. */
export function websiteOrigin(raw: string): string | undefined {
  const a = parse(raw.replace(/\/+$/, ""));
  if (!a?.host || a.path || a.query) return undefined;
  const host = lower(a.host);
  const name = host.replace(/:[0-9]*$/, "").replace(/^\[(.*)\]$/, "$1");
  if (a.scheme !== "https" && !(a.scheme === "http" && LOOPBACK.includes(name))) return undefined;
  return `${a.scheme}://${host}`;
}

/** The app's client_id on that website, or undefined when Kula would refuse it. */
export function clientAddress(raw: string, website: string): string | undefined {
  const a = parse(raw);
  if (!a || `${a.scheme}://${a.host}` !== website || a.path === "" || a.path === "/" || a.query) return undefined;
  return `${a.scheme}://${writtenHost(a.host)}${a.path}${a.bareQuery ? "?" : ""}`;
}
