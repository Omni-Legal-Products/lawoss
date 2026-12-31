import { createHash } from "node:crypto";

/** Rovnaké pravidlo ako `isLocalModelEndpoint` v `apps/app/src/lawoss/providers/local-timeouts.ts`. */
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|[^.]+\.local|[\w-]+\.localhost)$/i;

/**
 * Čo smie rozhranie vedieť o adrese poskytovateľa (návrh č. 101): či je na tomto počítači a odtlačok, podľa ktorého
 * spozná, že sa adresa zmenila. Samotnú adresu projekcia ďalej neposiela; meno, heslo a parametre do odtlačku nejdú.
 */
export function modelEndpoint(baseURL: unknown): { endpointMark?: string; localEndpoint?: boolean } {
  if (typeof baseURL !== "string" || !baseURL.trim()) return {};
  try {
    const url = new URL(baseURL.trim());
    const address = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    return { endpointMark: createHash("sha256").update(address).digest("hex").slice(0, 12), localEndpoint: LOCAL_HOST.test(url.hostname) };
  } catch {
    return {};
  }
}
