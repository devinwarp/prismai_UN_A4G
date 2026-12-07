import type { RoleId } from "./authz.ts";
import { countriesNeedingGovernanceAdmin, missingPositions, type NeedAssignment, type NeedPerson, type NeedUseCase } from "./people-agent.ts";

// The default people of a country: everyone who has to exist for the process to run (the country's governance admin, each entity's admin and test author, each
// use case's process owner and operator, and the holder of every job profile ticked for automation), with fictitious names that fit the country and
// fictitious addresses on the reserved .example domain. Pure: no I/O. The People agent's own rules decide who is missing, so running it twice creates nothing
// the second time. A person later replaces each fictitious name and login (replace-login); the roles stay.

/** Invented full names, in the naming style of the country. Any resemblance to a real person is a coincidence. */
export const NAME_BANKS: Record<string, string[]> = {
  SG: [
    "Tan Wei Ling", "Lim Jia Hui", "Ng Zhi Hao", "Goh Shu Min", "Teo Kai Wen", "Chua Pei Shan", "Ong Jun Jie", "Koh Hui Xin", "Lee Ming Yang", "Wong Li Ting",
    "Nurul Aisyah binte Rahman", "Muhammad Irfan bin Hassan", "Siti Nurhaliza binte Ahmad", "Ahmad Faris bin Ismail", "Farah Syazwani binte Yusof", "Hafiz bin Abdullah",
    "Priya d/o Ramasamy", "Arun s/o Krishnan", "Kavitha d/o Subramaniam", "Rajesh s/o Pillai", "Deepa d/o Nair", "Suresh s/o Chandran",
    "Sharon Lim Mei Fen", "Daniel Tan Jia Wei", "Rachel Ng Xin Yi", "Kevin Ho Zhi Wei", "Melissa Yeo Shu Ying", "Jason Seah Wen Kai", "Nicole Chong Yi Ting", "Aaron Phua Jun Hao",
    "Fiona Lau Hui Min", "Benjamin Sim Kai Xiang", "Grace Tay Li Ying", "Marcus Foo Zhen Hong", "Janice Ang Xiu Ling", "Raymond Kwek Jia Jun",
  ],
  EU: [
    "Lena Hoffmann", "Mateo Fernández", "Chiara Romano", "Pieter de Vries", "Agnieszka Kowalska", "Sofia Papadopoulos", "Jean-Baptiste Moreau", "Elin Johansson",
    "Matthias Keller", "Camille Laurent", "Alessandro Ricci", "Katarzyna Nowak", "Joost van den Berg", "Ines Carvalho", "Lukas Novák", "Anna Virtanen",
    "Henrik Larsen", "Marta Ruiz", "Giulia Conti", "Thomas Schmitt", "Eleni Georgiou", "Mihai Popescu", "Sanne Bakker", "Pierre Lefèvre",
    "Ioana Dumitru", "Niklas Weber", "Laura Martín", "Dimitri Vasiliou", "Petra Horváth", "Stefan Ivanov", "Clara Dubois", "Tomás Oliveira",
    "Greta Lindqvist", "Fabio Bianchi", "Maja Jovanović", "Bram Peeters",
  ],
  UAE: [
    "Maitha Al Ketbi", "Obaid Al Shamsi", "Shamma Al Dhaheri", "Reem Haddad", "Faisal Nasser", "Huda Tabbara", "Noor Al Suwaidi", "Khalifa Karam",
    "Aisha Al Mazrouei", "Salem Qasim", "Mouza Barakat", "Rashed Al Marri", "Hessa Al Nuaimi", "Majid Al Falasi", "Sara Al Hammadi", "Zayed Al Qubaisi",
    "Ghaya Al Mansoori", "Saif Al Mheiri", "Latifa Al Shehhi", "Hamad Al Blooshi", "Amal Al Marzooqi", "Yousef Al Hashemi", "Fatima Al Kindi", "Abdulla Al Remeithi",
    "Moza Al Ghfeli", "Sultan Al Zaabi", "Dana Al Awadhi", "Khalid Al Muhairi", "Rawda Al Suwaidi", "Ali Al Tayer", "Bushra Al Ameri", "Nasser Al Jaber",
  ],
  GENERIC: [
    "Alex Morgan", "Jordan Bell", "Taylor Reed", "Casey Hughes", "Riley Foster", "Morgan Ellis", "Jamie Carter", "Avery Brooks", "Quinn Sutton", "Drew Fletcher",
    "Sam Whitaker", "Robin Hale", "Charlie Dawson", "Skyler Marsh", "Rowan Pierce", "Harper Lowe", "Emerson Blake", "Finley Shaw", "Sage Holloway", "Reese Calder",
  ],
};

const bankOf = (country: string): string[] => NAME_BANKS[country.toUpperCase()] ?? NAME_BANKS.GENERIC;

const PARTICLES = new Set(["binte", "bin", "d/o", "s/o", "de", "van", "den", "der", "al", "el"]);
const ascii = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** "Nurul Aisyah binte Rahman" gives "nurul.rahman": the first name and the last word that is not a particle. */
export function emailLocal(name: string): string {
  const words = ascii(name).split(/\s+/).filter((w) => w && !PARTICLES.has(w)).map((w) => w.replace(/[^a-z0-9]/g, "")).filter(Boolean);
  const first = words[0] ?? "user";
  const last = words.length > 1 ? words[words.length - 1] : "";
  return last ? `${first}.${last}` : first;
}
const slugOf = (s: string) => ascii(s).replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "entity";

export const TITLES = { governance: "Head of AI governance", entityAdmin: "AI Programme Director", testAuthor: "AI Quality and Test Lead" } as const;

export type Responsible = "entity_admin" | "governance_admin" | "platform_admin";
export interface PlannedPerson {
  key: string; name: string; email: string; job_title: string;
  /** null for the holder of a job profile: the position is how the agent is linked to the SOP's job */
  role: RoleId | null;
  scope: { country?: string; entity?: string; use_case_id?: string };
  entity: string | null; use_case_id: string | null; ext_id: string | null;
  /** who is asked to replace the fictitious name and login */
  responsible: Responsible;
  label: string;
}
export interface TranchePlan { people: PlannedPerson[]; blocked: string | null }

export interface TrancheInput {
  country: { id: string; name: string };
  /** the entities linked to this country */
  entities: string[];
  /** the use cases of those entities */
  useCases: NeedUseCase[];
  assignments: NeedAssignment[];
  people: (NeedPerson & { name?: string | null; email?: string | null })[];
  /** the job profiles ticked for automation, by use case id */
  profileTitles: Record<string, string[]>;
}

/** Everything the country is missing. A country with no entity gets nothing: its people belong to its entities, so onboard one first. */
export function planCountryPeople(o: TrancheInput): TranchePlan {
  if (!o.entities.length) return { people: [], blocked: `${o.country.name} has no entity yet. Onboard at least one entity in it first: its people are created with it.` };
  const cc = o.country.id.toLowerCase();
  const bank = bankOf(o.country.id);
  const takenNames = new Set(o.people.map((p) => (p.name ?? "").trim().toLowerCase()).filter(Boolean));
  const takenEmails = new Set(o.people.map((p) => (p.email ?? "").toLowerCase()).filter(Boolean));
  let next = 0;
  const pick = (domain: string): { name: string; email: string } => {
    let name = "";
    for (let guard = 0; guard < bank.length * 2 + 2; guard++) {
      const candidate = guard < bank.length ? bank[(next + guard) % bank.length] : `${bank[(next + guard) % bank.length]} ${guard - bank.length + 2}`;
      if (!takenNames.has(candidate.toLowerCase())) { name = candidate; next = (next + guard + 1) % bank.length; break; }
    }
    takenNames.add(name.toLowerCase());
    const local = emailLocal(name);
    let email = `${local}@${domain}`;
    for (let n = 2; takenEmails.has(email); n++) email = `${local}${n}@${domain}`;
    takenEmails.add(email);
    return { name, email };
  };
  const live = (a: NeedAssignment) => !a.revoked_at;
  const people: PlannedPerson[] = [];
  const add = (p: Omit<PlannedPerson, "name" | "email">, domain: string) => people.push({ ...p, ...pick(domain) });

  if (countriesNeedingGovernanceAdmin({ countriesWithEntities: [o.country.id], assignments: o.assignments }).length) {
    add({ key: `governance:${o.country.id}`, job_title: TITLES.governance, role: "governance_admin", scope: { country: o.country.id }, entity: null, use_case_id: null, ext_id: null,
      responsible: "platform_admin", label: `Governance admin, ${o.country.name}` }, `governance.${cc}.example`);
  }
  for (const entity of o.entities) {
    const domain = `${slugOf(entity)}.${cc}.example`;
    for (const [role, title, label] of [["entity_admin", TITLES.entityAdmin, "Entity admin"], ["test_author", TITLES.testAuthor, "Test author"]] as const) {
      if (o.assignments.some((a) => live(a) && a.role === role && a.scope_entity === entity)) continue;
      add({ key: `${role}:${entity}`, job_title: title, role, scope: { entity, country: o.country.id }, entity, use_case_id: null, ext_id: null,
        responsible: role === "entity_admin" ? "platform_admin" : "entity_admin", label: `${label}, ${entity}` }, domain);
    }
  }
  const ucEntity = new Map(o.useCases.map((u) => [u.id, u.entity]));
  for (const need of missingPositions({ useCases: o.useCases, assignments: o.assignments, people: o.people, profileTitles: o.profileTitles })) {
    const entity = ucEntity.get(need.use_case_id) ?? need.entity;
    const domain = `${slugOf(entity)}.${cc}.example`;
    const role: RoleId | null = need.kind === "process_owner" ? "process_owner" : need.kind === "operator" ? "operator" : null;
    add({ key: need.key, job_title: need.kind === "job_profile" ? need.title : `${need.title} (${need.ext_id})`, role, scope: { entity, use_case_id: need.use_case_id }, entity, use_case_id: need.use_case_id,
      ext_id: need.ext_id, responsible: "entity_admin", label: `${need.title}, ${need.ext_id}` }, domain);
  }
  return { people, blocked: null };
}

/** Does this login sit on the temporary domain the roster gave to this entity's people? A job-profile holder has no role row, so this is the only mark of the entity they were provisioned for. */
export const emailInEntityDomain = (email: string | null | undefined, entity: string): boolean => new RegExp(`@${slugOf(entity)}\\.[a-z0-9]+\\.example$`, "i").test(email ?? "");

/** A fictitious login: on the reserved .example domain, so it cannot belong to a real mailbox. */
export const isTemporaryEmail = (email: string | null | undefined): boolean => /@[^@]+\.example$/i.test(email ?? "");

/** A login this country's creation button made: a fictitious address on the reserved .example domain, with the country in it. The test accounts, the judge and the
 * super user are not on this pattern, so they are never touched. */
export const isCountryTemporary = (email: string | null | undefined, countryId: string): boolean =>
  new RegExp(`@[^@]+\\.${countryId.toLowerCase().replace(/[^a-z0-9]/g, "")}\\.example$`, "i").test(email ?? "");
