/**
 * LAWOSS: zamietnutá karta ukončí chat aj pre obnovu enginu.
 *
 * Engine 2.1.4 po zamietnutí bez komentára ukončí beh chatu rovnako ako pri vypnutí (`Execution.Interrupted`,
 * reason `shutdown`) a ponechá mu značku rozpracovanej práce (`time_suspended`). Pri ďalšom štarte by v ňom sám
 * pokračoval: advokát zmenu zamietol a chat by po reštarte appky bez jeho pokynu znova oslovil model. Značka tiež
 * zdržiava výmenu enginu v nečinnosti (engine-project-stop.ts). Zamietnutie s komentárom beh neukončí.
 *
 * Značku uvoľní len ukončený beh. `session.revert.clear` bez rozpracovaného vrátenia nič nemení a prebudí chat;
 * bez čakajúcej správy sa beh hneď ukončí a model sa neosloví. Databáza enginu sa len číta.
 */
import type { OpenCodeClient } from "@opencode/client";

/** Beh po zamietnutí končí hneď; chat, v ktorom používateľ medzitým pokračuje, si značku uvoľní sám. */
export const DECLINED_SETTLE_MS = 30_000;

export async function releaseDeclinedChat(input: {
  client: OpenCodeClient;
  sessionID: string;
  held: () => Promise<readonly { id: string }[]>;
  timeoutMs?: number;
}): Promise<boolean> {
  const { client } = input;
  const signal = AbortSignal.timeout(input.timeoutMs ?? DECLINED_SETTLE_MS);
  // Engine obnovuje hlavný chat; karta podagenta patrí jeho podchatu.
  let sessionID = input.sessionID;
  for (let parent = (await client.session.get({ sessionID }, { signal })).parentID; parent; parent = (await client.session.get({ sessionID }, { signal })).parentID) sessionID = parent;
  await client.session.wait({ sessionID }, { signal });
  if (!(await input.held()).some((session) => session.id === sessionID)) return false;
  // Čakajúca správa alebo rozpracované vrátenie patrí používateľovi: prebudenie by ich spustilo alebo zrušilo.
  if ((await client.session.inbox.list({ sessionID }, { signal })).length > 0) return false;
  if ((await client.session.get({ sessionID }, { signal })).revert) return false;
  await client.session.revert.clear({ sessionID }, { signal });
  return true;
}
