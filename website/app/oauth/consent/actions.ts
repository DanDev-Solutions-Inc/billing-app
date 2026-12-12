"use server";

import { redirect } from "next/navigation";
import { createClient } from "@lib/supabase/server";
import { getUserOrRedirect, isOwner } from "@lib/dal";
import { mcpClientId } from "@lib/mcp/config";

const FAILED = "/oauth/consent?error=failed";

/** Approve or deny, depending on which button submitted the form. */
export const decideAuthorization = async (formData: FormData) => {
  const user = await getUserOrRedirect();
  if (!isOwner(user.email)) redirect(FAILED);

  const id = String(formData.get("authorization_id") ?? "");
  const supabase = await createClient();

  // Re-checked here: a Server Action is directly POST-reachable, so what the
  // page verified before showing the button proves nothing.
  const { data: details } =
    await supabase.auth.oauth.getAuthorizationDetails(id);
  if (!details) redirect(FAILED);
  if (!("authorization_id" in details)) redirect(details.redirect_url);
  if (details.client.id !== mcpClientId()) redirect(FAILED);

  const options = { skipBrowserRedirect: true };
  const { data } =
    formData.get("decision") === "approve"
      ? await supabase.auth.oauth.approveAuthorization(id, options)
      : await supabase.auth.oauth.denyAuthorization(id, options);
  redirect(data?.redirect_url ?? FAILED);
};
