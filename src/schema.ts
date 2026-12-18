import { Schema } from "prosemirror-model";

const id = { id: { default: null } };
const source = { src: { default: null }, like: { default: null }, style: { default: null }, list: { default: null }, locked: { default: null } };

/** P1 schema (p1 §3). Node and mark names follow prosemirror-markdown. */
export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { ...id, ...source } },
    heading: { group: "block", content: "inline*", defining: true, attrs: { ...id, level: { default: 1 }, ...source, inferred: { default: false } } },
    code_block: { group: "block", content: "text*", marks: "", code: true, defining: true, attrs: { ...id, language: { default: null } } },
    blockquote: { group: "block", content: "block+", attrs: { ...id } },
    horizontal_rule: { group: "block", attrs: { ...id } },
    bullet_list: { group: "block", content: "list_item+", attrs: { ...id, tight: { default: false } } },
    ordered_list: { group: "block", content: "list_item+", attrs: { ...id, start: { default: 1 }, tight: { default: false } } },
    list_item: { content: "paragraph block*", defining: true, attrs: { ...id } },
    table: { group: "block", content: "table_row+", attrs: { ...id, src: { default: null } } },
    table_row: { content: "table_cell+", attrs: { ...id } },
    table_cell: { content: "(paragraph | heading)+", attrs: { ...id } },
    opaque: { group: "block", atom: true, attrs: { ...id, kind: { default: "unknown" }, label: { default: "" }, ref: { default: null } } },
    text: { group: "inline" },
    hard_break: { group: "inline", inline: true },
    image: { group: "inline", inline: true, atom: true, attrs: { src: { default: null }, alt: { default: null }, title: { default: null }, ref: { default: null } } },
    opaque_inline: { group: "inline", inline: true, atom: true, attrs: { kind: { default: "unknown" }, label: { default: "" }, ref: { default: null } } },
  },
  marks: {
    strong: {},
    em: {},
    code: {},
    link: { attrs: { href: {}, title: { default: null } }, inclusive: false },
    underline: {},
    strike: {},
  },
});

export const TEXTBLOCKS = new Set(["paragraph", "heading", "code_block"]);
export const MARK_TYPES = new Set(["strong", "em", "code", "link", "underline", "strike"]);
