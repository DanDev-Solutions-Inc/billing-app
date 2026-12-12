import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { Database } from "@typings/Supabase";

// Public paths reachable without a session. /reset-password is deliberately
// NOT here: the recovery link signs the user in first, so it must stay
// protected — a public route would bounce the now-"logged-in" user to the
// dashboard before they can set a new password.
const PUBLIC_PREFIXES = ["/login", "/signup", "/forgot-password", "/auth"];
// Route handlers that must run without a UI session (server-to-server).
const OPEN_API_PREFIXES = ["/api/inbound", "/api/cron", "/api/webhooks"];
// The Claude connector. /api/mcp checks its own bearer token (lib/mcp/auth.ts)
// and has to answer 401, not a redirect, for the client to find the sign-in.
const MCP_PREFIXES = ["/api/mcp", "/.well-known/oauth-protected-resource"];

/**
 * Refreshes the Supabase session cookies on every request and performs an
 * OPTIMISTIC auth redirect. Real authorization lives in the DAL + Postgres RLS.
 *
 * Important (Supabase SSR contract): do not run logic between createServerClient
 * and getUser(), or token refresh breaks.
 */
export const updateSession = async (request: NextRequest) => {
  // No browser session is involved, so skip the cookie refresh entirely.
  if (MCP_PREFIXES.some((p) => request.nextUrl.pathname.startsWith(p)))
    return NextResponse.next({ request });

  // Resilience: an OAuth `code` that landed on the site root (e.g. a Supabase
  // redirect URL not yet allow-listed, so it fell back to the Site URL) is
  // forwarded to the callback, which exchanges it for a session. Only the root
  // is intercepted, so /auth/callback and /wave/auth keep their own `code`.
  if (
    request.nextUrl.pathname === "/" &&
    request.nextUrl.searchParams.has("code")
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/callback";
    return NextResponse.redirect(url);
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic =
    PUBLIC_PREFIXES.some((p) => pathname.startsWith(p)) ||
    OPEN_API_PREFIXES.some((p) => pathname.startsWith(p));

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    // Connecting Claude starts on the consent page, often signed out. Come back
    // to it after login, or the authorization_id is lost and so is the attempt.
    if (pathname === "/oauth/consent") {
      const next = pathname + request.nextUrl.search;
      url.search = "";
      url.searchParams.set("next", next);
    }
    return NextResponse.redirect(url);
  }

  // If logged in and visiting an auth page, send them to the dashboard.
  // /auth/confirm (verifies a link) and /auth/leave (signs out) are exempt —
  // both need to run for a user who still has a session.
  if (
    user &&
    PUBLIC_PREFIXES.some((p) => pathname.startsWith(p)) &&
    pathname !== "/auth/confirm" &&
    pathname !== "/auth/leave"
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  // Must return supabaseResponse so refreshed cookies propagate.
  return supabaseResponse;
};
