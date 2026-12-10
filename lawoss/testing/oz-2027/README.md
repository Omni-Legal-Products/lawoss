# OZ 2027: acceptance, 9 December 2026

Candidate skill 0.2.0 is based on marketplace PR #50 at b547692e87de7a5d27408a6c804c6cabb5b20d52. Product implementation is based on 951f52dea694e28f8e03376214d7580a32c2c8ed. This record covers the accompanying working-tree implementation, not a released alpha.

## Native execution

Tests used an isolated macOS Electron application with the production Vite build, actual server and engine 2.1.4-legalwork.lawoss-project-stop.1. Engine SHA-256: 86c0d83c5408347e214673085bb137f19ba587246ce8d694d418e8af9fc6c038. The user manually signed in through native OAuth. Engine session metadata identifies GPT-6.1 Sol; the composer default model label is not evidence of the session model. No credentials were copied.

The skill was imported through native plugin preview/install. Slov-Lex 1.1.6 was imported from official marketplace revision c0e38584290dc5498a15177f5c62ab344860e855. Import metadata established repository provenance separately from lawoss_integrations, which reports only names and states.

| Scenario | Observed result |
|---|---|
| Automatic A, general comparison | Skill selected, live Slov-Lex versions and paragraphs read, eight separate questions rendered without case applicability badges or factual timeline. |
| Automatic B, June contract and August breach | Three separate questions, old-law applicability distinguished from satisfying withdrawal conditions, new law marked as comparison. |
| Explicit A despite supplied contract facts | Two questions, no decision on the case, no applicability badges or timeline. |
| Explicit B with unknown contract and pledge dates | Three questions, conditional branches, pledge addressed separately, missing dates and opt-in facts retained. |
| Disabled connector | Correctly identified disabled integration and requested enabling it; no invented legal result. |
| Missing connector in a second clean workspace | Correctly requested Marketplace installation and enabling; no configuration changed by the model. |
| Source failure | Explicit unverified report with missing provisions; no positive applicability badge. |
| Persistence | A and B saved through UI; B closed and reopened. Page reload retained both reports and verification dates. |

After native reload: no console errors, no failed requests, no horizontal overflow, two-column question pairs. Full general comparison exceeded the driver's five-minute response-header timeout but the engine completed successfully; completion was verified from the actual session context.

## Automated and Safari checks

- Bun 1.4.4: 52 passing tests, 253 assertions across OpenUI, views and view tools.
- Product app build, app typecheck and server build passed.
- Marketplace: 80 tests run, 79 passed, one platform-specific skip; catalog validator and strict Claude validation passed; isolated Codex installation of 0.2.0 passed.
- Safari exercised the actual renderer in a deterministic harness: narrow 430px A/light and B/missing-source layouts, desktop pairs, quote expansion, no overflow, console errors or failed requests. This supplements native execution; it is not a packaged-app test.

## Release boundaries

These are synthetic acceptance scenarios, not exhaustive legal certification or all scenarios in specification 0021. Explicit-mode reports were created successfully; the native visual and persistence checks exercised the automatic-mode reports. The signed alpha and required product PR CI have not been tested here. Before alpha distribution, publish the reviewed marketplace revision, pin it in the product bundled marketplace snapshot, complete product CI and obtain maintainer approval. Neither PR approval nor merge is authorized by this record.

## Published catalog pin

Marketplace PR #50 now contains ba5b608b30588e35a072d1ed8d46daa7afa53d09. Both bundled catalog files pin this published revision and list OZ 2027 version 0.2.0 as a standalone Slovak skill. Snapshot consistency passed; 62 marketplace tests passed with 569 assertions. Product CI and approval remain pending.
