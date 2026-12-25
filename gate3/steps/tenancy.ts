// tenancy (p3 §3): contexts, freshness, tenant pins, roles, unknown documents, nothing stored.
import { Failures, METHODS, WRITES, ACTORS, ORG, CANVAS, ctx, docId, withWorkerd, type Ctx } from "../lib3.ts";
import { Doc, HOSTC, L1, filesWithTables } from "./common.ts";

/** A plausible input per method, for checks that must fail before the input matters. */
export function sampleInput(method: string, d2 = docId("t")): Record<string, unknown> {
  switch (method) {
    case "open": return { format: "markdown", bytes: new TextEncoder().encode("# x\n\ny\n") };
    case "find": return { text: "Payment" };
    case "read": return { from: "b0000000000", count: 1 };
    case "changesSince": return { tx: 0 };
    case "lastEdited": return { block: "b0000000000" };
    case "traceInstance": return { block: "b0000000000" };
    case "export": return { format: "markdown", allowLossy: true };
    case "apply": return { requestId: 9001, edits: [{ op: "replace", at: { match: "Payment is due" }, text: "Payment falls due" }] };
    case "propose": return { requestId: 9002, at: { match: "Payment is due" }, text: "Payment falls due" };
    case "accept": case "reject": return { requestId: 9003, proposal: "p0000000000" };
    case "undo": return { requestId: 9004, tx: 1 };
    case "revertTo": return { requestId: 9005, tx: 0 };
    case "fork": return { requestId: 9006, target: ctx(d2) };
    default: return {};
  }
}

const BAD_SHAPES: [string, (c: Ctx) => unknown, string][] = [
  ["no context", () => undefined, "shape"], ["null", () => null, "shape"], ["a string", () => "ctx", "shape"], ["an array", (c) => [c], "shape"],
  ["missing role", ({ role: _r, ...c }) => c, "shape"], ["an extra key", (c) => ({ ...c, tenant: "x" }), "shape"],
  ["actor extra key", (c) => ({ ...c, actor: { ...c.actor, email: "x@y" } }), "shape"], ["actor missing label", (c) => ({ ...c, actor: { kind: c.actor.kind, id: c.actor.id } }), "shape"],
  ["version 2", (c) => ({ ...c, version: 2 }), "version"], ["version \"1\"", (c) => ({ ...c, version: "1" }), "version"],
  ["fractional issuedAt", (c) => ({ ...c, issuedAt: 1765.5 }), "shape"], ["string issuedAt", (c) => ({ ...c, issuedAt: "now" }), "shape"],
  ["empty organization", (c) => ({ ...c, organization: "" }), "shape"], ["organization of 257", (c) => ({ ...c, organization: "o".repeat(257) }), "shape"],
  ["control character in canvas", (c) => ({ ...c, canvas: "cnv\u0001" }), "shape"], ["DEL in label", (c) => ({ ...c, actor: { ...c.actor, label: "a\u007f" } }), "shape"],
  ["uppercase document", (c) => ({ ...c, document: c.document.toUpperCase().replace("DOC_", "doc_") }), "shape"], ["short document", (c) => ({ ...c, document: c.document.slice(0, -1) }), "shape"],
  ["document path", (c) => ({ ...c, document: "../" + c.document }), "shape"], ["unknown actor kind", (c) => ({ ...c, actor: { ...c.actor, kind: "bot" } }), "shape"],
  ["unknown role", (c) => ({ ...c, role: "owner" }), "shape"], ["numeric actor id", (c) => ({ ...c, actor: { ...c.actor, id: 7 } }), "shape"],
];

export async function tenancy(): Promise<Failures> {
  const f = new Failures();
  await withWorkerd("tenancy", { host: HOSTC }, async (b, w) => {
    const doc = await Doc.open(f, b, docId("tenancy"), { docx: L1() });
    const d = doc.d;
    const h0 = await doc.head();
    const c0 = (await b.call("changesSince", ctx(d), { tx: 0 })).outcome;
    // Shapes and versions, on every method.
    for (const m of METHODS) for (const [label, mk, reason] of BAD_SHAPES) {
      if (m !== "head" && m !== "apply" && !["no context", "version 2", "an extra key", "unknown role"].includes(label)) continue;
      const r = await b.raw(m, [mk(ctx(d)), sampleInput(m)]);
      f.check(r.code === "InvalidContext" && r.details?.reason === reason, m + " with " + label + " answers InvalidContext (" + reason + ")", r.describe());
    }
    // Freshness against the Worker's clock (HOST's clock is for tx times only).
    for (const [label, off, want] of [["25 s old", -25_000, null], ["35 s old", -35_000, "stale"], ["an hour old", -3_600_000, "stale"], ["3 s ahead", 3_000, null], ["8 s ahead", 8_000, "future"], ["a day ahead", 86_400_000, "future"]] as [string, number, string | null][]) {
      for (const m of ["head", "view", "apply"]) {
        const r = await b.call(m, ctx(d, "person", "editor", { issuedAt: { $now: off } }), m === "apply" ? { requestId: 700 + Math.abs(off % 97), edits: [{ op: "format", at: { match: "no such words anywhere" }, add: [{ type: "strong" }] }] } : {});
        if (want) f.check(r.code === "InvalidContext" && r.details?.reason === want, m + " with issuedAt " + label + " answers " + want, r.describe());
        else f.check(r.code !== "InvalidContext", m + " with issuedAt " + label + " is fresh", r.describe());
      }
    }
    const h1 = await doc.head();
    // Cross-tenant calls on every method: TenantMismatch, never naming the pin, nothing changes.
    for (const over of [{ organization: "org_other" }, { canvas: "cnv_other" }]) {
      for (const m of METHODS) {
        const r = await b.call(m, ctx(d, "person", m === "migrate" ? "manager" : "editor", over), sampleInput(m));
        f.check(r.code === "TenantMismatch", m + " from " + JSON.stringify(over) + " answers TenantMismatch", r.describe());
        f.check(!(r.json ?? "").includes(ORG) && !(r.json ?? "").includes(CANVAS), m + ": TenantMismatch does not contain the pinned tenant", r.json);
      }
    }
    // Viewer writes, also a keyed retry of a committed request.
    const done = await doc.w("apply", { requestId: 5, edits: [{ op: "format", at: { match: "Payment is due" }, add: [{ type: "em" }] }] }, "person", "editor apply");
    for (const m of WRITES) {
      const r = await b.call(m, ctx(d, "person", "viewer"), m === "apply" ? { requestId: 5, edits: [{ op: "format", at: { match: "Payment is due" }, add: [{ type: "em" }] }] } : sampleInput(m));
      f.check(r.code === "RoleForbidden", "a viewer's " + m + " answers RoleForbidden", r.describe());
    }
    f.check(done.ok, "an editor's write commits", done.describe());
    for (const role of ["participant", "editor"]) {
      const r = await b.call("migrate", ctx(d, "person", role), {});
      f.check(r.code === "RoleForbidden", "migrate by a " + role + " answers RoleForbidden", r.describe());
    }
    for (const role of ["manager", "system"]) {
      const r = await b.call("migrate", ctx(d, role === "system" ? "system" : "person", role), {});
      const hd = await doc.head();
      f.check(r.ok && r.value.migrated === false && r.value.digest === hd.digest && r.value.previousDigest === hd.digest && r.value.tx === hd.tx, "migrate by a " + role + " on a healthy document changes nothing", r.describe());
    }
    for (const role of ["viewer", "participant", "editor", "manager", "system"]) {
      for (const m of ["head", "view", "describe", "proposals", "capabilities", "verifyIntegrity"]) {
        const r = await b.call(m, ctx(d, "person", role), {});
        f.check(r.ok, "a " + role + " may " + m, r.describe());
      }
    }
    // Participants write (CanvasView makes the finer access decisions).
    await doc.w("propose", { at: { match: "Payment is due in" }, text: "Payment falls due in", reason: "Plain words" }, "agent", "participant propose", "participant");
    // Actor mapping: an agent's proposal records kind agent and the label as Word author; a grant is a person.
    const pr = (await b.call("proposals", ctx(d), { status: "pending" })).value?.proposals ?? [];
    const mine = pr.find((p: any) => p.actor?.id === ACTORS.agent.id);
    f.eq(mine && { actor: mine.actor, author: mine.author, createdAt: mine.createdAt }, { actor: { id: ACTORS.agent.id, kind: "agent", name: ACTORS.agent.label }, author: ACTORS.agent.label, createdAt: new Date(HOSTC.clock.start + (h1.tx + 2) * HOSTC.clock.step).toISOString().replace(/\.\d{3}Z$/, "Z") }, "the agent's proposal carries the mapped actor and HOST clock");
    // In review a grant may only propose (p3b §2); on a document opened in edit it writes directly.
    const g = await doc.w("propose", { at: { match: "Kingsway Distribution" }, text: "Kingsway Freight" }, "grant", "a grant's proposal");
    const gp = ((await b.call("proposals", ctx(d), { status: "pending" })).value?.proposals ?? []).find((p: any) => p.id === g.value?.proposal);
    f.eq(gp?.actor, { id: ACTORS.grant.id, kind: "person", name: ACTORS.grant.label }, "a grant's proposal is recorded as a person's");
    const e = docId("tenancy-edit");
    f.check((await b.call("open", ctx(e), { format: "docx", bytes: L1(), mode: "edit" })).ok, "a person opens Word in edit");
    const ew = await b.call("apply", ctx(e, "grant"), { requestId: 1, edits: [{ op: "format", at: { match: "Payment is due in" }, add: [{ type: "strong" }] }] });
    f.check(ew.ok, "a grant writes on an edit document", ew.describe());
    const le = (await b.call("lastEdited", ctx(e), { block: ew.value?.changes?.blocks?.[0]?.id ?? "b" })).value;
    f.check(le && le.actor?.kind === "person" && le.actor?.id === ACTORS.grant.id, "a grant actor is recorded as a person", le);
    f.check(h1.tx === h0.tx, "refused calls (stale, future, bad shapes) moved nothing", [h0, h1]);
    void c0;
    // Unknown documents: DocumentNotFound for every method but create/open/fork-onto/destroy; nothing stored.
    const before = filesWithTables(w.dir).length;
    const ghost = docId("ghost");
    for (const m of METHODS) {
      if (["create", "open", "destroy"].includes(m)) continue;
      const r = await b.call(m, ctx(ghost, "person", m === "migrate" ? "manager" : "editor"), sampleInput(m));
      f.check(r.code === "DocumentNotFound", m + " on a never-created document answers DocumentNotFound", r.describe());
    }
    // Malformed, forged, cross-tenant and refused create/open calls store nothing.
    for (const m of ["create", "open"]) {
      await b.call(m, ctx(ghost, "person", "viewer"), sampleInput(m));
      await b.call(m, { ...ctx(ghost), version: 2 }, sampleInput(m));
    }
    await b.call("open", ctx(ghost), { format: "docx", bytes: new Uint8Array([80, 75, 3, 4, 1, 2, 3]) });
    await b.call("open", ctx(ghost), { format: "markdown", bytes: new Uint8Array([0xff, 0xfe, 0x41]) });
    await b.call("open", ctx(ghost), { format: "pdf", bytes: new Uint8Array(3) });
    await w.stop();
    f.eq(filesWithTables(w.dir).length, before, "refused calls on a never-created document stored nothing (no new tables in any object)");
    const b2 = await w.start();
    const r = await b2.call("head", ctx(ghost), {});
    f.check(r.code === "DocumentNotFound", "it is still not created after a restart", r.describe());
    const imp = await b2.call("open", ctx(ghost), { format: "markdown", bytes: new Uint8Array([0xff, 0xfe, 0x41]) });
    f.check(imp.code === "ImportFailed", "invalid UTF-8 Markdown answers ImportFailed", imp.describe());
    const cr = await b2.call("create", ctx(ghost), {});
    f.check(cr.ok && cr.value.tx === 0, "the document can still be created afterwards", cr.describe());
    const other = await b2.call("create", ctx(ghost, "person", "editor", { organization: "org_other" }), {});
    f.check(other.code === "TenantMismatch", "create onto a pinned document from another tenant answers TenantMismatch (not DocumentExists)", other.describe());
    const opn = await b2.call("open", ctx(d, "person", "editor", { canvas: "cnv_other" }), sampleInput("open"));
    f.check(opn.code === "TenantMismatch", "open onto a pinned document from another tenant answers TenantMismatch", opn.describe());
  });
  return f;
}
