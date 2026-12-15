import { useQuery } from "@tanstack/react-query";

import { useOkfConnection } from "../../okf/read-model";

/** Jurisdikcia praxe z profilu onboardingu („sk“ | „cz“), kým sa nenačíta `null`. Rovnaký kľúč ako stránka Dnes. */
export function usePracticeJurisdiction(): string | null {
  const { connection } = useOkfConnection();
  const profile = useQuery({
    queryKey: ["lawoss-onboarding-profile", connection?.baseUrl ?? ""],
    enabled: Boolean(connection?.client),
    retry: false,
    queryFn: async () => (await connection?.client?.onboardingStatus())?.profile ?? null,
  });
  return profile.data?.jurisdiction ?? null;
}
