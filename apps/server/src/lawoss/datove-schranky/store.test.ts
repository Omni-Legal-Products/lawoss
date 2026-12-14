import { expect, test } from "bun:test";
import { IsdsFailure } from "./isds-runtime.js";
import { environmentsFor } from "./model.js";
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

test("only release and development builds may sign in to production ISDS", () => {
  expect(environmentsFor("0.2.1-alpha.33.gaa38d1d")).toEqual(["test"]);
  expect(environmentsFor("0.3.0")).toEqual(["production", "test"]);
  expect(environmentsFor("0.0.0")).toEqual(["production", "test"]);
});

test("an alpha build never signs in to a production box, neither a new nor an already saved one", async () => {
  const h = await harness();
  try {
    const release = createDataBoxStore(h.config, { clientFor: h.isds.clientFor });
    const saved = await release.add({ label: "Produkce", environment: "production", username: USERNAME, password: PASSWORD });
    const alpha = createDataBoxStore(h.config, { clientFor: h.isds.clientFor, environments: ["test"] });
    const before = [...h.isds.calls];

    await expect(alpha.add({ label: "Nová", environment: "production", username: "jiny", password: PASSWORD }))
      .rejects.toMatchObject({ status: 403, code: "data_box_environment_unavailable" });
    await expect(alpha.update(saved.id, { password: PASSWORD })).rejects.toMatchObject({ code: "data_box_environment_unavailable" });
    await expect(alpha.use(saved.id, (client) => client.listMessages({ direction: "received" })))
      .rejects.toMatchObject({ code: "data_box_environment_unavailable" });
    expect(h.isds.calls).toEqual(before);
    expect(await alpha.get(saved.id)).toMatchObject({ credentialState: "ok" });

    await alpha.add({ label: "Czebox", environment: "test", username: USERNAME, password: PASSWORD });
    expect(h.isds.calls).toEqual([...before, "ownerInfo"]);
  } finally {
    await h.dispose();
  }
});
