import { getUserAndProfile } from "@/lib/auth";
import { DEFAULT_ENTITY_COUNTRY } from "./country";
import { judgeCredentials } from "./judge-login";
import { homeCountryFor } from "./judge-home-rule";

/** The country the signed-in person starts on when it is not the workspace's active one. Undefined for everyone but the shared judge account. */
export async function judgeHome(): Promise<string | undefined> {
  const { user } = await getUserAndProfile();
  return homeCountryFor(user?.email, judgeCredentials()?.email, DEFAULT_ENTITY_COUNTRY);
}
