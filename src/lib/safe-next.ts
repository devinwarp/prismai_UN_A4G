/** Where to send a person after sign-in: only a path on this site. `//evil.com`, `/\evil.com`, `https://evil.com` and anything with a control character fall back to the default. */
export function safeNext(next: string | null | undefined, fallback = "/admin/federal"): string {
  return next && /^\/(?![/\\])/.test(next) && !/[\u0000-\u001f]/.test(next) ? next : fallback;
}
