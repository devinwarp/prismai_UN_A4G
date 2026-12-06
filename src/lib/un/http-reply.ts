// Reading the answer of one of our own routes from the browser. A route answers with JSON, but the hosting platform answers with a plain-text error page while a deployment is switching over or
// when a function is cut off ("An error occurred ..."): parsing that as JSON gave the person "Unexpected token 'A' ... is not valid JSON". This never throws and says what happened.
// Pure apart from the Response it is given; free of Node imports, so screens can use it.

/** The words for an answer that was not usable: the route's own message when it sent one, an error page named as such, or the fallback. */
export function failureText(status: number, text: string, fallback: string): string {
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON: a platform error page, or nothing */ }
  const own = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : null;
  if (typeof own === "string" && own.trim()) return own;
  if (parsed === null && (status >= 500 || /^\s*(an error|<!doctype|<html)/i.test(text))) return `The server returned an error page (HTTP ${status}). If a deployment has just finished, wait a minute and try again: a run on the server is not lost.`;
  return fallback;
}

/** The answer of a route: its JSON body (empty when there is none), whether it succeeded, and when it did not, a message a person can act on. */
export async function readReply<T extends object>(res: Response, fallback: string): Promise<{ ok: boolean; body: T; message: string }> {
  const text = await res.text().catch(() => "");
  let body = {} as T;
  try { const v = JSON.parse(text); if (v && typeof v === "object") body = v as T; } catch { /* see failureText */ }
  return { ok: res.ok, body, message: res.ok ? "" : failureText(res.status, text, fallback) };
}
