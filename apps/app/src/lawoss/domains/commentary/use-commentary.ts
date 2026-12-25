import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type {
  CommentaryCaseCardDetail,
  CommentaryCatalogItem,
  CommentaryCatalogResponse,
  CommentaryCitationMatch,
  CommentaryLawDetail,
  CommentaryProvisionDetail,
  CommentarySearchHit,
  CommentarySupplementDetail,
  CommentarySupplementKind,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import { createLegalworkServerClient } from "@/app/lib/legalwork-server";
import { resolveLegalworkConnection } from "@/react-app/shell/legalwork-connection";
import {
  clearCommentaryLawCache,
  fetchCommentaryCaseCard,
  fetchCommentaryCatalog,
  fetchCommentaryLaw,
  fetchCommentaryProvision,
  fetchCommentarySupplement,
  refreshCommentaryCatalog,
  resolveCommentaryCitation,
  searchCommentaryText,
  setCommentaryPin,
  syncCommentaryLaw,
  verifyCommentaryPrimarySource,
  type CommentaryApiClient,
} from "./api";
import { DEFAULT_JURISDICTION_FILTER, looksLikeCitationQuery } from "./commentary-model";

export type SearchMode = "laws" | "fts";

export type CommentarySupplementOrCase =
  | { kind: "supplement"; data: CommentarySupplementDetail }
  | { kind: "case"; data: CommentaryCaseCardDetail }
  | null;

export interface VerificationEntry {
  loading: boolean;
  result: PrimaryVerificationResult | null;
  error: string | null;
}

export function useCommentaryState() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRepo = searchParams.get("zakon") ?? "";
  const initialProvision = searchParams.get("p") ?? "";
  const initialJurisdiction = searchParams.get("j") ?? DEFAULT_JURISDICTION_FILTER;

  const [api, setApi] = useState<CommentaryApiClient | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const [jurisdiction, setJurisdiction] = useState<string>(initialJurisdiction);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMode, setSearchMode] = useState<SearchMode>("laws");

  const [catalog, setCatalog] = useState<CommentaryCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [searchHits, setSearchHits] = useState<CommentarySearchHit[]>([]);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [citationMatches, setCitationMatches] = useState<CommentaryCitationMatch[]>([]);
  const [citationLoading, setCitationLoading] = useState<boolean>(false);

  const [selectedRepo, setSelectedRepo] = useState<string>(initialRepo);
  const [lawDetail, setLawDetail] = useState<CommentaryLawDetail | null>(null);
  const [lawLoading, setLawLoading] = useState<boolean>(false);
  const [lawError, setLawError] = useState<string | null>(null);

  const [selectedProvisionKey, setSelectedProvisionKey] = useState<string>(initialProvision);
  const [provisionDetail, setProvisionDetail] = useState<CommentaryProvisionDetail | null>(null);
  const [provisionLoading, setProvisionLoading] = useState<boolean>(false);
  const [provisionError, setProvisionError] = useState<string | null>(null);

  const [sideDoc, setSideDoc] = useState<CommentarySupplementOrCase>(null);
  const [sideDocLoading, setSideDocLoading] = useState<boolean>(false);

  const [verifications, setVerifications] = useState<Record<string, VerificationEntry>>({});
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Synchronize URL query parameters when selection changes.
  useEffect(() => {
    const next = new URLSearchParams();
    if (selectedRepo) next.set("zakon", selectedRepo);
    if (selectedProvisionKey) next.set("p", selectedProvisionKey);
    if (jurisdiction && jurisdiction !== DEFAULT_JURISDICTION_FILTER) next.set("j", jurisdiction);
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true });
    }
  }, [selectedRepo, selectedProvisionKey, jurisdiction, searchParams, setSearchParams]);

  // Resolve LegalWork server connection once on mount.
  useEffect(() => {
    let active = true;
    resolveLegalworkConnection()
      .then(({ normalizedBaseUrl, resolvedToken, resolvedHostToken }) => {
        if (!active) return;
        if (!normalizedBaseUrl || !resolvedToken) {
          setConnectionError("lawoss.commentary.error.no_server");
          setCatalogLoading(false);
          return;
        }
        setApi(
          createLegalworkServerClient({
            baseUrl: normalizedBaseUrl,
            token: resolvedToken,
            hostToken: resolvedHostToken || undefined,
          }),
        );
      })
      .catch(() => {
        if (!active) return;
        setConnectionError("lawoss.commentary.error.no_server");
        setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Load catalog when jurisdiction or law-mode query changes.
  const loadCatalog = useCallback(
    async (signal?: AbortSignal) => {
      if (!api) return;
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const res = await fetchCommentaryCatalog(api, {
          jurisdiction: jurisdiction === "all" ? undefined : jurisdiction,
          q: searchMode === "laws" && searchQuery.trim() ? searchQuery.trim() : undefined,
          limit: 200,
          signal,
        });
        if (signal?.aborted) return;
        // Bez vybraného zákona sa ukáže polica (úvod), nie automaticky prvý kódex.
        setCatalog(res);
      } catch (err) {
        if (signal?.aborted) return;
        setCatalogError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!signal?.aborted) setCatalogLoading(false);
      }
    },
    [api, jurisdiction, searchMode, searchQuery],
  );

  useEffect(() => {
    if (!api) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void loadCatalog(ctrl.signal);
    }, searchMode === "laws" && searchQuery ? 120 : 0);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [api, loadCatalog, searchMode, searchQuery]);

  // Citation index resolver (CZ + SK open-commentary-index) for direct jump like "§ 2910 OZ" or "§ 137 CSP".
  useEffect(() => {
    const q = searchQuery.trim();
    if (!api || !looksLikeCitationQuery(q)) {
      setCitationMatches([]);
      setCitationLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setCitationLoading(true);
    const timer = window.setTimeout(() => {
      resolveCommentaryCitation(api, {
        q,
        jurisdiction: jurisdiction === "all" ? undefined : jurisdiction,
        limit: 6,
        signal: ctrl.signal,
      })
        .then((res) => {
          if (!ctrl.signal.aborted) setCitationMatches(res.items);
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setCitationMatches([]);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setCitationLoading(false);
        });
    }, 140);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [api, searchQuery, jurisdiction]);

  // FTS5 search across commentary provisions.
  useEffect(() => {
    if (!api || searchMode !== "fts") {
      setSearchHits([]);
      return;
    }
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      setSearchLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      searchCommentaryText(api, {
        q,
        jurisdiction: jurisdiction === "all" ? undefined : jurisdiction,
        limit: 40,
        signal: ctrl.signal,
      })
        .then((res) => {
          if (!ctrl.signal.aborted) setSearchHits(res.items);
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setSearchHits([]);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setSearchLoading(false);
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [api, searchMode, searchQuery, jurisdiction]);

  // Load selected law (auto-sync on demand).
  useEffect(() => {
    if (!api || !selectedRepo) return;
    const ctrl = new AbortController();
    setLawLoading(true);
    setLawError(null);
    setSideDoc(null);
    // Detail predošlého zákona nesmie ostať pod hlavičkou nového (MČ 16. 12. 2026: chyba OZ 89/2012 sa ukázala pri OBZ).
    setLawDetail((prev) => (prev?.item.repo === selectedRepo ? prev : null));
    fetchCommentaryLaw(api, selectedRepo, { sync: true, signal: ctrl.signal })
      .then((detail) => {
        if (ctrl.signal.aborted) return;
        setLawDetail(detail);
        setCatalog((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) => (item.repo === detail.item.repo ? detail.item : item)),
              }
            : prev,
        );
        setSelectedProvisionKey((currentKey) => {
          if (currentKey && detail.provisions.some((p) => p.provisionKey === currentKey)) {
            return currentKey;
          }
          return detail.provisions[0]?.provisionKey ?? "";
        });
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setLawError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLawLoading(false);
      });
    return () => ctrl.abort();
  }, [api, selectedRepo]);

  // Load selected provision detail.
  useEffect(() => {
    if (!api || !selectedRepo || !selectedProvisionKey) {
      setProvisionDetail(null);
      return;
    }
    const ctrl = new AbortController();
    setProvisionLoading(true);
    setProvisionError(null);
    fetchCommentaryProvision(api, selectedRepo, selectedProvisionKey, ctrl.signal)
      .then((detail) => {
        if (!ctrl.signal.aborted) setProvisionDetail(detail);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setProvisionError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setProvisionLoading(false);
      });
    return () => ctrl.abort();
  }, [api, selectedRepo, selectedProvisionKey]);

  const selectLaw = useCallback((repo: string, provisionKey = "") => {
    setSideDoc(null);
    setSelectedRepo(repo);
    setSelectedProvisionKey(provisionKey);
  }, []);

  const selectProvision = useCallback((provisionKey: string) => {
    setSideDoc(null);
    setSelectedProvisionKey(provisionKey);
  }, []);

  const togglePin = useCallback(
    async (item: CommentaryCatalogItem) => {
      if (!api) return;
      const nextPinned = !item.pinned;
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((entry) =>
                entry.repo === item.repo ? { ...entry, pinned: nextPinned } : entry,
              ),
            }
          : prev,
      );
      try {
        const updated = await setCommentaryPin(api, item.repo, nextPinned);
        setCatalog((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((entry) => (entry.repo === updated.repo ? updated : entry)),
              }
            : prev,
        );
      } catch {
        // Revert optimistic update on failure.
        setCatalog((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((entry) =>
                  entry.repo === item.repo ? { ...entry, pinned: item.pinned } : entry,
                ),
              }
            : prev,
        );
      }
    },
    [api],
  );

  const handleRefreshCatalog = useCallback(async () => {
    if (!api) return;
    setCatalogLoading(true);
    try {
      await refreshCommentaryCatalog(api);
      await loadCatalog();
    } finally {
      setCatalogLoading(false);
    }
  }, [api, loadCatalog]);

  const handleSyncSelectedLaw = useCallback(async () => {
    if (!api || !selectedRepo) return;
    setLawLoading(true);
    setLawError(null);
    try {
      const detail = await syncCommentaryLaw(api, selectedRepo);
      setLawDetail(detail);
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) => (item.repo === detail.item.repo ? detail.item : item)),
            }
          : prev,
      );
    } catch (err) {
      setLawError(err instanceof Error ? err.message : String(err));
    } finally {
      setLawLoading(false);
    }
  }, [api, selectedRepo]);

  // Stiahne pripnuté kódexy po jednom (rozpočet RAM #367), stav sa prepisuje v katalógu priebežne.
  const [downloadingPinned, setDownloadingPinned] = useState(false);
  const downloadPinned = useCallback(async () => {
    if (!api || downloadingPinned) return;
    const queue = (catalog?.items ?? []).filter((item) => item.pinned && item.syncState !== "indexed");
    if (queue.length === 0) return;
    setDownloadingPinned(true);
    const patch = (next: CommentaryCatalogItem) =>
      setCatalog((prev) =>
        prev ? { ...prev, items: prev.items.map((item) => (item.repo === next.repo ? next : item)) } : prev,
      );
    try {
      for (const item of queue) {
        patch({ ...item, syncState: "syncing" });
        try {
          const detail = await syncCommentaryLaw(api, item.repo);
          patch(detail.item);
        } catch {
          patch(item);
        }
      }
      await loadCatalog();
    } finally {
      setDownloadingPinned(false);
    }
  }, [api, catalog, downloadingPinned, loadCatalog]);

  const handleClearLawCache = useCallback(
    async (repo: string) => {
      if (!api) return;
      const updated = await clearCommentaryLawCache(api, repo);
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) => (item.repo === updated.repo ? updated : item)),
            }
          : prev,
      );
      if (repo === selectedRepo) {
        setLawDetail(null);
        setProvisionDetail(null);
      }
    },
    [api, selectedRepo],
  );

  const openSupplement = useCallback(
    async (kind: CommentarySupplementKind) => {
      if (!api || !selectedRepo) return;
      setSideDocLoading(true);
      try {
        const data = await fetchCommentarySupplement(api, selectedRepo, kind);
        setSideDoc({ kind: "supplement", data });
      } finally {
        setSideDocLoading(false);
      }
    },
    [api, selectedRepo],
  );

  const openCaseCard = useCallback(
    async (cardId: string) => {
      if (!api || !selectedRepo) return;
      setSideDocLoading(true);
      try {
        const data = await fetchCommentaryCaseCard(api, selectedRepo, cardId);
        setSideDoc({ kind: "case", data });
      } finally {
        setSideDocLoading(false);
      }
    },
    [api, selectedRepo],
  );

  const verifyCurrentProvision = useCallback(async () => {
    if (!api || !selectedRepo || !selectedProvisionKey) return;
    const cacheKey = `${selectedRepo}:${selectedProvisionKey}`;
    setVerifications((prev) => ({
      ...prev,
      [cacheKey]: {
        loading: true,
        result: prev[cacheKey]?.result ?? null,
        error: null,
      },
    }));
    try {
      const result = await verifyCommentaryPrimarySource(api, selectedRepo, selectedProvisionKey);
      setVerifications((prev) => ({
        ...prev,
        [cacheKey]: { loading: false, result, error: null },
      }));
    } catch (err) {
      setVerifications((prev) => ({
        ...prev,
        [cacheKey]: {
          loading: false,
          result: prev[cacheKey]?.result ?? null,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }, [api, selectedRepo, selectedProvisionKey]);

  // Keyboard shortcuts: / focuses search; ArrowLeft / ArrowRight navigate provisions.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (event.key === "/" && !inInput && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (inInput) return;
      if (event.key === "ArrowLeft" && provisionDetail?.prevProvisionKey) {
        event.preventDefault();
        selectProvision(provisionDetail.prevProvisionKey);
      } else if (event.key === "ArrowRight" && provisionDetail?.nextProvisionKey) {
        event.preventDefault();
        selectProvision(provisionDetail.nextProvisionKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [provisionDetail, selectProvision]);

  const currentVerificationKey =
    selectedRepo && selectedProvisionKey ? `${selectedRepo}:${selectedProvisionKey}` : "";

  return {
    api,
    connectionError,
    jurisdiction,
    setJurisdiction,
    searchQuery,
    setSearchQuery,
    searchMode,
    setSearchMode,
    searchInputRef,
    catalog,
    catalogLoading,
    catalogError,
    searchHits,
    searchLoading,
    citationMatches,
    citationLoading,
    selectedRepo,
    selectLaw,
    lawDetail,
    lawLoading,
    lawError,
    selectedProvisionKey,
    selectProvision,
    provisionDetail,
    provisionLoading,
    provisionError,
    sideDoc,
    setSideDoc,
    sideDocLoading,
    openSupplement,
    openCaseCard,
    verification: currentVerificationKey ? verifications[currentVerificationKey] : undefined,
    verifyCurrentProvision,
    togglePin,
    handleRefreshCatalog,
    handleSyncSelectedLaw,
    handleClearLawCache,
    downloadingPinned,
    downloadPinned,
  };
}
