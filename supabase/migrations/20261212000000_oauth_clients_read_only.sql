-- OAuth clients (the Claude connector) are read-only, enforced by Postgres.
--
-- The connector signs in through Supabase's OAuth server, which issues a normal
-- access token for the user: role `authenticated`, same `sub`, so every
-- "modify own" policy would let it write. Supabase's OAuth scopes only shape the
-- ID token; they don't limit database access. The one thing that sets these
-- tokens apart is a `client_id` claim, which a session from the app never has.
--
-- So the limit lives here rather than only in the MCP tools: a leaked connector
-- token used directly against the REST API still can't change a row.
--
-- RESTRICTIVE policies are ANDed with the existing ones. They can only take
-- access away, so the app's own sessions are unaffected.
--
-- A NEW TABLE NEEDS THESE POLICIES TOO: add it to the list in its migration.

create or replace function public.is_oauth_client()
returns boolean language sql stable
set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'client_id', '') <> '';
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'customers','invoices','estimates','line_items','receipts','transactions',
    'recurring_invoices','invoice_payments','document_emails',
    'document_folders','documents','planning_settings'
  ] loop
    execute format('drop policy if exists "oauth clients cannot insert" on public.%I', t);
    execute format('drop policy if exists "oauth clients cannot update" on public.%I', t);
    execute format('drop policy if exists "oauth clients cannot delete" on public.%I', t);
    execute format(
      'create policy "oauth clients cannot insert" on public.%I as restrictive for insert with check (not (select public.is_oauth_client()))', t);
    execute format(
      'create policy "oauth clients cannot update" on public.%I as restrictive for update using (not (select public.is_oauth_client()))', t);
    execute format(
      'create policy "oauth clients cannot delete" on public.%I as restrictive for delete using (not (select public.is_oauth_client()))', t);
  end loop;

  -- No access at all, reads included: profiles holds the inbound-email token
  -- (a credential), and profile_access decides who can see the books.
  foreach t in array array['profiles','profile_access'] loop
    execute format('drop policy if exists "no oauth clients" on public.%I', t);
    execute format(
      'create policy "no oauth clients" on public.%I as restrictive for all using (not (select public.is_oauth_client())) with check (not (select public.is_oauth_client()))', t);
  end loop;
end $$;
