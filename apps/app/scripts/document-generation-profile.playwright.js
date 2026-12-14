// Run on the loopback Vite server with playwright-cli run-code --filename.
async (page) => {
  const origin = new URL(page.url()).origin;
  const source = { id: "original", path: "source.pdf", workspaceId: "synthetic", hash: "a".repeat(64), status: "readable",
    complete: true, pageCount: 1, readablePages: 1, updatedAt: 1, provenance: { sourcePath: "source.pdf", depth: 0 } };
  const profile = { id: "reviewed-case", revision: 3, scope: { workspaceId: "synthetic", matterId: "SYN-1", jurisdictions: ["CZ"] },
    legalProfileId: "synthetic", legalProfileVersion: "1", evidenceRefs: [], expiresAt: null };
  let armed = false;
  let scenario = "available";
  let reads = 0;
  let lookups = 0;
  let posts = [];
  const pattern = `${origin}/__document_polling_fixture/**`;
  await page.route(pattern, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/documents")) return route.fulfill({ json: { documents: [source], nextOffset: null, untrusted: true } });
    if (path.endsWith("/outputs")) return route.fulfill({ json: { outputs: [], nextOffset: null, legalApproval: false } });
    if (path.endsWith("/read")) {
      if (armed) reads++;
      return route.fulfill({ json: { ...source, pages: [{page: 1, text: "Synthetic"}], text: "Synthetic", offset: 0, nextOffset: null, untrusted: true } });
    }
    if (path.endsWith("/profiles")) {
      if (armed) lookups++;
      if (armed && scenario === "unavailable") return route.fulfill({ status: 503,
        json: { code: "protected_ai_account_unavailable", message: "Synthetic profile lookup unavailable" } });
      return route.fulfill({ json: { profiles: armed && scenario === "revoked" ? [] : [profile], targetFingerprint: "b".repeat(64),
        syntheticReviewAvailable: false, requiresNativeCaseReview: true, legalApproval: false } });
    }
    if (path.endsWith("/generation") && route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { session: { id: "protected-session" }, operationId: "synthetic", legalApproval: false } });
    }
    throw new Error("Unexpected synthetic request");
  });
  const results = [];
  try {
    for (scenario of ["available", "revoked", "unavailable"]) {
      armed = false;
      await page.goto(`${origin}/tests/fixtures/document-generation-polling.html?protected-profile`);
      await page.getByRole("combobox").filter({has: page.locator('option[value="reviewed-case"]')}).selectOption(profile.id);
      const generate = page.getByRole("button", { name: "Generovat přes chat", exact: true });
      reads = 0; lookups = 0; posts = []; armed = true;
      await generate.click();
      if (scenario === "available") await page.getByText("Syntetické zadání přijato", { exact: true }).waitFor();
      else {
        const message = scenario === "revoked" ? "Select a current reviewed case profile" : "Synthetic profile lookup unavailable";
        await page.getByRole("alert").filter({ hasText: message }).waitFor();
      }
      if (!reads || lookups !== (scenario === "unavailable" ? 2 : 1) || posts.length !== (scenario === "available" ? 1 : 0)) {
        throw new Error(`Protected profile ${scenario}: ${reads} source reads, ${lookups} click-time profile reads, ${posts.length} provisioning POSTs`);
      }
      if (posts.length && (posts[0].profileId !== profile.id || posts[0].providerId !== "synthetic-provider" ||
          posts[0].modelId !== "synthetic-model" || posts[0].sources.length !== 1 || posts[0].sources[0].hash !== source.hash)) {
        throw new Error("The confirmed scope changed during generation");
      }
      results.push({ scenario, lookups, provisions: posts.length });
    }
    return results;
  } finally {
    await page.unroute(pattern);
  }
}
