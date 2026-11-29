/** The shared judge account always starts on the demo's country, whatever country the workspace was last switched to.
 * It can still browse another one with ?country=. Everyone else follows the workspace's active country. */
export function homeCountryFor(email: string | null | undefined, judgeEmail: string | null | undefined, home: string): string | undefined {
  return email && judgeEmail && email.trim().toLowerCase() === judgeEmail.trim().toLowerCase() ? home : undefined;
}
