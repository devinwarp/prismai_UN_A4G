import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { emailLocal, isCountryTemporary, isTemporaryEmail, NAME_BANKS, planCountryPeople, TITLES, type PlannedPerson, type TrancheInput } from "../src/lib/un/country-roster.ts";
import { credentialsCsv, credentialsFileName, withPasswords } from "../src/lib/un/credentials-csv.ts";
import { mailConfigured, sendMail } from "../src/lib/mail.ts";
import { HUMAN_DECISIONS } from "../src/lib/un/raci.ts";

const ucs = [
  { id: "uc-1", ext_id: "SG-UC1", entity: "Marina Bay Licensing Authority (synthetic)", title: "Licensing" },
  { id: "uc-2", ext_id: "SG-UC2", entity: "Marina Bay Licensing Authority (synthetic)", title: "Permits" },
];
const input = (over: Partial<TrancheInput> = {}): TrancheInput => ({
  country: { id: "SG", name: "Singapore" }, entities: ["Marina Bay Licensing Authority (synthetic)"], useCases: ucs, assignments: [], people: [], profileTitles: { "uc-1": ["Licensing Officer", "Team Lead"] }, ...over,
});

/** What the platform would hold after the people were created: so a second plan sees them. */
const applied = (people: PlannedPerson[], base: TrancheInput): TrancheInput => ({
  ...base,
  people: [...base.people, ...people.map((p, i) => ({ id: `new-${i}`, job_title: p.job_title, name: p.name, email: p.email }))],
  assignments: [...base.assignments, ...people.flatMap((p, i) => (p.role ? [{ user_id: `new-${i}`, role: p.role, use_case_id: p.use_case_id, scope_entity: p.use_case_id ? null : p.scope.entity ?? null, scope_country: p.use_case_id ? null : p.scope.country ?? null }] : []))],
});

test("a country with no entity gets nothing: its people belong to its entities", () => {
  const p = planCountryPeople(input({ entities: [], useCases: [] }));
  assert.equal(p.people.length, 0);
  assert.match(p.blocked ?? "", /Onboard at least one entity/);
});

test("the whole tranche: a governance admin, each entity's admin and test author, each use case's owner and operator, each ticked job profile's holder", () => {
  const { people, blocked } = planCountryPeople(input());
  assert.equal(blocked, null);
  const by = (role: string | null, title?: string) => people.filter((p) => p.role === role && (!title || p.job_title === title));
  assert.equal(by("governance_admin").length, 1);
  assert.equal(by("governance_admin")[0].job_title, TITLES.governance, "the approver lists match the governance admin on this exact title");
  assert.deepEqual(by("governance_admin")[0].scope, { country: "SG" });
  assert.equal(by("entity_admin").length, 1);
  assert.equal(by("test_author").length, 1);
  assert.equal(by("process_owner").length, 2);
  assert.equal(by("operator").length, 2);
  assert.deepEqual(people.filter((p) => p.role === null).map((p) => p.job_title).sort(), ["Licensing Officer", "Team Lead"]);
  assert.equal(people.length, 9);
});

test("names fit the country, are never repeated, and the logins are fictitious", () => {
  const { people } = planCountryPeople(input());
  const sg = new Set(NAME_BANKS.SG);
  assert.ok(people.every((p) => sg.has(p.name)), "Singapore names for Singapore");
  assert.equal(new Set(people.map((p) => p.name)).size, people.length);
  assert.equal(new Set(people.map((p) => p.email)).size, people.length);
  assert.ok(people.every((p) => isTemporaryEmail(p.email) && /\.sg\.example$/.test(p.email)), "reserved .example domain, with the country");
  const eu = planCountryPeople(input({ country: { id: "EU", name: "European Union" } })).people;
  assert.ok(eu.every((p) => NAME_BANKS.EU.includes(p.name) && /\.eu\.example$/.test(p.email)));
  assert.ok(eu.every((p) => /^[a-z0-9.]+@/.test(p.email)), "diacritics are removed from the address");
  const other = planCountryPeople(input({ country: { id: "NZ", name: "New Zealand" } })).people;
  assert.ok(other.every((p) => NAME_BANKS.GENERIC.includes(p.name)), "a country with no name list of its own gets the neutral one");
});

test("it only fills what is missing, so pressing the button again creates nothing", () => {
  const first = planCountryPeople(input());
  const again = planCountryPeople(applied(first.people, input()));
  assert.equal(again.people.length, 0);
  // one position is vacated: only that one comes back
  const gap = applied(first.people, input());
  const op = first.people.findIndex((p) => p.role === "operator" && p.use_case_id === "uc-2");
  gap.assignments = gap.assignments.filter((a) => a.user_id !== `new-${op}`);
  const third = planCountryPeople(gap);
  assert.deepEqual(third.people.map((p) => [p.role, p.use_case_id]), [["operator", "uc-2"]]);
  assert.ok(!first.people.some((p) => p.name === third.people[0].name), "a new person, not a name already used");
});

test("a position that is already held is left alone", () => {
  const base = input({ assignments: [{ user_id: "gov", role: "governance_admin", use_case_id: null, scope_country: "SG" }, { user_id: "ea", role: "entity_admin", use_case_id: null, scope_entity: "Marina Bay Licensing Authority (synthetic)" }],
    people: [{ id: "gov", job_title: "Head of AI governance", name: "Tan Wei Ling", email: "tan.wei.ling@x.sg.example" }] });
  const { people } = planCountryPeople(base);
  assert.ok(!people.some((p) => p.role === "governance_admin" || p.role === "entity_admin"));
  assert.ok(!people.some((p) => p.name === "Tan Wei Ling"), "a name already taken is skipped");
});

test("who is asked to replace each person, and the address helpers", () => {
  const { people } = planCountryPeople(input());
  assert.equal(people.find((p) => p.role === "governance_admin")!.responsible, "platform_admin");
  assert.equal(people.find((p) => p.role === "entity_admin")!.responsible, "platform_admin");
  assert.equal(people.find((p) => p.role === "operator")!.responsible, "entity_admin");
  assert.equal(emailLocal("Nurul Aisyah binte Rahman"), "nurul.rahman");
  assert.equal(emailLocal("Jean-Baptiste Moreau"), "jeanbaptiste.moreau");
  assert.equal(emailLocal("Matteo Fernández"), "matteo.fernandez");
  assert.equal(isTemporaryEmail("a@b.sg.example"), true);
  assert.equal(isTemporaryEmail("real@company.com"), false);
  assert.equal(isTemporaryEmail(null), false);
  assert.ok((HUMAN_DECISIONS as readonly string[]).includes("people.replace_login"), "replacing a login is a person's action, never an agent's");
});

test("email: nothing is sent unless the host configured it, and a failure says why", async () => {
  assert.equal(mailConfigured({}), false);
  assert.equal(mailConfigured({ RESEND_API_KEY: "k", MAIL_FROM: "a@b.co" }), true);
  assert.equal(mailConfigured({ RESEND_API_KEY: "k", MAIL_FROM: "a@b.co", OFFLINE: "1" }), false);
  const off = await sendMail({ to: ["x@y.co"], subject: "s", text: "t" }, {});
  assert.equal(off.sent, false);
  assert.match(off.reason ?? "", /not configured/);
  const calls: { url: string; body: string }[] = [];
  const ok = (async (url: string, init: { body: string }) => { calls.push({ url, body: init.body }); return { ok: true, status: 200 }; }) as unknown as typeof fetch;
  const env = { RESEND_API_KEY: "key", MAIL_FROM: "Prism <p@x.co>" };
  const sent = await sendMail({ to: ["me@x.co", "not-an-address"], subject: "s", text: "t" }, env, ok);
  assert.deepEqual(sent, { sent: true });
  assert.deepEqual(JSON.parse(calls[0].body).to, ["me@x.co"], "an invalid recipient is dropped");
  const bad = (async () => ({ ok: false, status: 422 })) as unknown as typeof fetch;
  assert.match((await sendMail({ to: ["me@x.co"], subject: "s", text: "t" }, env, bad)).reason ?? "", /422/);
  const none = await sendMail({ to: ["nope"], subject: "s", text: "t" }, env, ok);
  assert.equal(none.sent, false);
});

test("an entity admin can create the missing people of their own entity only, and never the positions above them (source guard)", () => {
  const route = readFileSync("src/app/api/admin/un/people/missing/route.ts", "utf8");
  assert.match(route, /requirePermission\("entity\.people", \{ entity \}\)/, "the permission is checked for that entity");
  assert.match(route, /new Date\(\), \{ entity \}\)/, "the plan is limited to that entity");
  const prov = readFileSync("src/lib/un/people-provision.ts", "utf8");
  assert.match(prov, /ENTITY_ADMIN_MAY_GIVE = new Set<string>\(\["operator", "process_owner", "test_author"\]\)/);
  assert.match(prov, /p\.entity === only\.entity && \(p\.role === null \|\| ENTITY_ADMIN_MAY_GIVE\.has\(p\.role\)\)/);
  assert.match(prov, /if \(!plan\.people\.length\) \{\s*const swept = await sweepPeople/, "even with nobody missing, the old open items that are now done are closed");
});

test("the temporary logins can be downloaded as a spreadsheet file, passwords exactly as issued", () => {
  const csv = credentialsCsv([
    { label: "Operator, UC20", name: "=Evil Name", job_title: "Family Liaison Officer", email: "a.b@x.sg.example", password: '=Pa"ss,word1' },
    { label: "Process owner", name: "Tan Wei Ling", job_title: "Owner (UC20)", email: "tan.ling@x.sg.example", password: "Xy9-plain" },
  ]);
  const lines = csv.replace("\uFEFF", "").split("\r\n");
  assert.ok(csv.startsWith("\uFEFF"), "a byte-order mark so a spreadsheet reads the names as UTF-8");
  assert.equal(lines[0], '"Position","Name","Job position","Login (email)","Temporary password"');
  assert.equal(lines[1], '"Operator, UC20","\'=Evil Name","Family Liaison Officer","a.b@x.sg.example","=Pa""ss,word1"', "a name that a spreadsheet would run as a formula is neutralised; the password is untouched, quotes doubled");
  assert.equal(lines.length, 4, "header, two people, and the closing line break");
  assert.equal(withPasswords([{ password: null }, { password: "x" }, {}]).length, 1, "offline there are no passwords, so nothing to download");
  assert.equal(credentialsFileName("Raya Education & Skills", new Date("2026-12-01T10:00:00Z")), "prism-temporary-logins-raya-education-skills-2026-12-01.csv");
  const prov = readFileSync("src/lib/un/people-provision.ts", "utf8");
  assert.match(prov, /\.\.\.\(!isOffline\(\) \? \{ credentials: shown \} : \{\}\)/, "the passwords are in the answer whether or not the email went out");
});

test("new temporary passwords are issued only to logins the country button made, never the super user, the judge or the test accounts", () => {
  const { people } = planCountryPeople(input());
  assert.ok(people.every((p) => isCountryTemporary(p.email, "SG")), "every person the button creates is on the pattern");
  assert.equal(isCountryTemporary("super.admin@federal.example", "SG"), false);
  assert.equal(isCountryTemporary("judge@demo.example", "SG"), false);
  assert.equal(isCountryTemporary("test.operator@example.invalid", "SG"), false);
  assert.equal(isCountryTemporary("real.person@company.com", "SG"), false, "a login that was replaced is no longer temporary");
  assert.equal(isCountryTemporary("tan.ling@x.uae.example", "AE"), false, "another country's login");
  assert.equal(isCountryTemporary("tan.ling@x.uae.example", "UAE"), true);
  const route = readFileSync("src/app/api/admin/un/country/people/route.ts", "utf8");
  assert.match(route, /requirePermission\("users\.manage"\)/);
  assert.match(route, /b\.action === "reissue"/);
  assert.match(readFileSync("src/lib/un/people-provision.ts", "utf8"), /p\.id !== by\.id && isCountryTemporary/, "the person asking is never reset");
});
