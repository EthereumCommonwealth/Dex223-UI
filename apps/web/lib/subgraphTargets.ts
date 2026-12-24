/**
 * Subgraphs served through The Graph's decentralized gateway, which needs an API key. The browser
 * never sees that key: it calls `/api/subgraph/<target>`, and the route adds the key server-side
 * (GRAPH_API_KEY). Subgraph Studio query URLs need no key and are still called directly.
 *
 * Only the upstream URLs live here (they are public); no secret is ever imported into client code.
 */
export const GATEWAY_SUBGRAPHS = {
  "exchange-mainnet":
    "https://gateway.thegraph.com/api/subgraphs/id/A3mMtVLVvdbpgXduav8znCv7qdvXhSeWxST27pxdx4Mm",
  "autolisting-mainnet":
    "https://gateway.thegraph.com/api/subgraphs/id/4Zk7s54TCuxMvJVWMzDax5QRsGVRTPoXmw58gKqzZGQi",
  "margin-mainnet":
    "https://gateway.thegraph.com/api/subgraphs/id/4Zk7s54TCuxMvJVWMzDax5QRsGVRTPoXmw58gKqzZGQi",
} as const;

export type GatewaySubgraph = keyof typeof GATEWAY_SUBGRAPHS;

/**
 * Our own Subgraph Studio copy of a gateway subgraph, for when the gateway has no indexer that can
 * answer. It needs no key and is limited to 3,000 queries a day. It is used only while it runs
 * `deployment`, the published build: when a new version is published, deploy that build to Studio
 * and change both lines here.
 */
export const BACKUP_SUBGRAPHS: Partial<
  Record<GatewaySubgraph, { url: string; deployment: string }>
> = {
  "exchange-mainnet": {
    url: "https://api.studio.thegraph.com/query/1760635/dex-223-v-1-mainnet/2026-12-24-v2-factory",
    deployment: "QmcxTriTTfaQEqeNEsThgH5LyhYqtSPUe6WBcpqxfWTPVm",
  },
};

/** Path of the same-origin proxy for a gateway subgraph. */
export function subgraphProxyPath(target: GatewaySubgraph): string {
  return `/api/subgraph/${target}`;
}
