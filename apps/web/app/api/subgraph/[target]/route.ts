import { proxySubgraph } from "@/lib/server/subgraphProxy";

// Keyed The Graph gateway queries. The key (GRAPH_API_KEY) is server-only and never reaches the browser.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Room for a gateway that hangs (15 s) and then the backup (4 s check, 8 s query).
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ target: string }> }) {
  const { target } = await params;
  return proxySubgraph(target, request);
}
