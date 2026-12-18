// P3 probe (docs/contracts/p3.md §11): imports the production module in a service of its own (no
// bindings, no socket) and reports its exports and the RPC-reachable methods of `Docs` and
// `DocumentObject` along their runtime prototype chains, for the release check's allow-list.
import * as production from "./doc.mjs";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

function methods(cls, stop) {
  const names = new Set();
  for (let proto = cls?.prototype; proto && proto !== stop?.prototype && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === "constructor") continue;
      const d = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof d.value === "function" || d.get || d.set) names.add(name);
    }
  }
  return [...names].sort();
}

export default {
  async fetch() {
    const { Docs, DocumentObject } = production;
    return Response.json({
      exports: Object.keys(production).sort(),
      defaultFetch: typeof production.default?.fetch,
      defaultKeys: production.default && typeof production.default === "object" ? Object.keys(production.default).sort() : null,
      docsIsEntrypoint: typeof Docs === "function" && Docs.prototype instanceof WorkerEntrypoint,
      objectIsDurableObject: typeof DocumentObject === "function" && DocumentObject.prototype instanceof DurableObject,
      docsMethods: methods(Docs, WorkerEntrypoint),
      objectMethods: methods(DocumentObject, DurableObject),
    });
  },
};
