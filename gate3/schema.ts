// The schema subset of p3 §10, validated independently of the candidate.
export type Schema = Record<string, any>;

export function validate(value: unknown, schema: Schema, defs: Record<string, Schema>, path = "$"): string[] {
  if (schema.$ref) {
    const name = String(schema.$ref).replace("#/$defs/", "");
    if (!defs[name]) return [path + ": unknown $ref " + schema.$ref];
    return validate(value, defs[name], defs, path);
  }
  const errs: string[] = [];
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errs.push(path + ": expected const " + JSON.stringify(schema.const));
  if (schema.enum && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) errs.push(path + ": not in enum");
  if (schema.anyOf) {
    const branches = schema.anyOf.map((s: Schema) => validate(value, s, defs, path));
    if (!branches.some((b: string[]) => b.length === 0)) errs.push(path + ": matches no anyOf branch (" + branches.map((b: string[]) => b[0]).join(" | ").slice(0, 300) + ")");
  }
  if (schema.type !== undefined) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    const is = (t: string) => {
      switch (t) {
        case "object": return !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
        case "array": return Array.isArray(value);
        case "string": return typeof value === "string";
        case "integer": return Number.isInteger(value);
        case "number": return typeof value === "number" && Number.isFinite(value);
        case "boolean": return typeof value === "boolean";
        case "null": return value === null;
        case "bytes": return value instanceof Uint8Array;
        default: return false;
      }
    };
    const t = types.find(is);
    if (!t) return [...errs, path + ": expected " + types.join("|") + ", got " + (value instanceof Uint8Array ? "bytes" : Array.isArray(value) ? "array" : value === null ? "null" : typeof value)];
    if (t === "string") {
      const s = value as string;
      if (schema.minLength !== undefined && s.length < schema.minLength) errs.push(path + ": shorter than " + schema.minLength);
      if (schema.maxLength !== undefined && s.length > schema.maxLength) errs.push(path + ": longer than " + schema.maxLength);
      if (schema.pattern && !new RegExp(schema.pattern, "u").test(s)) errs.push(path + ": does not match " + schema.pattern);
    }
    if (t === "integer" || t === "number") {
      const n = value as number;
      if (schema.minimum !== undefined && n < schema.minimum) errs.push(path + ": below " + schema.minimum);
      if (schema.maximum !== undefined && n > schema.maximum) errs.push(path + ": above " + schema.maximum);
    }
    if (t === "array") {
      const a = value as unknown[];
      if (schema.maxItems !== undefined && a.length > schema.maxItems) errs.push(path + ": more than " + schema.maxItems + " items");
      if (schema.items) a.forEach((x, i) => errs.push(...validate(x, schema.items, defs, path + "[" + i + "]")));
    }
    if (t === "object") {
      const o = value as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in o)) errs.push(path + ": missing " + k);
      for (const [k, x] of Object.entries(o)) {
        if (schema.properties && k in schema.properties) errs.push(...validate(x, schema.properties[k], defs, path + "." + k));
        else if (schema.additionalProperties === false) errs.push(path + ": unexpected key " + k);
        else if (schema.additionalProperties && typeof schema.additionalProperties === "object") errs.push(...validate(x, schema.additionalProperties, defs, path + "." + k));
      }
    }
  }
  return errs;
}

/** Every object schema reachable from `schema` closes its properties (p3 §10). */
export function openObjects(schema: Schema, defs: Record<string, Schema>, path = "$", seen = new Set<string>()): string[] {
  if (!schema || typeof schema !== "object") return [];
  if (schema.$ref) {
    const name = String(schema.$ref).replace("#/$defs/", "");
    if (seen.has(name)) return [];
    seen.add(name);
    return openObjects(defs[name], defs, "#" + name, seen);
  }
  const out: string[] = [];
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("object") && schema.additionalProperties !== false && typeof schema.additionalProperties !== "object") out.push(path + ": object schema without additionalProperties: false");
  for (const [k, s] of Object.entries(schema.properties ?? {})) out.push(...openObjects(s as Schema, defs, path + "." + k, seen));
  if (schema.items) out.push(...openObjects(schema.items, defs, path + "[]", seen));
  if (typeof schema.additionalProperties === "object") out.push(...openObjects(schema.additionalProperties, defs, path + ".*", seen));
  for (const s of schema.anyOf ?? []) out.push(...openObjects(s, defs, path + "|", seen));
  return out;
}

/** Controls: the validator accepts and refuses known values. */
export function selfTest(): string[] {
  const f: string[] = [];
  const defs = { T: { type: "object", properties: { a: { type: "integer", minimum: 0 } }, required: ["a"], additionalProperties: false } };
  const cases: [unknown, Schema, boolean][] = [
    [{ a: 1 }, { $ref: "#/$defs/T" }, true], [{ a: -1 }, { $ref: "#/$defs/T" }, false], [{ a: 1, b: 2 }, { $ref: "#/$defs/T" }, false], [{}, { $ref: "#/$defs/T" }, false],
    ["doc_" + "0".repeat(32), { type: "string", pattern: "^doc_[0-9a-f]{32}$" }, true], ["doc_x", { type: "string", pattern: "^doc_[0-9a-f]{32}$" }, false],
    [new Uint8Array(2), { type: "bytes" }, true], [[1, 2], { type: "bytes" }, false], [null, { type: ["string", "null"] }, true], [1.5, { type: "integer" }, false],
    [[1, "x"], { type: "array", items: { type: "integer" } }, false], [3, { anyOf: [{ const: 1 }, { const: 3 }] }, true], [2, { enum: [1, 3] }, false],
    [{ x: { y: 1 } }, { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "integer" } } }, true],
  ];
  cases.forEach(([v, s, want], i) => { const got = validate(v, s, defs).length === 0; if (got !== want) f.push("schema control " + i + ": expected " + (want ? "valid" : "invalid")); });
  if (openObjects({ type: "object", properties: { a: { type: "object" } }, additionalProperties: false }, {}).length !== 1) f.push("schema control: open nested object not found");
  return f;
}
