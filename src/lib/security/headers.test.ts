/** The security headers configured in next.config.ts (values approved for the alpha). */
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS, securityHeaderRules } from "./headers";

describe("security headers", () => {
  it("are exactly the approved set and values", () => {
    expect(Object.fromEntries(SECURITY_HEADERS.map((h) => [h.key, h.value]))).toEqual({
      "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    });
    expect(new Set(SECURITY_HEADERS.map((h) => h.key.toLowerCase())).size).toBe(SECURITY_HEADERS.length);
  });

  it("the CSP does not restrict scripts, styles, images, fonts or connections (Next.js inline scripts, React Flow styles)", () => {
    for (const directive of ["default-src", "script-src", "style-src", "img-src", "font-src", "connect-src"]) {
      expect(CONTENT_SECURITY_POLICY).not.toContain(directive);
    }
  });

  it("sets no HSTS (left to the platform until its deployed headers are checked)", () => {
    expect(SECURITY_HEADERS.some((h) => h.key.toLowerCase() === "strict-transport-security")).toBe(false);
  });

  it("apply to every path", () => {
    expect(securityHeaderRules()).toEqual([{ source: "/:path*", headers: [...SECURITY_HEADERS] }]);
  });

  it("are wired into next.config.ts, which keeps its other settings", async () => {
    expect(typeof nextConfig.headers).toBe("function");
    expect(await nextConfig.headers!()).toEqual(securityHeaderRules());
    expect(nextConfig.turbopack?.rules?.["*.css"]).toBeTruthy();
  });
});
