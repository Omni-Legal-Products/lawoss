import { expect, test } from "bun:test";
import { IsdsFailure } from "./isds-runtime.js";
import { createDataBoxStore } from "./store.js";
import { harness, PASSWORD, USERNAME } from "./test-support/fixtures.js";

test.each([
  { action: "replaced", replacement: PASSWORD + "-updated" },
  { action: "reverified", replacement: PASSWORD },
])("an old sign-in failure preserves the $action password even within the same clock tick", async ({ replacement }) => {
  const h = await harness();
  const now = () => new Date("2026-04-01T10:00:00.000Z");
  let validPassword = PASSWORD;
  const settings = createDataBoxStore(h.config, { now, clientFor: (credentials) => h.isds.clientFor({
    ...credentials, password: credentials.password === validPassword ? PASSWORD : "",
  }) });
  try {
    const account = await settings.add({ label: "Test", environment: "test", username: USERNAME, password: PASSWORD });
    const refusal = new IsdsFailure({ kind: "auth" });
    const pending = createDataBoxStore(h.config, { now, clientFor: (credentials) => ({
      ...h.isds.clientFor(credentials),
      async listMessages() {
        validPassword = replacement;
        await settings.update(account.id, { password: replacement });
        throw refusal;
      },
    }) });
    const result = await pending.use(account.id, (client) => client.listMessages({ direction: "received" })).catch((error: unknown) => error);
    expect(result).toBe(refusal);
    expect(await settings.get(account.id)).toMatchObject({ passwordSavedAt: account.passwordSavedAt, credentialState: "ok" });
    await settings.use(account.id, (client) => client.listMessages({ direction: "received" }));
    expect(h.isds.calls).toEqual(["ownerInfo", "ownerInfo", "listMessages:received"]);
  } finally {
    await h.dispose();
  }
});
