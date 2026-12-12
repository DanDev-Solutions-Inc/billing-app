import { headers } from "next/headers";
import { createClient } from "@lib/supabase/server";
import { mcpClientId, mcpUrl } from "@lib/mcp/config";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  ConfirmButton,
} from "@components/ui";
import { CopyField } from "@components/copy-field";
import { formatDate } from "@utils/money";
import { revokeConnectorAction } from "@app/(app)/settings/connector-actions";

/** Settings → Claude: how to connect, and what's connected now. Owner only. */
export const ClaudeConnector = async () => {
  const clientId = mcpClientId();
  if (!clientId)
    return (
      <Card>
        <CardHeader>
          <CardTitle>Connect Claude</CardTitle>
          <CardDescription>
            Not configured yet. Set <code>MCP_OAUTH_CLIENT_ID</code> to turn the
            connector on.
          </CardDescription>
        </CardHeader>
      </Card>
    );

  const headerList = await headers();
  const origin = `${headerList.get("x-forwarded-proto") ?? "https"}://${headerList.get("host")}`;
  const supabase = await createClient();
  const { data: grants, error } = await supabase.auth.oauth.listGrants();

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Connect Claude</CardTitle>
          <CardDescription>
            Claude can read your invoices, estimates, customers, transactions,
            receipts and reports. It can&apos;t change anything.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid list-decimal gap-4 pl-5 text-sm text-foreground [&>li]:min-w-0">
            <li>
              In Claude, open Settings, then Connectors, and add a custom
              connector.
            </li>
            <li>
              <p className="mb-2">Use this as the server URL:</p>
              <CopyField value={mcpUrl(origin)} />
            </li>
            <li>
              <p className="mb-2">
                In the advanced settings, use this as the OAuth client ID and
                leave the secret empty:
              </p>
              <CopyField value={clientId} />
            </li>
            <li>Choose Connect, sign in here, and allow access.</li>
          </ol>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connected</CardTitle>
        </CardHeader>
        <CardContent>
          {error ? (
            <p className="text-sm text-brand-red">
              Couldn&apos;t load connections. Reload to try again.
            </p>
          ) : !grants.length ? (
            <p className="text-sm text-muted-foreground">
              Nothing is connected.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {grants.map((g) => (
                <li
                  key={g.client.id}
                  className="flex items-center justify-between gap-4 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {g.client.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Read only, since {formatDate(g.granted_at)}
                    </p>
                  </div>
                  <ConfirmButton
                    action={revokeConnectorAction}
                    id={g.client.id}
                    title={`Disconnect ${g.client.name}?`}
                    description="It loses access to your books right away. You can connect it again later."
                    confirmLabel="Disconnect"
                    triggerLabel="Disconnect"
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
};
