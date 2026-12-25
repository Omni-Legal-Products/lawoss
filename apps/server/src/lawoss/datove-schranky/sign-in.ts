import { createHash, randomUUID } from "node:crypto";
import { ApiError } from "../../errors.js";
import type { HostDecisionPort } from "../host-decision.js";
import { plain } from "./matter.js";
import type { DataBoxAccount } from "./model.js";

/** One native decision for one authenticated operation. A login itself can deliver waiting messages. */
export async function confirmSignIn(input: {
  host: HostDecisionPort; workspaceId: string; account: DataBoxAccount; currentAccount: () => Promise<DataBoxAccount>;
  purpose: string; signal?: AbortSignal;
}): Promise<void> {
  const operationId = randomUUID();
  const action = "isds.signIn";
  const { workspaceId, account, purpose, signal } = input;
  const hash = (current: DataBoxAccount) => createHash("sha256").update(JSON.stringify([
    action, operationId, workspaceId, purpose, current.id, current.environment, current.ownDbId, current.label,
    current.passwordSavedAt, current.credentialState, current.allowSend,
  ])).digest("hex");
  const binding = { action, operationId, workspaceId, bindingHash: hash(account) };
  const receipt = await input.host.requestDecision({
    ...binding,
    summary: `Schránka: ${plain(account.label)} (${account.ownDbId}), ${account.environment === "test" ? "testovací prostředí" : "produkční prostředí"}`,
    description: purpose,
    readCurrentBindingHash: async () => hash(await input.currentAccount()),
  }, signal);
  if (receipt.decision !== "allow" || receipt.actorRef !== "native-host" || !await input.host.validateReceipt(receipt, binding)) {
    throw new ApiError(403, "data_box_sign_in_denied", "The lawyer did not approve signing in to this data box.");
  }
  if (signal?.aborted) throw new ApiError(409, "host_decision_unavailable", "The data box sign-in was cancelled.");
}
