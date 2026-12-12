const BASE = "http://internal.invalid";

/**
 * A post-login destination taken from the URL, reduced to a path on this site.
 *
 * `next` is attacker-controllable, and `new URL(next, origin)` happily resolves
 * "https://evil.com" or "//evil.com" to another host. Anything that isn't a
 * plain same-site path falls back.
 */
export const safeNextPath = (
  next: string | null | undefined,
  fallback = "/dashboard",
): string => {
  if (!next?.startsWith("/")) return fallback;
  try {
    const url = new URL(next, BASE);
    // "/.//evil.com" stays on BASE but normalises to a "//evil.com" path.
    if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search;
  } catch {
    return fallback;
  }
};
