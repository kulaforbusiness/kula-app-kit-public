// Reads a value as Kula reads a manifest's JSON, so a value of the wrong kind
// is refused here, in words that name the field, and not by an owner's install
// link. Plain JavaScript with no imports: the app (defineManifest) and the
// kula-queries command (Node, outside any bundler) both use it.
//
// What Kula does, and so what this does:
//   - a field it does not know is ignored;
//   - a field left out, or null, is empty: "", 0, false or an empty list;
//   - a field's name is matched whatever its letter case;
//   - any other value must be of the field's own kind.
//
// A shape is TEXT, WHOLE, YES_NO, list(shape), map(shape), or an object of the
// fields and their shapes.

export const TEXT = "text";
export const WHOLE = "a whole number";
export const YES_NO = "true or false";
export const list = (of) => ({ list: of });
export const map = (of) => ({ map: of });
export const fields = (of) => ({ fields: of });

/** Reads value as shape, or fails naming path ("files", "collections[0].read"). */
export function read(shape, value, path, fail) {
  const wrong = () => fail(`${path || "a manifest"} must be ${kindOf(shape)}, not ${said(value)}`);
  if (value === null || value === undefined) return undefined;
  switch (shape) {
    case TEXT:
      // As JSON carries it: half of a surrogate pair is not a character.
      return typeof value === "string" ? value.toWellFormed() : wrong();
    case WHOLE:
      return Number.isInteger(value) ? value : wrong();
    case YES_NO:
      return typeof value === "boolean" ? value : wrong();
  }
  if (shape.list) {
    if (!Array.isArray(value)) wrong();
    return Array.from(value, (v, i) => read(shape.list, v, `${path}[${i}]`, fail) ?? empty(shape.list));
  }
  if (typeof value !== "object" || Array.isArray(value)) wrong();
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    const name = shape.map ? key : Object.keys(shape.fields).find((f) => f === key.replace(/ſ/g, "s").toLowerCase());
    if (name === undefined) continue;
    const got = read(shape.map ?? shape.fields[name], v, path ? `${path}.${name}` : name, fail);
    if (shape.map) out[name] = got ?? empty(shape.map);
    else if (got !== undefined) out[name] = got;
  }
  return out;
}

function empty(shape) {
  if (shape === TEXT) return "";
  if (shape === WHOLE) return 0;
  if (shape === YES_NO) return false;
  return shape.list ? [] : {};
}

function kindOf(shape) {
  if (typeof shape === "string") return shape;
  if (shape.list) return "a list";
  if (shape.map) return "an object";
  const names = Object.keys(shape.fields);
  return names.length > 6 ? "an object" : `an object with ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function said(value) {
  if (typeof value === "string") return value.length > 40 ? "text" : `the text ${JSON.stringify(value)}`;
  if (typeof value === "number") return `the number ${value}`;
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return "a list";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

// Space as Kula trims it (Unicode's White_Space): JavaScript's own \s leaves
// out U+0085 and takes U+FEFF.
const SPACE = "[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const ENDS = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
const RUNS = new RegExp(`${SPACE}+`, "g");

/** Text with the space at its ends gone. */
export const trim = (s) => (s ?? "").replace(ENDS, "");

/** Text on one line: control characters gone, runs of space one. */
export const words = (s) => trim((s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(RUNS, " "));

/** How many characters text has, as a person counts them: an emoji is one, not two. */
export const count = (s) => [...s].length;

/** How many bytes text is, as UTF-8. */
export const bytes = (s) => new TextEncoder().encode(s).length;
