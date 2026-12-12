import "server-only";
import { createClient, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { Database } from "@typings/Supabase";
import { SupabaseClient } from "@typings/SupabaseClient";
import { isOwner } from "@lib/dal";
import { authIssuer, mcpClientId } from "@lib/mcp/config";

type McpAuth =
  | { ok: true; supabase: SupabaseClient }
  | { ok: false; status: 401 | 403 | 503 };

const NO_SESSION = { persistSession: false, autoRefreshToken: false };

/**
 * Authenticate an MCP request and return a database client acting as that user.
 *
 * The client carries the caller's own token and the publishable key, never the
 * service role, so RLS scopes every query and the oauth_clients_read_only
 * migration blocks writes.
 */
export const authenticateMcp = async (request: Request): Promise<McpAuth> => {
  const clientId = mcpClientId();
  if (!clientId) return { ok: false, status: 503 };

  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return { ok: false, status: 401 };

  const verifier = createClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    { auth: NO_SESSION },
  );

  try {
    // Signature and expiry first, locally: junk never costs an auth round trip.
    const { data, error } = await verifier.auth.getClaims(token);
    if (isAuthRetryableFetchError(error)) return { ok: false, status: 503 };
    const claims = data?.claims;
    /* Supabase stamps every token with the same audience, so `aud` can't tell a
       connector token from one minted for anything else. client_id can: only
       the registered client's tokens pass, not browser sessions. */
    if (
      error ||
      claims?.iss !== authIssuer() ||
      claims.role !== "authenticated" ||
      claims.client_id !== clientId
    )
      return { ok: false, status: 401 };

    /* Then ask Supabase whether the session still exists. A JWT stays valid for
       up to an hour after it's revoked; this makes Disconnect immediate. */
    const { data: live, error: liveError } = await verifier.auth.getUser(token);
    if (isAuthRetryableFetchError(liveError)) return { ok: false, status: 503 };
    if (liveError || !live.user) return { ok: false, status: 401 };
    if (!isOwner(live.user.email)) return { ok: false, status: 403 };
  } catch {
    // getClaims throws on malformed input rather than returning an error.
    return { ok: false, status: 401 };
  }

  return {
    ok: true,
    supabase: createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_ANON_KEY!,
      { auth: NO_SESSION, accessToken: async () => token },
    ),
  };
};
