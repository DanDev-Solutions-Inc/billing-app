import { type NextRequest } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateMcp } from "@lib/mcp/auth";
import { mcpMetadataUrl } from "@lib/mcp/config";
import { createMcpServer } from "@lib/mcp/server";

const ERRORS = {
  401: "Sign-in required.",
  403: "This account can't use the connector.",
  503: "The connector isn't available right now.",
} as const;

const deny = (request: NextRequest, status: keyof typeof ERRORS) =>
  Response.json(
    { error: ERRORS[status] },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        // Sends the client to our metadata, which points it at the sign-in.
        ...(status === 401 && {
          "WWW-Authenticate": `Bearer resource_metadata="${mcpMetadataUrl(request.nextUrl.origin)}", scope="email"`,
        }),
      },
    },
  );

/** Remote MCP endpoint (Streamable HTTP) for the Claude connector. */
export const POST = async (request: NextRequest) => {
  const auth = await authenticateMcp(request);
  if (!auth.ok) return deny(request, auth.status);

  // Stateless: a fresh server per request, so nothing is shared between callers
  // and any function instance can answer.
  const server = createMcpServer(auth.supabase, request.nextUrl.origin);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  const response = await transport.handleRequest(request);
  response.headers.set("Cache-Control", "no-store");
  return response;
};

/* GET opens a server-push stream and DELETE ends a session. A stateless server
   has neither, and the spec's answer is 405. Signed-out callers still get the
   401, since some clients probe with GET to find the sign-in. */
const notSupported = async (request: NextRequest) => {
  const auth = await authenticateMcp(request);
  if (!auth.ok) return deny(request, auth.status);
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
};

export const GET = notSupported;
export const DELETE = notSupported;
