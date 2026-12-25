/** @jsxImportSource react */
/**
 * LAWOSS (test 19. 12. 2026): „Upraviť“ na karte zmeny karty klienta (`lawoss_client_card_update`). Kartu zamietne,
 * takže sa nič nezapíše, a do poľa správy vloží začiatok pokynu; advokát dopíše, čo zmeniť, a pošle. Agent potom
 * navrhne zmenu znova s novou kartou. Iné karty tlačidlo nemajú.
 */
import { PencilLine } from "lucide-react";
import type { PendingPermission } from "@/app/types";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { isClientCardRequest } from "./client-card-update-card";

type Props = {
  permission: PendingPermission;
  busy?: boolean;
  respondPermission?: (requestID: string, reply: "reject") => void;
  onEditProposal?: (prompt: string) => void;
};

export function ClientCardEditAction({ permission, busy, respondPermission, onEditProposal }: Props) {
  const metadata = permission.metadata && typeof permission.metadata === "object" ? permission.metadata : undefined;
  if (!onEditProposal || !respondPermission || !isClientCardRequest(metadata)) return null;
  return <Button type="button" variant="outline" size="sm" data-lawoss-client-card-edit="" disabled={busy}
    onClick={() => { respondPermission(permission.id, "reject"); onEditProposal(t("lawoss.client_card.edit_prompt")); }}>
    <PencilLine data-icon="inline-start" />
    {t("lawoss.client_card.edit")}
  </Button>;
}
