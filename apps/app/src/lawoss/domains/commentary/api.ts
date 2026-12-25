import type {
  CommentaryCaseCardDetail,
  CommentaryCatalogItem,
  CommentaryCatalogResponse,
  CommentaryLawDetail,
  CommentaryNewsResponse,
  CommentaryProvisionDetail,
  CommentaryResolveResponse,
  CommentarySearchHit,
  CommentarySupplementDetail,
  CommentarySupplementKind,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";

export type CommentaryApiClient = Pick<LegalworkServerClient, "lawossCommentaryRequest">;

function encodeQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    qs.set(key, String(value));
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

export async function fetchCommentaryCatalog(
  client: CommentaryApiClient,
  params: {
    jurisdiction?: string;
    q?: string;
    syncedOnly?: boolean;
    pinnedOnly?: boolean;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<CommentaryCatalogResponse> {
  const query = encodeQuery({
    jurisdiction: params.jurisdiction,
    q: params.q,
    syncedOnly: params.syncedOnly ? "true" : undefined,
    pinnedOnly: params.pinnedOnly ? "true" : undefined,
    limit: params.limit,
  });
  return client.lawossCommentaryRequest<CommentaryCatalogResponse>("GET", `/catalog${query}`, {
    signal: params.signal,
  });
}

export async function refreshCommentaryCatalog(
  client: CommentaryApiClient,
  signal?: AbortSignal,
): Promise<CommentaryCatalogResponse> {
  return client.lawossCommentaryRequest<CommentaryCatalogResponse>("POST", "/catalog/refresh", {
    signal,
    timeoutMs: 90_000,
  });
}

export async function fetchCommentaryNews(client: CommentaryApiClient, signal?: AbortSignal): Promise<CommentaryNewsResponse> {
  return client.lawossCommentaryRequest<CommentaryNewsResponse>("GET", "/news", { signal });
}

/** Bez `repos` označí ako videné všetky novinky. */
export async function markCommentaryNewsSeen(client: CommentaryApiClient, repos?: readonly string[]): Promise<CommentaryNewsResponse> {
  return client.lawossCommentaryRequest<CommentaryNewsResponse>("POST", "/news/seen", { body: repos ? { repos } : {} });
}

export async function setCommentaryPin(
  client: CommentaryApiClient,
  repo: string,
  pinned: boolean,
): Promise<CommentaryCatalogItem> {
  return client.lawossCommentaryRequest<CommentaryCatalogItem>(
    "PUT",
    `/laws/${encodeURIComponent(repo)}/pin`,
    { body: { pinned } },
  );
}

export async function searchCommentaryText(
  client: CommentaryApiClient,
  params: { q: string; jurisdiction?: string; repo?: string; limit?: number; signal?: AbortSignal },
): Promise<{ items: CommentarySearchHit[] }> {
  const query = encodeQuery({
    q: params.q,
    jurisdiction: params.jurisdiction,
    repo: params.repo,
    limit: params.limit,
  });
  return client.lawossCommentaryRequest<{ items: CommentarySearchHit[] }>("GET", `/search${query}`, {
    signal: params.signal,
  });
}

export async function resolveCommentaryCitation(
  client: CommentaryApiClient,
  params: { q: string; jurisdiction?: string; limit?: number; signal?: AbortSignal },
): Promise<CommentaryResolveResponse> {
  const query = encodeQuery({
    q: params.q,
    jurisdiction: params.jurisdiction,
    limit: params.limit,
  });
  return client.lawossCommentaryRequest<CommentaryResolveResponse>("GET", `/resolve${query}`, {
    signal: params.signal,
  });
}

export async function fetchCommentaryLaw(
  client: CommentaryApiClient,
  repo: string,
  options: { sync?: boolean; signal?: AbortSignal } = {},
): Promise<CommentaryLawDetail> {
  const query = encodeQuery({ sync: options.sync === false ? "false" : undefined });
  return client.lawossCommentaryRequest<CommentaryLawDetail>(
    "GET",
    `/laws/${encodeURIComponent(repo)}${query}`,
    { signal: options.signal, timeoutMs: 90_000 },
  );
}

export async function syncCommentaryLaw(
  client: CommentaryApiClient,
  repo: string,
  signal?: AbortSignal,
): Promise<CommentaryLawDetail> {
  return client.lawossCommentaryRequest<CommentaryLawDetail>(
    "POST",
    `/laws/${encodeURIComponent(repo)}/sync`,
    { signal, timeoutMs: 90_000 },
  );
}

export async function clearCommentaryLawCache(
  client: CommentaryApiClient,
  repo: string,
): Promise<CommentaryCatalogItem> {
  return client.lawossCommentaryRequest<CommentaryCatalogItem>(
    "DELETE",
    `/laws/${encodeURIComponent(repo)}/cache`,
  );
}

export async function fetchCommentaryProvision(
  client: CommentaryApiClient,
  repo: string,
  provisionKey: string,
  signal?: AbortSignal,
): Promise<CommentaryProvisionDetail> {
  return client.lawossCommentaryRequest<CommentaryProvisionDetail>(
    "GET",
    `/laws/${encodeURIComponent(repo)}/provisions/${encodeURIComponent(provisionKey)}`,
    { signal },
  );
}

export async function fetchCommentarySupplement(
  client: CommentaryApiClient,
  repo: string,
  kind: CommentarySupplementKind,
  signal?: AbortSignal,
): Promise<CommentarySupplementDetail> {
  return client.lawossCommentaryRequest<CommentarySupplementDetail>(
    "GET",
    `/laws/${encodeURIComponent(repo)}/supplements/${encodeURIComponent(kind)}`,
    { signal },
  );
}

export async function fetchCommentaryCaseCard(
  client: CommentaryApiClient,
  repo: string,
  cardId: string,
  signal?: AbortSignal,
): Promise<CommentaryCaseCardDetail> {
  return client.lawossCommentaryRequest<CommentaryCaseCardDetail>(
    "GET",
    `/laws/${encodeURIComponent(repo)}/cases/${encodeURIComponent(cardId)}`,
    { signal },
  );
}

export async function verifyCommentaryPrimarySource(
  client: CommentaryApiClient,
  repo: string,
  provisionKey: string,
  signal?: AbortSignal,
): Promise<PrimaryVerificationResult> {
  return client.lawossCommentaryRequest<PrimaryVerificationResult>(
    "GET",
    `/laws/${encodeURIComponent(repo)}/provisions/${encodeURIComponent(provisionKey)}/verify-primary`,
    { signal, timeoutMs: 30_000 },
  );
}
