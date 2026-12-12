"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@lib/supabase/server";
import { getUserOrRedirect, isOwner } from "@lib/dal";

/** Disconnect an OAuth app: ends its sessions and refresh tokens. */
export const revokeConnectorAction = async (formData: FormData) => {
  const user = await getUserOrRedirect();
  if (!isOwner(user.email)) return;

  const supabase = await createClient();
  const { error } = await supabase.auth.oauth.revokeGrant({
    clientId: String(formData.get("id") ?? ""),
  });
  // Surfaced by the error boundary: a disconnect that quietly didn't happen
  // would leave access open with the owner believing it's closed.
  if (error) throw new Error(`Couldn't disconnect: ${error.message}`);
  revalidatePath("/settings");
};
