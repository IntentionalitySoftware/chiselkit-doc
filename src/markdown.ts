import MarkdownIt from "markdown-it";
import { MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer, type MarkdownSerializerState } from "prosemirror-markdown";
import type { Node } from "prosemirror-model";
import { refuse } from "./errors.ts";
import { LIMITS } from "./limits.ts";
import { schema } from "./schema.ts";

const tokens = defaultMarkdownParser.tokens;
const firstLine = (s: string) => s.trim().split("\n")[0].slice(0, 80);
const parser = new MarkdownParser(schema, MarkdownIt("commonmark", { html: true }), {
  ...tokens,
  ordered_list: { block: "ordered_list", getAttrs: (tok, toks, i) => ({ start: +(tok.attrGet("start") ?? 1) || 1, tight: (tokens.bullet_list.getAttrs as any)(tok, toks, i).tight }) },
  code_block: { block: "code_block", noCloseToken: true },
  fence: { block: "code_block", getAttrs: (tok) => ({ language: tok.info ? tok.info.trim() : null }), noCloseToken: true },
  html_block: { "node": "opaque", getAttrs: (tok) => ({ kind: "html", label: firstLine(tok.content), ref: tok.content }) },
  html_inline: { "node": "opaque_inline", getAttrs: (tok) => ({ kind: "html", label: tok.content.slice(0, 80), ref: tok.content }) },
});

/** Parse CommonMark into the P1 schema, giving every block an ID in document order. */
export function parseMarkdown(text: string, alloc: () => string): Node {
  let doc: Node;
  try {
    doc = parser.parse(text);
  } catch (e) {
    return refuse("ImportFailed", "Markdown could not be parsed: " + (e instanceof Error ? e.message : String(e)));
  }
  let count = 0;
  const withIds = (n: Node): Node => {
    if (n.isInline) return n;
    const kids: Node[] = [];
    n.forEach((c) => kids.push(withIds(c)));
    if (n.type.name === "doc") return n.type.create(n.attrs, kids);
    if (++count > LIMITS.maxBlocks) refuse("ImportTooLarge", "too many blocks", { limit: "maxBlocks", max: LIMITS.maxBlocks });
    return n.type.create({ ...n.attrs, id: alloc() }, n.isTextblock ? n.content : kids, n.marks);
  };
  const out = withIds(doc);
  if (!out.childCount) return schema.nodes.doc.create(null, [schema.nodes.paragraph.create({ id: alloc() })]);
  return out;
}

type Omitted = { kind: string; count: number };
const base = defaultMarkdownSerializer.nodes;
const baseMarks = defaultMarkdownSerializer.marks;
/** An inferred DOCX heading is bold because it is a heading; Markdown says that with `#`. */
function withoutStrong(nd: Node): Node {
  const kids: Node[] = [];
  nd.forEach((c) => kids.push(c.isText ? schema.text(c.text!, c.marks.filter((m) => m.type.name !== "strong")) : c));
  return nd.type.create(nd.attrs, kids);
}
const blank = { open: "", close: "", mixable: true, expelEnclosingWhitespace: true };

/** CommonMark for the accepted content; what has no CommonMark form is listed in `omitted`. */
export function serializeMarkdown(doc: Node): { markdown: string; omitted: Omitted[] } {
  const counts = new Map<string, number>();
  const omit = (kind: string) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  doc.descendants((n) => {
    if (n.type.name === "table") omit("table");
    else if (n.type.name === "opaque" && n.attrs.kind !== "html") omit("opaque");
    else if (n.type.name === "opaque_inline" && n.attrs.kind !== "html") omit("opaque");
    else if (n.type.name === "image" && (n.attrs.ref !== null || typeof n.attrs.src !== "string" || !/^[a-z][a-z0-9+.-]*:/i.test(n.attrs.src))) omit("image");
    for (const m of n.marks) if (m.type.name === "underline" || m.type.name === "strike") omit(m.type.name);
    return true;
  });
  const serializer = new MarkdownSerializer({
    ...base,
    code_block(state: MarkdownSerializerState, nd: Node) {
      const backticks = nd.textContent.match(/`{3,}/gm);
      const fence = backticks ? backticks.sort().slice(-1)[0] + "`" : "```";
      state.write(fence + (nd.attrs.language ?? "") + "\n");
      state.text(nd.textContent, false);
      state.write("\n");
      state.write(fence);
      state.closeBlock(nd);
    },
    heading(state: MarkdownSerializerState, nd: Node, parent: Node, index: number) {
      (base.heading as any)(state, nd.attrs.inferred ? withoutStrong(nd) : nd, parent, index);
    },
    ordered_list(state: MarkdownSerializerState, nd: Node) {
      const start = nd.attrs.start ?? 1;
      const maxW = String(start + nd.childCount - 1).length;
      const space = state.repeat(" ", maxW + 2);
      state.renderList(nd, space, (i: number) => { const s = String(start + i); return state.repeat(" ", maxW - s.length) + s + ". "; });
    },
    image(state: MarkdownSerializerState, nd: Node, parent: Node, index: number) {
      if (nd.attrs.ref !== null || typeof nd.attrs.src !== "string") return;
      (base.image as any)(state, nd, parent, index);
    },
    opaque(state: MarkdownSerializerState, nd: Node) {
      if (nd.attrs.kind !== "html") return;
      state.write(String(nd.attrs.ref).replace(/\n+$/, ""));
      state.closeBlock(nd);
    },
    opaque_inline(state: MarkdownSerializerState, nd: Node) {
      if (nd.attrs.kind === "html") state.write(String(nd.attrs.ref));
    },
    table(state: MarkdownSerializerState, nd: Node) {
      nd.forEach((row) => row.forEach((cell) => state.renderContent(cell)));
    },
    table_row() {},
    table_cell() {},
  }, { ...baseMarks, underline: blank, strike: blank });
  const markdown = serializer.serialize(doc, { tightLists: false });
  const order = ["table", "image", "opaque", "underline", "strike"];
  const omitted = order.filter((k) => counts.has(k)).map((kind) => ({ kind, count: counts.get(kind)! }));
  return { markdown: markdown.endsWith("\n") || !markdown ? markdown : markdown + "\n", omitted };
}
