import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { t } from "@/i18n";

type GenerationPreflightStage = "sources" | "profiles" | "engine-preflight";

const knownCodes = new Set([
  "protected_ai_account_unavailable", "protected_ai_account_missing", "protected_ai_provider_unsupported",
  "workspace_not_found", "document_stale",
]);

function failureMessage(stage: GenerationPreflightStage, detail: string) {
  return stage === "sources" ? detail : t("documents.preflight_failed", { message: detail });
}

export class DocumentGenerationPreflightError extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly #detail: string;

  constructor(readonly stage: GenerationPreflightStage, cause: unknown, detail = cause instanceof Error ? cause.message : String(cause)) {
    super(failureMessage(stage, detail), { cause });
    this.#detail = detail;
    const api = cause instanceof LegalworkServerError ? cause : null;
    this.status = api && Number.isInteger(api.status) && api.status >= 400 && api.status <= 599 ? api.status : null;
    this.code = api && knownCodes.has(api.code) ? api.code : "other";
  }

  displayMessage() {
    return failureMessage(this.stage, this.#detail);
  }
}

export async function documentGenerationPreflight<T>(stage: GenerationPreflightStage, run: () => Promise<T>, describe?: (cause: unknown) => string): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    throw new DocumentGenerationPreflightError(stage, cause, describe?.(cause));
  }
}
