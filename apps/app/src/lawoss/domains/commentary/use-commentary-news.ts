import { useCallback, useEffect, useRef, useState } from "react";
import type { CommentaryNewsResponse } from "@legalwork/types/open-commentary";
import { t, type Language } from "@/i18n";
import { fetchCommentaryNews, markCommentaryNewsSeen, type CommentaryApiClient } from "./api";

/**
 * Novinky v Komentároch (MČ 16. 12. 2026): odznak v bočnom paneli, pás na polici a voliteľná systémová notifikácia.
 * Server kontroluje zoznam pri štarte a každých 6 hodín; appka sa ho pýta každých 10 minút a po návrate do okna.
 */
const POLL_MS = 10 * 60 * 1000;
const CHANGED_EVENT = "lawoss:commentary-news";
const NOTIFY_KEY = "lawoss.commentary.notify";
const NOTIFIED_KEY = "lawoss.commentary.notified";

export function commentaryNewsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED_EVENT));
}

export function readCommentaryNotify(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_KEY) === "1";
  } catch {
    return false;
  }
}

/** Zapne systémové upozornenie; ak ho systém nepovolí, ostane vypnuté. */
export async function setCommentaryNotify(enabled: boolean): Promise<boolean> {
  let next = enabled;
  if (enabled && typeof Notification !== "undefined" && Notification.permission !== "granted") {
    next = (await Notification.requestPermission().catch(() => "denied")) === "granted";
  }
  try {
    window.localStorage.setItem(NOTIFY_KEY, next ? "1" : "0");
  } catch {
    // Bez úložiska ostane voľba len do zatvorenia okna.
  }
  commentaryNewsChanged();
  return next;
}

/** Novinky, ktoré ešte neboli oznámené systémovou notifikáciou. */
export function unannouncedNews(news: CommentaryNewsResponse, announced: ReadonlySet<string>): CommentaryNewsResponse["items"] {
  return news.items.filter((entry) => !announced.has(`${entry.repo}@${entry.at}`));
}

function readAnnounced(): Set<string> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(NOTIFIED_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function announce(news: CommentaryNewsResponse, locale: Language): void {
  if (!readCommentaryNotify() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const announced = readAnnounced();
  const fresh = unannouncedNews(news, announced);
  if (fresh.length === 0) return;
  const added = fresh.filter((entry) => entry.kind === "new").length;
  const updated = fresh.length - added;
  const body = fresh
    .slice(0, 3)
    .map((entry) => entry.item.title)
    .join(", ");
  try {
    new Notification(t("lawoss.commentary.news.notification_title", locale), {
      body: `${t("lawoss.commentary.news.summary", locale, { added, updated })}${body ? `: ${body}` : ""}`,
      tag: "lawoss-commentary-news",
    });
  } catch {
    return;
  }
  for (const entry of fresh) announced.add(`${entry.repo}@${entry.at}`);
  try {
    window.localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...announced].slice(-500)));
  } catch {
    // Pri ďalšej kontrole sa notifikácia nezopakuje len v rámci tohto okna.
  }
}

export function useCommentaryNews(client: CommentaryApiClient | null, options: { locale?: Language; announce?: boolean } = {}) {
  const [news, setNews] = useState<CommentaryNewsResponse | null>(null);
  const locale = options.locale;
  const shouldAnnounce = options.announce === true;
  const clientRef = useRef(client);
  clientRef.current = client;

  const load = useCallback(async () => {
    const current = clientRef.current;
    if (!current) return;
    try {
      const next = await fetchCommentaryNews(current);
      setNews(next);
      if (shouldAnnounce && locale) announce(next, locale);
    } catch {
      // Server ešte nebeží alebo je offline: odznak sa ukáže pri ďalšej kontrole.
    }
  }, [shouldAnnounce, locale]);

  useEffect(() => {
    if (!client) return;
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    const onChange = () => void load();
    window.addEventListener("focus", onChange);
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onChange);
      window.removeEventListener(CHANGED_EVENT, onChange);
    };
  }, [client, load]);

  const markSeen = useCallback(async (repos?: readonly string[]) => {
    const current = clientRef.current;
    if (!current) return;
    try {
      setNews(await markCommentaryNewsSeen(current, repos));
    } finally {
      commentaryNewsChanged();
    }
  }, []);

  return { news, markSeen, reload: load };
}
