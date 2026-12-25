// LAWOSS: syntetická schránka slovensko.sk v pamäti pre testy (žiadna sieť, žiadne reálne dáta).
import { generateKeyPairSync } from "node:crypto";
import type { SlovenskoSkClient } from "./client.js";
import { SlovenskoSkFailure } from "./errors.js";
import { parseMessage, type EdeskMessage } from "./model.js";

export const PRIVATE_KEY_PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export const rawMessage = (id: number, subject: string, attachments: { name: string; content: string; mimeType?: string }[]) => ({
  id, class: "EGOV_DOCUMENT", message_id: "7acc32dd-1586-4103-8634-ba0707820e2e", correlation_id: "8a6a31c1-0d54-46c8-aac1-12465162b913",
  reference_id: null, posp_id: "Doc.GeneralAgendaFiction", posp_version: "1.5", sender_uri: "ico://sk/00165000_10006", recipient_uri: "ico://sk/83130022",
  type: "Doc.GeneralAgendaFiction", subject, sender_business_reference: null, recipient_business_reference: null,
  objects: [
    { id: "a8529890-258c-4be8-8a71-28a66e523730", name: "Všeobecná agenda", description: null, class: "FORM", signed: false, mime_type: "application/x-eform-xml", encoding: "XML", content: `<GeneralAgenda>${subject}</GeneralAgenda>` },
    ...attachments.map((file, index) => ({
      id: `b8529890-258c-4be8-8a71-28a66e52373${index}`, name: file.name, description: null, class: "ATTACHMENT", signed: true,
      mime_type: file.mimeType ?? "application/pdf", encoding: "Base64", content: Buffer.from(file.content).toString("base64"),
    })),
  ],
  original_html: "<!DOCTYPE html>", original_xml: `<SKTalkMessage id="${id}"/>`, delivered_at: "2026-12-10T11:49:43.357+01:00",
  delivery_notification: null, parse_error: false,
});

export type FakeGateway = { calls: string[]; messages: Map<number, EdeskMessage>; refuse: boolean; client: SlovenskoSkClient };

export function fakeGateway(): FakeGateway {
  const gateway: FakeGateway = {
    calls: [], messages: new Map(), refuse: false,
    client: {
      listFolders: async () => {
        gateway.calls.push("listFolders");
        if (gateway.refuse) throw new SlovenskoSkFailure("unauthorized", 401);
        return [{ id: 1, parentId: null, name: "Inbox", system: true }];
      },
      listMessages: async folderId => {
        gateway.calls.push(`listMessages:${folderId}`);
        if (gateway.refuse) throw new SlovenskoSkFailure("unauthorized", 401);
        return [...gateway.messages.values()];
      },
      getMessage: async id => {
        gateway.calls.push(`getMessage:${id}`);
        if (gateway.refuse) throw new SlovenskoSkFailure("unauthorized", 401);
        const message = gateway.messages.get(id);
        if (!message) throw new SlovenskoSkFailure("not_found", 404);
        return message;
      },
    },
  };
  return gateway;
}

export const addMessage = (gateway: FakeGateway, raw: ReturnType<typeof rawMessage>) => gateway.messages.set(raw.id, parseMessage(raw));
