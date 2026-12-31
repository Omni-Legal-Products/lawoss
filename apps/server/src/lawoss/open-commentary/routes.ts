import type { CommentarySupplementKind } from "@legalwork/types/open-commentary";
import { isIsoDay, parseDecisionCitation } from "../source-citation-runtime.js";
import type { DecisionSourceService } from "../decision-source.js";
import { KeyRateService } from "../key-rates.js";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { addRoute, type RequestContext, type Route } from "../../routes/registry.js";
import type { ServerConfig } from "../../types.js";
import type { OpenCommentaryService } from "./service.js";

const REPO_PARAM = z.string().min(1).max(200).regex(/^[A-Za-z0-9._-]+$/);
const PROVISION_PARAM = z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/);
const CARD_PARAM = z.string().min(1).max(200).regex(/^[A-Za-z0-9._-]+$/);
const SUPPLEMENT_KIND_PARAM: z.ZodType<CommentarySupplementKind> = z.enum(["uvod", "duvodova", "zasady", "otazky", "modality", "hloubkovy", "other"]);
const OFFICIAL_TEXT_QUERY = z.object({
  jurisdiction: z.enum(["sk", "cz"]),
  number: z.string().regex(/^\d{1,4}$/),
  year: z.string().regex(/^(?:18|19|20)\d{2}$/),
  provision: z.string().regex(/^\d{1,4}[a-z]{0,3}$/),
  date: z.string().refine(isIsoDay).optional(),
});
const PIN_BODY = z.strictObject({ pinned: z.boolean() });
const NEWS_SEEN_BODY = z.strictObject({ repos: z.array(z.string().min(1).max(200)).max(2000).optional() });

function parseParam<T extends z.ZodType>(schema: T, value: string | undefined, name: string): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ApiError(400, "invalid_commentary_param", `Invalid parameter: ${name}.`);
  }
  return result.data;
}

export function registerOpenCommentaryRoutes(options: {
  routes: Route[];
  config: ServerConfig;
  service: OpenCommentaryService;
  decisions?: Pick<DecisionSourceService, "officialText">;
  jsonResponse: (value: unknown, status?: number) => Response;
  readJsonBodyLimited: (request: Request, maxBytes: number) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
}): void {
  const { routes, config, service, decisions, jsonResponse, readJsonBodyLimited, ensureWritable } = options;
  const base = "/lawoss/commentary";

  const readRoute = (path: string, handler: (ctx: RequestContext) => Promise<Response>) =>
    addRoute(routes, "GET", path, "client", handler);

  readRoute(`${base}/catalog`, async (ctx) => {
    const url = ctx.url;
    const jurisdiction = url.searchParams.get("jurisdiction") ?? undefined;
    const q = url.searchParams.get("q") ?? undefined;
    const syncedOnly = url.searchParams.get("syncedOnly") === "true";
    const pinnedOnly = url.searchParams.get("pinnedOnly") === "true";
    const rawLimit = Number(url.searchParams.get("limit") ?? "150");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 150;
    return jsonResponse(await service.getCatalog({ jurisdiction, q, syncedOnly, pinnedOnly, limit }));
  });

  addRoute(routes, "POST", `${base}/catalog/refresh`, "client", async () => {
    return jsonResponse(await service.refreshCatalog());
  });

  readRoute(`${base}/news`, async () => jsonResponse(await service.listNews()));

  addRoute(routes, "POST", `${base}/news/seen`, "client", async (ctx) => {
    const body = NEWS_SEEN_BODY.safeParse(await readJsonBodyLimited(ctx.request, 64 * 1024));
    if (!body.success) throw new ApiError(400, "invalid_commentary_news", "Provide { repos?: string[] }.");
    await service.clearNews(body.data.repos);
    return jsonResponse(await service.listNews());
  });

  addRoute(routes, "PUT", `${base}/laws/:repo/pin`, "client", async (ctx) => {
    ensureWritable(config);
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const body = PIN_BODY.safeParse(await readJsonBodyLimited(ctx.request, 1024));
    if (!body.success) throw new ApiError(400, "invalid_commentary_pin", "Provide { pinned: boolean }.");
    const updated = await service.togglePin(repo, body.data.pinned);
    if (!updated) throw new ApiError(404, "commentary_not_found", `Commentary repository ${repo} not found.`);
    return jsonResponse(updated);
  });

  readRoute(`${base}/search`, async (ctx) => {
    const q = (ctx.url.searchParams.get("q") ?? "").trim();
    if (!q) return jsonResponse({ items: [] });
    const jurisdiction = ctx.url.searchParams.get("jurisdiction") ?? undefined;
    const repo = ctx.url.searchParams.get("repo") ?? undefined;
    const rawLimit = Number(ctx.url.searchParams.get("limit") ?? "30");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
    const items = await service.searchText({ q, jurisdiction, repo, limit });
    return jsonResponse({ items });
  });

  readRoute(`${base}/resolve`, async (ctx) => {
    const q = (ctx.url.searchParams.get("q") ?? "").trim();
    if (!q) return jsonResponse({ query: "", items: [], catalogCount: 0, stale: false });
    const jurisdiction = ctx.url.searchParams.get("jurisdiction") ?? undefined;
    const rawLimit = Number(ctx.url.searchParams.get("limit") ?? "8");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 8;
    return jsonResponse(await service.resolveCitation({ q, jurisdiction, limit }));
  });

  // Návrh č. 97: úradný text citovaného ustanovenia. Von ide len číslo predpisu a deň, citát porovná okno.
  readRoute(`${base}/official-text`, async (ctx) => {
    const query = OFFICIAL_TEXT_QUERY.safeParse(Object.fromEntries(ctx.url.searchParams));
    if (!query.success) throw new ApiError(400, "invalid_official_text_query", "Provide jurisdiction, number, year, provision and an optional date.");
    return jsonResponse(await service.verifier.officialText(query.data));
  });

  // Návrh č. 97, fáza 2: text citovaného rozhodnutia. Von ide len ECLI alebo spisová značka.
  if (decisions) readRoute(`${base}/decision-text`, async (ctx) => {
    const target = parseDecisionCitation(`lawoss-zdroj://sk/rozhodnutie/${encodeURIComponent(ctx.url.searchParams.get("reference") ?? "")}`);
    if (!target) throw new ApiError(400, "invalid_decision_reference", "Provide a Slovak ECLI or case number.");
    return jsonResponse(await decisions.officialText(target.reference, ctx.request.signal));
  });

  // Návrh č. 98: sadzby ECB a ČNB pre kartu úroku z omeškania.
  const keyRates = new KeyRateService();
  readRoute(`${base}/key-rates`, async () => jsonResponse(await keyRates.current()));

  readRoute(`${base}/laws/:repo`, async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const ensure = ctx.url.searchParams.get("sync") !== "false";
    const detail = await service.getLaw(repo, ensure);
    if (!detail) throw new ApiError(404, "commentary_not_found", `Commentary repository ${repo} not found.`);
    return jsonResponse(detail);
  });

  addRoute(routes, "POST", `${base}/laws/:repo/sync`, "client", async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const detail = await service.syncLaw(repo, true);
    if (!detail) throw new ApiError(404, "commentary_not_found", `Commentary repository ${repo} not found.`);
    return jsonResponse(detail);
  });

  addRoute(routes, "DELETE", `${base}/laws/:repo/cache`, "client", async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const updated = await service.clearLawCache(repo);
    if (!updated) throw new ApiError(404, "commentary_not_found", `Commentary repository ${repo} not found.`);
    return jsonResponse(updated);
  });

  readRoute(`${base}/laws/:repo/provisions/:provisionKey`, async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const provisionKey = parseParam(PROVISION_PARAM, ctx.params.provisionKey, "provisionKey");
    const detail = await service.getProvision(repo, provisionKey);
    if (!detail) throw new ApiError(404, "commentary_provision_not_found", `Provision ${provisionKey} not found in ${repo}.`);
    return jsonResponse(detail);
  });

  readRoute(`${base}/laws/:repo/supplements/:kind`, async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const kind = parseParam(SUPPLEMENT_KIND_PARAM, ctx.params.kind, "kind");
    const detail = await service.getSupplement(repo, kind);
    if (!detail) throw new ApiError(404, "commentary_supplement_not_found", `Supplement ${kind} not found in ${repo}.`);
    return jsonResponse(detail);
  });

  readRoute(`${base}/laws/:repo/cases/:cardId`, async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const cardId = parseParam(CARD_PARAM, ctx.params.cardId, "cardId");
    const detail = await service.getCaseCard(repo, cardId);
    if (!detail) throw new ApiError(404, "commentary_case_not_found", `Case card ${cardId} not found in ${repo}.`);
    return jsonResponse(detail);
  });

  readRoute(`${base}/laws/:repo/provisions/:provisionKey/verify-primary`, async (ctx) => {
    const repo = parseParam(REPO_PARAM, ctx.params.repo, "repo");
    const provisionKey = parseParam(PROVISION_PARAM, ctx.params.provisionKey, "provisionKey");
    const result = await service.verifyPrimary(repo, provisionKey);
    if (!result) throw new ApiError(404, "commentary_not_found", `Commentary repository ${repo} not found.`);
    return jsonResponse(result);
  });
}
