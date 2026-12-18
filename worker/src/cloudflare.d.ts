// The part of the Workers runtime API this Worker uses (cloudflare:workers).
declare module "cloudflare:workers" {
  export abstract class WorkerEntrypoint<Env = unknown> {
    protected ctx: { waitUntil(p: Promise<unknown>): void };
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }
  export abstract class DurableObject<Env = unknown> {
    protected ctx: {
      storage: {
        sql: { exec(query: string, ...bindings: unknown[]): { toArray(): any[]; one(): any } };
        transactionSync<T>(f: () => T): T;
        sync(): Promise<void>;
        deleteAll(): Promise<void>;
      };
      abort(reason?: string): void;
      blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T>;
    };
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }
}
