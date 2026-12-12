import { type NextRequest } from "next/server";
import { authIssuer, MCP_PATH, mcpUrl } from "@lib/mcp/config";

/**
 * OAuth protected-resource metadata (RFC 9728). Tells an MCP client which server
 * signs people in. Public by design: it holds only URLs.
 *
 * Answers at the bare path and with the /api/mcp suffix; clients try both.
 */
export const GET = async (
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) => {
  const { path } = await params;
  if (path && `/${path.join("/")}` !== MCP_PATH)
    return new Response(null, { status: 404 });

  return Response.json({
    resource: mcpUrl(request.nextUrl.origin),
    authorization_servers: [authIssuer()],
    scopes_supported: ["email"],
    bearer_methods_supported: ["header"],
    resource_name: "DanDev Billing",
  });
};
