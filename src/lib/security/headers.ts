/**
 * HTTP security headers sent with every application response (configured in
 * next.config.ts). Pure, so the exact values are unit tested.
 *
 * Deliberately limited: the Content-Security-Policy below only restricts
 * framing, <base>, plugins and form targets. It does NOT restrict scripts,
 * styles or connections, so it is not comprehensive protection against
 * cross-site scripting (that would need per-request nonces for the inline
 * scripts Next.js emits). HSTS is not set here: HTTPS is enforced by the
 * hosting platform, whose deployed response headers are checked first.
 */

export type HeaderEntry = { key: string; value: string };

export const CONTENT_SECURITY_POLICY = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

export const SECURITY_HEADERS: readonly HeaderEntry[] = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

/** next.config.ts `headers()` entries: every path, including pages, Server Actions and static files. */
export function securityHeaderRules(): { source: string; headers: HeaderEntry[] }[] {
  return [{ source: "/:path*", headers: SECURITY_HEADERS.map((h) => ({ ...h })) }];
}
