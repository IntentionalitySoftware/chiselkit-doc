// Prints the session summary for one runtime: node gate/session-cli.ts | bun gate/session-cli.ts
import { readFileSync } from "node:fs";
import { runSession, canon } from "./session.ts";
import * as api from "../src/index.ts";

const f = (n: string) => new Uint8Array(readFileSync(new URL("corpus/" + n, import.meta.url)));
const files = { "T1.docx": f("T1.docx"), "C2.docx": f("C2.docx"), "M2.md": f("M2.md") };
const summary = await runSession(api, files);
console.log(canon(summary));
