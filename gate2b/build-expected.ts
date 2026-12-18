// Computes gate2b/expected.json from the frozen gate2 corpus and gate2b/fixtures.json, independently
// of the candidate (gate/lib.ts, gate2/lib2.ts, gate2b/lib2b.ts and docxkeun's resolver).
//   node gate2b/build-expected.ts
import { readFileSync, writeFileSync } from "node:fs";
import { resolveWithDocxkeun } from "../gate/lib.ts";
import { escapeAttrGt, paragraphs, part, rejectChars } from "../gate2/lib2.ts";
import { lockBounds, markOf } from "./lib2b.ts";

const dir = new URL("./", import.meta.url);
const fixtures = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files;
const manifest = JSON.parse(readFileSync(new URL("../gate2/corpus/manifest.json", dir), "utf8")).files as any[];
const problems: string[] = [];
type Views = { accept: string[]; reject: string[] };
const viewsOf = (bytes: Uint8Array): Views => { const ps = paragraphs(escapeAttrGt(part(bytes, "word/document.xml"))); return { accept: ps.map((p) => p.accept), reject: ps.map((p) => p.reject) }; };
const occurrences = (v: Views, s: string) => { const hits: number[] = []; v.reject.forEach((t, i) => { for (let k = 0; k < t.split(s).length - 1; k++) hits.push(i); }); return hits; };
function locate(v: Views, s: string, nth: number | undefined, label: string, merged = false): number | null {
  const hits = occurrences(v, s);
  if (nth === undefined ? hits.length !== 1 : nth >= hits.length) { problems.push(label + ": " + JSON.stringify(s) + " occurs " + hits.length + " times in the accepted text"); return null; }
  const i = hits[nth ?? 0];
  if (v.reject[i].split(s).length !== 2 || (merged ? v.accept[i].split(s).length < 2 : v.accept[i].split(s).length !== 2)) { problems.push(label + ": " + JSON.stringify(s) + " is not once in both views of paragraph " + i); return null; }
  return i;
}
const rep = (v: Views, i: number, a: string, b: string, both: boolean): Views => ({ accept: v.accept.map((t, j) => (j === i ? t.replace(a, b) : t)), reject: v.reject.map((t, j) => (j === i && both ? t.replace(a, b) : t)) });

const out: Record<string, any> = { locks: {}, files: {} };
for (const m of manifest) out.locks[m.id] = lockBounds(part(new Uint8Array(readFileSync(new URL("../gate2/corpus/" + m.file, dir))), "word/document.xml"));
for (const [id, f] of Object.entries<any>(fixtures)) {
  const m = manifest.find((x) => x.id === id);
  const src = new Uint8Array(readFileSync(new URL("../gate2/corpus/" + m.file, dir)));
  const ps = paragraphs(part(src, "word/document.xml"));
  const v0 = viewsOf(src);
  const d = locate(v0, f.direct[0], f.nth?.direct, id + " direct"), p = locate(v0, f.propose[0], f.nth?.propose, id + " propose");
  if (d === null || p === null) continue;
  for (const [k, i] of [["direct", d], ["propose", p]] as const) {
    const mk = markOf(ps[i].xml);
    if (!mk || (mk.kind !== "ins" && mk.kind !== "del")) problems.push(id + " " + k + ": paragraph " + i + " has no tracked paragraph mark");
    const cs = rejectChars(ps[i].xml), at = cs.map((c) => c.c).join("").indexOf(f[k][0]);
    if (cs.slice(at, at + f[k][0].length).some((c) => c.del || c.ins)) problems.push(id + " " + k + ": literal overlaps a pending revision");
  }
  const markPara = ps.findIndex((x) => markOf(x.xml)?.id === f.mark);
  if (markPara !== d && markPara !== p) problems.push(id + ": mark " + f.mark + " is not on a target paragraph");
  const pcs = rejectChars(ps[p].xml);
  const afterDirect = rep(v0, d, f.direct[0], f.direct[1], true);
  const A = rep(afterDirect, p, f.propose[0], f.propose[1], false);
  const e: any = {
    file: m.file, mark: { id: f.mark, paragraph: markPara, xml: markOf(ps[markPara].xml)!.xml },
    A: { direct: d, propose: p, targets: [...new Set([d, p])].sort((x, y) => x - y), rPr: pcs[pcs.map((c) => c.c).join("").indexOf(f.propose[0])].rPr, views: A,
      acceptOurs: { accept: A.accept, reject: rep(afterDirect, p, f.propose[0], f.propose[1], true).reject }, rejectOurs: afterDirect },
    markDecided: {},
  };
  // The mark revision decided by the independent resolver on the source; Doc's edits applied on top.
  for (const decision of ["accept", "reject"] as const) {
    const rv = viewsOf(await resolveWithDocxkeun(src, decision, { ids: [f.mark] }));
    // A merged paragraph may repeat a literal in its accept view (the right part); replace() takes the first, Doc's.
    const di = locate(rv, f.direct[0], undefined, id + " mark " + decision + " direct", true), pi = locate(rv, f.propose[0], undefined, id + " mark " + decision + " propose", true);
    if (di === null || pi === null) continue;
    const withDirect = rep(rv, di, f.direct[0], f.direct[1], true);
    const pj = withDirect.reject.findIndex((t) => t.includes(f.propose[0]));
    e.markDecided[decision] = { views: rep(withDirect, pj, f.propose[0], f.propose[1], false), oursAccepted: rep(withDirect, pj, f.propose[0], f.propose[1], true), paragraphs: rv.accept.length };
  }
  // Accepting a deleted mark or rejecting an inserted one joins the paragraph with the next.
  const joins = e.mark.xml.startsWith("<w:del") ? "accept" : "reject";
  e.mark.joins = joins;
  if (e.markDecided[joins] && e.markDecided[joins].paragraphs !== v0.accept.length - 1) problems.push(id + ": " + joins + "ing mark " + f.mark + " did not join two paragraphs in the resolver");
  const other = joins === "accept" ? "reject" : "accept";
  if (e.markDecided[other] && e.markDecided[other].paragraphs !== v0.accept.length) problems.push(id + ": " + other + "ing mark " + f.mark + " changed paragraph structure in the resolver");
  // Second save, on A's views.
  let v = A;
  const targets = new Set<number>();
  e.C = {};
  for (const kind of ["direct", "propose"] as const) {
    const s = f.second[kind];
    const i = locate(v, s[0], f.nth?.["second." + kind], id + " second " + kind);
    if (i === null) continue;
    if (!markOf(ps[i].xml)) problems.push(id + " second " + kind + ": paragraph " + i + " has no tracked paragraph mark");
    targets.add(i);
    e.C[kind] = i;
    v = rep(v, i, s[0], s[1], kind === "direct");
  }
  e.C.targets = [...targets].sort((x, y) => x - y);
  e.C.views = v;
  out.files[id] = e;
}
if (problems.length) { console.log("PROBLEMS\n  " + problems.join("\n  ")); process.exit(1); }
writeFileSync(new URL("expected.json", dir), JSON.stringify({ about: "Expected outcomes for the P2b gate, computed by gate2b/build-expected.ts from the frozen gate2 corpus and gate2b/fixtures.json (independent reader + docxkeun resolver). Never edited to fit a candidate.", ...out }, null, 1) + "\n");
console.log("expected.json: " + Object.keys(out.files).length + " files; lock bounds for " + Object.keys(out.locks).length);
for (const id of ["U02", "U06", "K4", "U13", "U14"]) console.log("  " + id + " " + JSON.stringify(out.locks[id]));
