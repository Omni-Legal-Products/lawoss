import cz from "./rule-packs/cz.json" with { type: "json" };
import sk from "./rule-packs/sk.json" with { type: "json" };
import cz2027 from "./rule-packs/cz-2027-2033.json" with { type: "json" };
import sk2027 from "./rule-packs/sk-2027-2033.json" with { type: "json" };
import calendars2026 from "./rule-packs/holidays-2026.json" with { type: "json" };
import calendars2027 from "./rule-packs/holidays-2027-2033.json" with { type: "json" };
const calendars = [...calendars2026, ...calendars2027];
import { z } from "zod";
import { fingerprint } from "./hash.js";
import { daySchema, hashSchema, ruleSchema } from "./schema.js";
import type { HolidaySet, RulePack } from "./types.js";
const calendarSchema=z.strictObject({id:z.string(),jurisdiction:z.enum(["cz","sk"]),years:z.array(z.number().int()).min(1),dates:z.array(daySchema),sources:z.array(z.url()).min(1),hash:hashSchema});
export const holidaySets: readonly HolidaySet[] = calendars.map(value=>{const calendar=calendarSchema.parse(value);const {hash,...content}=calendar;if(fingerprint(content)!==hash)throw new Error("Holiday catalogue checksum mismatch.");return calendar;});
// Source verification is not legal approval. These versioned profiles remain unavailable for confirmation.
export const proposedRulePacks: readonly RulePack[] = [cz,sk,cz2027,sk2027].map(value=>{const rule=ruleSchema.parse(value);const {sha256,...content}=rule;if(fingerprint(content)!==sha256)throw new Error("RulePack checksum mismatch.");return rule;});
export function proposedHolidaySet(jurisdiction: "cz" | "sk", id?: string): HolidaySet { return holidaySets.find(value=>value.jurisdiction===jurisdiction && (id === undefined || value.id === id))!; }
