// P3 test caller (docs/contracts/p3.md §10, §15): the only service with a socket. It calls the
// `Docs` entrypoint over a Service Binding exactly as CanvasView's gateway will, and reports
// what it saw to the gate.
//   {"op":"call", "method", "args"}           one RPC on env.DOCS
//   {"op":"batch", "calls":[{method,args}]}   concurrent RPCs in one invocation
//   {"op":"drop", "method", "args"}           start an RPC and return without awaiting it
//   {"op":"detach", "method", "args"}         start an RPC kept alive by waitUntil; discard its reply
//   {"op":"fetch", "method", "path"}          env.DOCS_FETCH.fetch (the default export)
//   {"op":"probe"}                            the probe service's report
// Arguments use {"$bytes": base64}, {"$undefined": true}, {"$now": offsetMs} (Date.now() + offset at
// call time) and {"$number": "NaN"}. A settled call answers {"settled":"resolved","outcome","json","ms"}
// (json = JSON.stringify(outcome) taken here) or {"settled":"rejected","error"}.

function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function decode(v) {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    const k = Object.keys(v);
    if (k.length === 1 && k[0] === "$bytes") return unb64(v.$bytes);
    if (k.length === 1 && k[0] === "$undefined") return undefined;
    if (k.length === 1 && k[0] === "$now") return Date.now() + v.$now;
    if (k.length === 1 && k[0] === "$number") return Number(v.$number);
    return Object.fromEntries(k.map((key) => [key, decode(v[key])]));
  }
  return v;
}
function encode(v) {
  if (v instanceof Uint8Array) return { $bytes: b64(v) };
  if (v instanceof ArrayBuffer) return { $arraybuffer: b64(new Uint8Array(v)) };
  if (v === undefined) return { $undefined: true };
  if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
  if (typeof v === "bigint") return { $bigint: String(v) };
  if (typeof v === "function") return { $function: true };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return { $object: Object.prototype.toString.call(v) };
    return Object.fromEntries(Object.keys(v).map((k) => [k, encode(v[k])]));
  }
  return v;
}
async function settle(target, method, args) {
  const start = Date.now();
  try {
    const outcome = await target[method](...decode(args ?? []));
    let json = null;
    try { json = JSON.stringify(outcome) ?? null; } catch { json = null; }
    return { settled: "resolved", outcome: encode(outcome), json, ms: Date.now() - start };
  } catch (error) {
    return { settled: "rejected", error: String(error?.stack ?? error).slice(0, 2000), ms: Date.now() - start };
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") return new Response("caller", { status: 405 });
    const c = await request.json();
    switch (c.op) {
      case "call": return Response.json(await settle(env.DOCS, c.method, c.args));
      case "batch": return Response.json(await Promise.all(c.calls.map((x) => settle(env.DOCS, x.method, x.args))));
      case "drop": {
        const pending = env.DOCS[c.method](...decode(c.args ?? []));
        Promise.resolve(pending).then(() => {}, () => {});
        return Response.json({ dropped: true });
      }
      case "detach": {
        const pending = env.DOCS[c.method](...decode(c.args ?? []));
        ctx.waitUntil(Promise.resolve(pending).then(() => {}, () => {}));
        return Response.json({ detached: true });
      }
      case "fetch": {
        const init = { method: c.method ?? "GET" };
        if (init.method !== "GET" && init.method !== "HEAD") init.body = "{}";
        const reply = await env.DOCS_FETCH.fetch(new Request("https://docs.internal" + c.path, init));
        return Response.json({ status: reply.status, body: (await reply.text()).slice(0, 500) });
      }
      case "probe":
        return new Response(await (await env.PROBE.fetch("https://probe.internal/")).text(), { headers: { "content-type": "application/json" } });
      default:
        return new Response("unknown op", { status: 400 });
    }
  },
};
