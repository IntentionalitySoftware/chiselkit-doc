// Computes gate2/expected.json from the frozen corpus and gate2/fixtures.json. Independent of the
// candidate: uses only gate/lib.ts, gate2/lib2.ts and docxkeun's revision resolver.
//   node gate2/build-expected.ts
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex, resolveWithDocxkeun } from "../gate/lib.ts";
import { annotationIds, census, hasNonTextRevisions, paragraphs, part, rejectChars, relTypes } from "./lib2.ts";

const dir = new URL("./", import.meta.url);
const fixtures = JSON.parse(readFileSync(new URL("fixtures.json", dir), "utf8")).files;
const manifest = JSON.parse(readFileSync(new URL("corpus/manifest.json", dir), "utf8")).files;
const problems: string[] = [];
const out: Record<string, any> = {};

type Views = { accept: string[]; reject: string[] };
function locate(xml: string, views: Views, old: string, label: string, nth: number | undefined) {
  const hits: number[] = [];
  views.reject.forEach((t, i) => { let k = t.indexOf(old); while (k >= 0) { hits.push(i); k = t.indexOf(old, k + 1); } });
  if (nth === undefined ? hits.length !== 1 : nth >= hits.length) { problems.push(label + ": " + JSON.stringify(old) + " occurs " + hits.length + " times in the accepted text"); return null; }
  const i = hits[nth ?? 0];
  if (views.reject[i].split(old).length !== 2) problems.push(label + ": " + JSON.stringify(old) + " is not once in paragraph " + i);
  if (views.accept[i].split(old).length !== 2) problems.push(label + ": " + JSON.stringify(old) + " is not once in the accept-all view of paragraph " + i);
  const p = paragraphs(xml)[i];
  const cs = rejectChars(p.xml);
  const k = cs.map((c) => c.c).join("").indexOf(old);
  if (k < 0) { problems.push(label + ": projection mismatch"); return null; }
  if (cs.slice(k, k + old.length).some((c) => c.del)) problems.push(label + ": " + JSON.stringify(old) + " overlaps a pending deletion");
  return { paragraph: i, nth: nth ?? 0, rPr: cs[k].rPr, paragraphRPr: [...new Set(cs.map((c) => c.rPr))].sort() };
}
const replace = (v: Views, i: number, old: string, neu: string, both: boolean): Views => ({
  accept: v.accept.map((t, j) => (j === i ? t.replace(old, neu) : t)),
  reject: v.reject.map((t, j) => (j === i && both ? t.replace(old, neu) : t)),
});

for (const m of manifest) {
  const id = m.id as string;
  const bytes = new Uint8Array(readFileSync(new URL("corpus/" + m.file, dir)));
  if (hex(sha256(bytes)) !== m.sha256) problems.push(id + ": hash differs from manifest");
  const xml = part(bytes, "word/document.xml");
  const ps = paragraphs(xml);
  const v0: Views = { accept: ps.map((p) => p.accept), reject: ps.map((p) => p.reject) };
  const names = new Set((await import("../gate/lib.ts")).zipEntries(bytes).map((e) => e.name));
  const commentsXml = names.has("word/comments.xml") ? part(bytes, "word/comments.xml") : "";
  const e: any = {
    file: m.file, paragraphs: ps.length, census: census(xml), nonTextRevisions: hasNonTextRevisions(xml),
    comments: { count: (commentsXml.match(/<w:comment\b/g) ?? []).length, anchors: annotationIds(xml).commentRef.length },
    notes: { footnotes: annotationIds(xml).footnote.length, endnotes: annotationIds(xml).endnote.length },
    relTypes: relTypes(bytes), views: v0,
  };
  const f = fixtures[id];
  if (!f) { problems.push(id + ": no fixture"); continue; }
  // A: direct edit + proposal, tracked export.
  const d = locate(xml, v0, f.direct[0], id + " direct", f.nth?.direct);
  const p = locate(xml, v0, f.propose[0], id + " propose", f.nth?.propose);
  if (d && p) {
    if (d.paragraph === p.paragraph && v0.reject[d.paragraph].indexOf(f.direct[0]) < v0.reject[d.paragraph].indexOf(f.propose[0]) + f.propose[0].length && v0.reject[d.paragraph].indexOf(f.propose[0]) < v0.reject[d.paragraph].indexOf(f.direct[0]) + f.direct[0].length) problems.push(id + ": direct and proposal overlap");
    const afterDirect = replace(v0, d.paragraph, f.direct[0], f.direct[1], true);
    const a = replace(afterDirect, p.paragraph, f.propose[0], f.propose[1], false);
    e.A = { direct: d, propose: p, targets: [...new Set([d.paragraph, p.paragraph])].sort((x, y) => x - y), views: a, rejectedOursAccept: afterDirect.accept, acceptedOnlyOurs: afterDirect.reject.map((t, i) => (i === p.paragraph ? t.replace(f.propose[0], f.propose[1]) : t)), rejectedOurs: afterDirect.reject };
    // C: second save from A's export.
    if (f.second) {
      let v = a;
      const targets = new Set<number>();
      const sec: any = {};
      for (const kind of ["direct", "propose"] as const) {
        const s = f.second[kind];
        if (!s) continue;
        const hits: number[] = [];
        v.reject.forEach((t, i) => { for (let k = 0; k < t.split(s[0]).length - 1; k++) hits.push(i); });
        const nth = f.nth?.["second." + kind];
        const i = hits[nth ?? 0];
        if ((nth === undefined ? hits.length !== 1 : nth >= hits.length) || v.reject[i].split(s[0]).length !== 2 || v.accept[i].split(s[0]).length !== 2) { problems.push(id + " second " + kind + ": " + JSON.stringify(s[0]) + " not unique after the first save"); continue; }
        targets.add(i);
        sec[kind] = { paragraph: i, nth: nth ?? 0 };
        v = replace(v, i, s[0], s[1], kind === "direct");
      }
      e.C = { ...sec, targets: [...targets].sort((x, y) => x - y), views: v };
    }
  }
  // B: decisions on imported revisions, resolved independently by docxkeun.
  if (f.decide) {
    let b: Uint8Array = bytes;
    for (const dcs of f.decide) b = await resolveWithDocxkeun(b, dcs.decision, { ids: dcs.ids });
    const rx = part(b, "word/document.xml");
    const rp = paragraphs(rx);
    e.B = { views: { accept: rp.map((x) => x.accept), reject: rp.map((x) => x.reject) }, decided: f.decide.flatMap((x: any) => x.ids) };
    for (const dcs of f.decide) for (const rid of dcs.ids) if (!new RegExp('<w:(ins|del)\\b[^>]*\\sw:id="' + rid + '"').test(xml)) problems.push(id + ": no revision " + rid);
  }
  // D: one inserted paragraph.
  if (f.structure) {
    const hits = v0.reject.map((t, i) => (t.includes(f.structure.after) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) problems.push(id + ": structure anchor not unique");
    else e.D = { after: hits[0], text: f.structure.text };
  }
  out[id] = e;
}
if (problems.length) { console.log("PROBLEMS\n  " + problems.join("\n  ")); process.exit(1); }
writeFileSync(new URL("expected.json", dir), JSON.stringify({ about: "Expected outcomes for the P2 gate, computed by gate2/build-expected.ts from the frozen corpus and fixtures (independent reader + docxkeun resolver). Never edited to fit a candidate.", files: out }, null, 1) + "\n");
console.log("expected.json: " + Object.keys(out).length + " files");
