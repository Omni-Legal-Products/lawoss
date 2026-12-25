import { expect, test } from "bun:test";

/** Konfiguráciu enginu skladá server pri každom štarte; príručka (asi 40 MB v pamäti) sa kvôli nej načítať nesmie. */
test("agenti, príkazy a overenie pribaleného workflowu nenačítajú celý obsah core-skills", async () => {
  const script = `
    const { managedCoreConfiguration } = await import("./src/managed-core-library.ts");
    const { reviewAgentConfig } = await import("./src/reviews/agent.ts");
    const { originalBundledWorkflow } = await import("./src/bundled-workflows.ts");
    const { config } = await managedCoreConfiguration();
    await reviewAgentConfig();
    const changed = await originalBundledWorkflow("workflow-invoice-setup", "zmenené");
    const light = !Object.keys(require.cache).some(key => /[\\\\/]core-skills\\.ts$/.test(key));
    const { BUNDLED_WORKFLOW_FILES, CORE_OPENCODE_FILES } = await import("./src/core-skills.ts");
    const skill = BUNDLED_WORKFLOW_FILES.find(file => file.path === "workflow-invoice-setup/SKILL.md").content;
    console.log(JSON.stringify({ light, changed: changed ?? null, original: await originalBundledWorkflow("workflow-invoice-setup", skill) ?? null,
      registered: Object.keys(config.agents).length + Object.keys(config.commands).length,
      shipped: CORE_OPENCODE_FILES.filter(file => /^\\.opencode\\/(agents|commands)\\//.test(file.path)).length }));`;
  const child = Bun.spawn([process.execPath, "-e", script], { cwd: `${import.meta.dir}/../..`, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(err).toBe("");
  expect(code).toBe(0);
  const result = JSON.parse(out.trim().split("\n").at(-1)!);
  expect(result).toEqual({ light: true, changed: null, original: "workflow-invoice-setup", registered: result.shipped, shipped: result.shipped });
  expect(result.shipped).toBeGreaterThan(5);
}, 60_000);
