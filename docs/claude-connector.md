# Claude connector

Lets Claude answer questions about the books through a remote MCP server at
`https://billing.dandev.solutions/api/mcp`. Read-only, account owner only.

## How access is limited

1. **Sign-in.** Supabase's OAuth 2.1 server (PKCE). The owner signs in and
   approves on `/oauth/consent`. No API keys or passwords are shared.
2. **One client.** Dynamic client registration is off. Only the client in
   `MCP_OAUTH_CLIENT_ID` is accepted, and it can only redirect to Claude.
3. **Owner only.** `/api/mcp` verifies the token, the client, that the session
   is still live, and that the user is the owner, on every request.
4. **Read-only in Postgres.** Any token with a `client_id` claim is blocked from
   writing by restrictive RLS policies
   (`20261212000000_oauth_clients_read_only.sql`). **New tables must be added to
   those policies.** The service-role key is never used here.

Disconnect under Settings → Claude. `/api/mcp` refuses the token immediately;
used directly against Supabase's REST API it could still read until it expires
(up to an hour).

## One-time setup

1. Apply the migration **before** turning the OAuth server on.
2. Supabase → Authentication → OAuth Server: enable it, set the authorization
   path to `/oauth/consent`, leave dynamic registration off.
3. Supabase → Authentication → OAuth Apps: add a **public** client named
   "Claude" with redirect URIs `https://claude.ai/api/mcp/auth_callback` and
   `https://claude.com/api/mcp/auth_callback`.
4. Set `MCP_OAUTH_CLIENT_ID` to its client ID in Vercel (Production), and deploy.
5. Follow Settings → Claude in the app.

## Code

- `app/api/mcp/route.ts`: the endpoint. `lib/mcp/auth.ts`: token checks.
- `lib/mcp/server.ts`: the tools. `services/mcp/queries.ts`: their queries.
