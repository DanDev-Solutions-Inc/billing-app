import "server-only";

export const MCP_PATH = "/api/mcp";
const METADATA_PATH = "/.well-known/oauth-protected-resource";

/** The one OAuth client allowed to connect. Null until it's configured. */
export const mcpClientId = (): string | null =>
  process.env.MCP_OAUTH_CLIENT_ID?.trim() || null;

/** Supabase's issuer: what signs the tokens, and where clients go to sign in. */
export const authIssuer = (): string =>
  `${process.env.SUPABASE_URL!.replace(/\/$/, "")}/auth/v1`;

export const mcpUrl = (origin: string): string => `${origin}${MCP_PATH}`;

/** RFC 9728: the metadata path carries the resource's own path as a suffix. */
export const mcpMetadataUrl = (origin: string): string =>
  `${origin}${METADATA_PATH}${MCP_PATH}`;
