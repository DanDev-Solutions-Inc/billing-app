import { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@lib/supabase/server";
import { getUserOrRedirect, isOwner } from "@lib/dal";
import { mcpClientId } from "@lib/mcp/config";
import AuthLayout from "@app/(auth)/layout";
import { Button } from "@components/ui";
import { decideAuthorization } from "./actions";

export const metadata: Metadata = {
  title: "Connect Claude",
  robots: { index: false },
};

const Problem = ({ children }: { children: React.ReactNode }) => (
  <AuthLayout>
    <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
      Can&apos;t connect
    </h1>
    <p className="mt-2 text-sm text-muted-foreground">{children}</p>
  </AuthLayout>
);

/**
 * Where Supabase's OAuth server sends the owner to approve the Claude connector.
 * The proxy brings a signed-out visitor back here after login.
 */
const ConsentPage = async ({
  searchParams,
}: {
  searchParams: Promise<{ authorization_id?: string }>;
}) => {
  const { authorization_id: id } = await searchParams;
  const user = await getUserOrRedirect();

  if (!isOwner(user.email))
    return (
      <Problem>
        Only the account owner can connect Claude. You&apos;re signed in as{" "}
        {user.email}.
      </Problem>
    );

  const supabase = await createClient();
  const { data: details } = id
    ? await supabase.auth.oauth.getAuthorizationDetails(id)
    : { data: null };
  if (!details)
    return (
      <Problem>
        This request is invalid or has expired. Start again from Claude.
      </Problem>
    );

  // Already approved earlier: Supabase returns the way back, with no question.
  if (!("authorization_id" in details)) redirect(details.redirect_url);

  if (details.client.id !== mcpClientId())
    return <Problem>This app isn&apos;t allowed to connect.</Problem>;

  return (
    <AuthLayout>
      <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
        Connect {details.client.name}?
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Signed in as {user.email}
      </p>

      <ul className="mt-5 grid list-disc gap-2 pl-5 text-sm text-foreground">
        <li>
          It can read your invoices, estimates, customers, transactions,
          receipts and reports.
        </li>
        <li>It can&apos;t create, change, send or delete anything.</li>
        <li>You can disconnect it any time in Settings.</li>
      </ul>

      <p className="mt-5 text-xs text-muted-foreground">
        You&apos;ll go back to {new URL(details.redirect_uri).host}. Only allow
        this if you just started connecting from Claude yourself.
      </p>

      <form action={decideAuthorization} className="mt-6 grid gap-3">
        <input type="hidden" name="authorization_id" value={id} />
        <Button type="submit" name="decision" value="approve">
          Allow read access
        </Button>
        <Button type="submit" name="decision" value="deny" variant="secondary">
          Cancel
        </Button>
      </form>
    </AuthLayout>
  );
};

export default ConsentPage;
