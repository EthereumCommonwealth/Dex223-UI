import { toHex } from "viem";

export { testKey } from "./network.fork";

type Handler = (method: string, params: unknown[], node: number) => unknown;

export const REVERT = Symbol("revert");
export const DOWN = Symbol("down");

/** An error object as a node sends it. */
export class NodeSays {
  constructor(
    readonly code: number,
    readonly message: string,
  ) {}
}

/** Replaces fetch with fake nodes, numbered in the order they appear in NODES. */
export function fakeNodes(urls: readonly string[], handler: Handler) {
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params: unknown[] };
    const result = handler(method, params, urls.indexOf(url));
    if (result === DOWN) throw new TypeError("network");
    const body =
      result === REVERT
        ? { error: { code: 3, message: "execution reverted" } }
        : result instanceof NodeSays
          ? { error: { code: result.code, message: result.message } }
          : { result };
    return { json: async () => body };
  }) as unknown as typeof fetch;
}

export const word = (n: bigint | number) => toHex(n, { size: 32 });

/** Retries wait 1.5 seconds for real nodes. Tests do not need to. */
export function skipWaits() {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => real(fn, 0)) as typeof setTimeout;
}
