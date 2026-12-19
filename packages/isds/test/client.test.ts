import { describe, expect, test } from "bun:test";
import { IsdsFailure, createIsdsClient, parseDataBoxId, parseMessageId, type IsdsError } from "../src/index.js";
import { NS, ok, recordingTransport, soapOk, soapStatus } from "./helpers.js";

const PASSWORD = "s3cret-Pass&word";

function boxId(value: string) {
  const id = parseDataBoxId(value);
  if (id === null) throw new Error("bad fixture id");
  return id;
}

function messageId(value: string) {
  const id = parseMessageId(value);
  if (id === null) throw new Error("bad fixture id");
  return id;
}

async function failureOf(run: () => Promise<unknown>): Promise<IsdsError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof IsdsFailure && error.detail.kind !== "not_cms" && error.detail.kind !== "invalid_zfo") {
      return error.detail;
    }
    throw error;
  }
  throw new Error("expected a failure");
}

function clientFor(reply: Parameters<typeof recordingTransport>[0], environment: "production" | "test" = "test") {
  const recorded = recordingTransport(reply);
  const client = createIsdsClient({ environment, username: "user1", password: PASSWORD, transport: recorded.transport });
  return { client, requests: recorded.requests };
}

describe("endpoints and credentials", () => {
  test("routes each operation to its service on the chosen environment", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("MarkMessageAsDownloaded", "")), "production");
    await client.markDownloaded(messageId("123"));
    expect(requests[0]?.url).toBe("https://ws1.datovka.gov.cz/DS/dx");

    const test = clientFor(() => ok(soapOk("FindDataBox", "<p:dbResults/>", "dbStatus")));
    await test.client.findDataBox({ ic: "12345678" });
    expect(test.requests[0]?.url).toBe("https://ws1.datovka-test.gov.cz/DS/df");
  });

  test("sends the quoted empty SOAPAction declared by the ISDS SOAP 1.1 binding", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("MarkMessageAsDownloaded", "")));
    await client.markDownloaded(messageId("123"));
    expect(new Headers(requests[0]?.headers).get("SOAPAction")).toBe('""');
  });

  test("sends HTTP Basic auth and never exposes the password on the client object", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("MarkMessageAsDownloaded", "")));
    await client.markDownloaded(messageId("1"));
    const header = requests[0]?.headers["Authorization"] ?? "";
    expect(Buffer.from(header.replace("Basic ", ""), "base64").toString("utf8")).toBe(`user1:${PASSWORD}`);
    expect(JSON.stringify(client)).not.toContain(PASSWORD);
    expect(String(client)).not.toContain(PASSWORD);
    expect(Object.values(client).map(String).join()).not.toContain(PASSWORD);
  });

  test("transport failures surface a typed network error without leaking the password", async () => {
    const { client } = clientFor(() => {
      throw new TypeError(`connect failed for ${PASSWORD}`);
    });
    const error = await failureOf(() => client.ownerInfo());
    expect(error.kind).toBe("network");
    expect(JSON.stringify(error)).not.toContain(PASSWORD);
  });
});

describe("error mapping", () => {
  test("HTTP 401 is auth", async () => {
    const { client } = clientFor(() => ({ status: 401, body: "" }));
    expect(await failureOf(() => client.ownerInfo())).toEqual({ kind: "auth" });
  });

  test("other non-200 statuses are http errors", async () => {
    const { client } = clientFor(() => ({ status: 503, body: "unavailable" }));
    expect(await failureOf(() => client.ownerInfo())).toEqual({ kind: "http", status: 503 });
  });

  test("status 0001 with an expiry message is password_expired", async () => {
    const { client } = clientFor(() => ok(soapStatus("GetListOfReceivedMessages", "0001", "Authentication failed: password expired")));
    expect((await failureOf(() => client.listMessages({ direction: "received" }))).kind).toBe("password_expired");
  });

  test("status 0001 otherwise is auth", async () => {
    const { client } = clientFor(() => ok(soapStatus("GetListOfReceivedMessages", "0001", "Authentication failed")));
    expect(await failureOf(() => client.listMessages({ direction: "received" }))).toEqual({ kind: "auth" });
  });

  test("status 0009 about postal data messages says the box refuses them", async () => {
    const { client } = clientFor(() => ok(soapStatus("FindDataBox", "0009", "Do této schránky není možno poslat Poštovní datovou zprávu.")));
    expect((await failureOf(() => client.findDataBox({ dbId: boxId("abc1234") }))).kind).toBe("postal_messages_refused");
  });

  test("status 0009 about anything else stays a plain ISDS error", async () => {
    const { client } = clientFor(() => ok(soapStatus("FindDataBox", "0009", "Jiná chyba")));
    expect((await failureOf(() => client.findDataBox({ dbId: boxId("abc1234") }))).kind).toBe("isds");
  });

  test("status 1229 says the sent message has not reached the recipient yet", async () => {
    const { client } = clientFor(() => ok(soapStatus("SignedSentMessageDownload", "1229", "Zpráva dosud nebyla dodána do schránky příjemce.")));
    expect((await failureOf(() => client.downloadSignedMessage(messageId("9"), "sent"))).kind).toBe("not_delivered_yet");
  });

  test("a missing message is not_found", async () => {
    const { client } = clientFor(() => ok(soapStatus("SignedMessageDownload", "1211", "Message not found")));
    expect((await failureOf(() => client.downloadSignedMessage(messageId("9"), "received"))).kind).toBe("not_found");
  });

  test("unknown status codes carry code and message", async () => {
    const { client } = clientFor(() => ok(soapStatus("CreateMessage", "1234", "Something odd")));
    const files = [{ name: "a.pdf", mimeType: "application/pdf", bytes: new Uint8Array([1]) }];
    expect(await failureOf(() => client.createMessage({ recipient: boxId("abc1234"), annotation: "x", files }))).toEqual({
      kind: "isds",
      code: "1234",
      message: "Something odd",
    });
  });

  test("a SOAP Fault is distinct from an ISDS application status", async () => {
    const fault =
      `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault>` +
      `<faultcode>soap:Server</faultcode><faultstring>Internal failure</faultstring></soap:Fault></soap:Body></soap:Envelope>`;
    const { client } = clientFor(() => ({ status: 500, body: fault }));
    expect(await failureOf(() => client.ownerInfo())).toEqual({ kind: "soap_fault", code: "soap:Server", message: "Internal failure" });
  });

  test("garbage bodies are malformed responses", async () => {
    const { client } = clientFor(() => ok("<html>not soap</html>"));
    expect((await failureOf(() => client.ownerInfo())).kind).toBe("malformed_response");
  });
});

describe("ownerInfo", () => {
  test("returns own box id and name", async () => {
    const { client, requests } = clientFor(() =>
      ok(
        soapOk(
          "GetOwnerInfoFromLogin",
          "<p:dbOwnerInfo><p:dbID>abc1234</p:dbID><p:dbType>PFO_ADVOK</p:dbType><p:pnFirstName>Test</p:pnFirstName><p:pnLastName>Osoba</p:pnLastName></p:dbOwnerInfo>",
          "dbStatus",
        ),
      ),
    );
    const owner = await client.ownerInfo();
    expect({ ...owner, id: String(owner.id) }).toEqual({ id: "abc1234", name: "Test Osoba", type: "PFO_ADVOK" });
    expect(requests[0]?.url).toEndWith("/DS/DsManage");
    expect(requests[0]?.body).toContain(`<v20:GetOwnerInfoFromLogin><v20:dbDummy></v20:dbDummy></v20:GetOwnerInfoFromLogin>`);
  });
});

describe("listMessages", () => {
  const record = (id: string, extra = "") =>
    `<p:dmRecord><p:dmID>${id}</p:dmID><p:dbIDSender>snd0001</p:dbIDSender><p:dmSender>Odesilatel s.r.o.</p:dmSender>` +
    `<p:dbIDRecipient>rcp0002</p:dbIDRecipient><p:dmRecipient>Prijemce</p:dmRecipient><p:dmAnnotation>Vec ${id}</p:dmAnnotation>` +
    `<p:dmSenderRefNumber>SZ 1/2026</p:dmSenderRefNumber><p:dmMessageStatus>6</p:dmMessageStatus>` +
    `<p:dmDeliveryTime>2026-03-01T10:00:00.000+01:00</p:dmDeliveryTime><p:dmAcceptanceTime>2026-03-02T08:00:00.000+01:00</p:dmAcceptanceTime>${extra}</p:dmRecord>`;

  test("maps records, status and refs, and builds a paged request", async () => {
    const { client, requests } = clientFor(() =>
      ok(soapOk("GetListOfReceivedMessages", `<p:dmRecords>${record("1001")}${record("1002")}</p:dmRecords>`)),
    );
    const page = await client.listMessages({ direction: "received", from: "2026-01-01", to: "2026-03-31", offset: 0, limit: 2 });
    expect(page.messages).toHaveLength(2);
    expect(page.nextOffset).toBe(2);
    expect(page.messages[0]).toMatchObject({
      id: "1001",
      senderBoxId: "snd0001",
      recipientBoxId: "rcp0002",
      annotation: "Vec 1001",
      senderRefNumber: "SZ 1/2026",
      status: 6,
      statusText: "Doručena přihlášením",
      deliveryTime: "2026-03-01T10:00:00.000+01:00",
    });
    const body = requests[0]?.body ?? "";
    expect(requests[0]?.url).toEndWith("/DS/dx");
    expect(body).toContain(
      "<v20:GetListOfReceivedMessages><v20:dmFromTime>2026-01-01T00:00:00</v20:dmFromTime><v20:dmToTime>2026-03-31T23:59:59.999</v20:dmToTime>" +
        `<v20:dmRecipientOrgUnitNum xsi:nil="true"/><v20:dmStatusFilter>-1</v20:dmStatusFilter><v20:dmOffset>1</v20:dmOffset>` +
        "<v20:dmLimit>2</v20:dmLimit></v20:GetListOfReceivedMessages>",
    );
    expect(body).toContain(`xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`);
  });

  test("sends every element of the list request in schema order, nil where a bound is absent", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("GetListOfSentMessages", "<p:dmRecords/>")));
    await client.listMessages({ direction: "sent" });
    expect(requests[0]?.body).toContain(
      `<v20:GetListOfSentMessages><v20:dmFromTime xsi:nil="true"/><v20:dmToTime xsi:nil="true"/><v20:dmSenderOrgUnitNum xsi:nil="true"/>` +
        "<v20:dmStatusFilter>-1</v20:dmStatusFilter><v20:dmOffset>1</v20:dmOffset><v20:dmLimit>100</v20:dmLimit></v20:GetListOfSentMessages>",
    );
  });

  test("a single record and an empty list both normalise to arrays", async () => {
    const one = clientFor(() => ok(soapOk("GetListOfSentMessages", `<p:dmRecords>${record("5")}</p:dmRecords>`)));
    const page = await one.client.listMessages({ direction: "sent", limit: 10 });
    expect(page.messages.map((m) => String(m.id))).toEqual(["5"]);
    expect(page.nextOffset).toBeNull();
    expect(one.requests[0]?.body).toContain("GetListOfSentMessages");

    const none = clientFor(() => ok(soapOk("GetListOfReceivedMessages", "<p:dmRecords/>")));
    expect((await none.client.listMessages({ direction: "received" })).messages).toEqual([]);
  });

  test("reads fields from dmDm and from attributes", async () => {
    const nested = `<p:dmRecord dmID="77" dmMessageStatus="4"><p:dmDm><p:dmAnnotation>Vnoreno</p:dmAnnotation></p:dmDm></p:dmRecord>`;
    const elapsed = '<p:dmRecord dmID="78" dmMessageStatus="5"/>';
    const { client } = clientFor(() => ok(soapOk("GetListOfReceivedMessages", `<p:dmRecords>${nested}${elapsed}</p:dmRecords>`)));
    const [message, afterTenDays] = (await client.listMessages({ direction: "received" })).messages;
    expect(message).toMatchObject({ id: "77", annotation: "Vnoreno", status: 4, statusText: "Dodána do schránky adresáta" });
    expect(afterTenDays).toMatchObject({ id: "78", status: 5, statusText: "Uplynulo 10 dní bez doručení přihlášením" });
  });

  test("rejects invalid paging and dates before any request", async () => {
    const { client, requests } = clientFor(() => ok(""));
    expect((await failureOf(() => client.listMessages({ direction: "received", offset: -1 }))).kind).toBe("invalid_input");
    expect((await failureOf(() => client.listMessages({ direction: "received", limit: 5000 }))).kind).toBe("invalid_input");
    expect((await failureOf(() => client.listMessages({ direction: "received", from: "yesterday" }))).kind).toBe("invalid_input");
    expect(requests).toHaveLength(0);
  });

  test("a date-only interval includes a record from the day's last millisecond", async () => {
    const records = [
      { id: "1", delivered: "2024-02-29T23:59:59.999" },
      { id: "2", delivered: "2024-03-01T00:00:00.000" },
    ];
    const { client } = clientFor(({ body }) => {
      const end = /<v20:dmToTime>([^<]+)<\/v20:dmToTime>/.exec(body)?.[1];
      if (!end) throw new Error("Missing end of the requested interval");
      const matches = records.filter(({ delivered }) => delivered <= end).map(({ id }) => record(id)).join("");
      return ok(soapOk("GetListOfReceivedMessages", `<p:dmRecords>${matches}</p:dmRecords>`));
    });
    const page = await client.listMessages({ direction: "received", from: "2024-02-29", to: "2024-02-29" });
    expect(page.messages.map((message) => message.id)).toEqual([messageId("1")]);
  });

  test("preserves explicit local times, fractions, offsets and end-of-day midnight", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("GetListOfSentMessages", "<p:dmRecords/>")));
    for (const bound of ["2000-02-29T02:05:06", "0001-01-01T00:00:00Z", "2024-02-29T23:59:59.12345-14:00",
      "2026-10-25T02:30:00+02:00", "2024-02-29T24:00:00.000+14:00"]) {
      await client.listMessages({ direction: "sent", from: bound, to: bound });
      expect(requests.at(-1)?.body).toContain(`<v20:dmFromTime>${bound}</v20:dmFromTime><v20:dmToTime>${bound}</v20:dmToTime>`);
    }
  });

  test("refuses nonexistent dates, invalid clocks and invalid XML Schema timezone offsets before transport", async () => {
    const { client, requests } = clientFor(() => ok(""));
    for (const date of ["1900-02-29", "2026-02-31", "2026-04-31", "2026-13-01", "0000-01-01",
      "2026-01-01T25:99:00", "2026-01-01T23:59:60Z", "2026-01-01T24:00:00.001",
      "2026-01-01T12:00:00+14:01", "2026-01-01T12:00:00-15:00", "2026-01-01T12:00:00+01:60"]) {
      expect((await failureOf(() => client.listMessages({ direction: "received", to: date }))).kind).toBe("invalid_input");
    }
    expect(requests).toHaveLength(0);
  });
});

describe("downloads", () => {
  const payload = Buffer.from("zfo-bytes").toString("base64");

  test("received and sent downloads use their own operations and decode base64", async () => {
    const received = clientFor(() => ok(soapOk("SignedMessageDownload", `<p:dmSignature>${payload}</p:dmSignature>`)));
    expect(Buffer.from(await received.client.downloadSignedMessage(messageId("42"), "received")).toString()).toBe("zfo-bytes");
    expect(received.requests[0]?.body).toContain("<v20:SignedMessageDownload><v20:dmID>42</v20:dmID>");
    expect(received.requests[0]?.url).toEndWith("/DS/dz");

    const sent = clientFor(() => ok(soapOk("SignedSentMessageDownload", `<p:dmSignature>${payload}</p:dmSignature>`)));
    await sent.client.downloadSignedMessage(messageId("42"), "sent");
    expect(sent.requests[0]?.body).toContain("SignedSentMessageDownload");
  });

  test("delivery info download returns the signature bytes", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("GetSignedDeliveryInfo", `<p:dmSignature>${payload}</p:dmSignature>`)));
    expect(Buffer.from(await client.downloadSignedDeliveryInfo(messageId("42"))).toString()).toBe("zfo-bytes");
    expect(requests[0]?.body).toContain("GetSignedDeliveryInfo");
  });

  test("a 20 MB message downloads intact without the XML parser growing memory by gigabytes", async () => {
    const zfo = Buffer.alloc(20 * 1024 * 1024, 0x5a);
    const { client } = clientFor(() => ok(soapOk("SignedMessageDownload", `<p:dmSignature>\n${zfo.toString("base64")}\n</p:dmSignature>`)));
    const before = process.memoryUsage().rss;
    const bytes = await client.downloadSignedMessage(messageId("42"), "received");
    const grown = process.memoryUsage().rss - before;
    expect(Buffer.compare(Buffer.from(bytes), zfo)).toBe(0);
    expect(grown).toBeLessThan(400 * 1024 * 1024);
  });

  test("rejects incomplete or damaged signature data from a successful SOAP response", async () => {
    for (const encoded of ["SGVsbG8", "SGVs!G8=", "SGVs=bG8", "QQ==AAAA", "Q===", "QR=="]) {
      const { client } = clientFor(() => ok(soapOk("GetSignedDeliveryInfo", `<p:dmSignature>${encoded}</p:dmSignature>`)));
      expect((await failureOf(() => client.downloadSignedDeliveryInfo(messageId("42")))).kind).toBe("malformed_response");
    }
  });

  test("a response without a signature is malformed", async () => {
    const { client } = clientFor(() => ok(soapOk("SignedMessageDownload", "")));
    expect((await failureOf(() => client.downloadSignedMessage(messageId("42"), "received"))).kind).toBe("malformed_response");
  });
});

describe("findDataBox", () => {
  test("accepts v3.11 box subtypes and refuses a type outside tDbType before searching", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("FindDataBox", "<p:dbResults/>", "dbStatus")));
    await client.findDataBox({ name: "Test", type: "PFO_ZNALEC" });
    expect(requests[0]?.body).toContain("<v20:dbType>PFO_ZNALEC</v20:dbType>");
    // @ts-expect-error JavaScript callers can supply a value outside the schema.
    const error = await failureOf(() => client.findDataBox({ name: "Test", type: "SYSTEM" }));
    expect(error.kind).toBe("invalid_input");
    expect(requests).toHaveLength(1);
  });

  test("reads both XML Schema boolean spellings and preserves unknown OVM status", async () => {
    const flags = ["true", "1", "false", "0"].map((value) => `<p:dbEffectiveOVM>${value}</p:dbEffectiveOVM>`);
    flags.push('<p:dbEffectiveOVM xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="true"/>');
    const rows = flags.map((flag) => `<p:dbOwnerInfo>${flag}</p:dbOwnerInfo>`).join("");
    const { client } = clientFor(() => ok(soapOk("FindDataBox", `<p:dbResults>${rows}</p:dbResults>`, "dbStatus")));
    expect((await client.findDataBox({ name: "Test" })).map((box) => box.effectiveOvm)).toEqual([true, true, false, false, null]);
  });

  test("escapes search values and maps results", async () => {
    const results =
      `<p:dbResults><p:dbOwnerInfo><p:dbID>abc1234</p:dbID><p:dbType>PO</p:dbType><p:ic>12345678</p:ic><p:firmName>Firma &amp; syn s.r.o.</p:firmName>` +
      `<p:adCity>Praha</p:adCity><p:adStreet>Testovaci</p:adStreet><p:adNumberInStreet>5</p:adNumberInStreet><p:adZipCode>11000</p:adZipCode><p:dbState>1</p:dbState><p:dbEffectiveOVM>false</p:dbEffectiveOVM></p:dbOwnerInfo></p:dbResults>`;
    const { client, requests } = clientFor(() => ok(soapOk("FindDataBox", results, "dbStatus")));
    const boxes = await client.findDataBox({ name: `Firma <&> "x"`, type: "PO" });
    expect(requests[0]?.body).toContain("<v20:firmName>Firma &lt;&amp;&gt; &quot;x&quot;</v20:firmName>");
    const nil = (...names: string[]) => names.map((name) => `<v20:${name} xsi:nil="true"/>`).join("");
    expect(requests[0]?.body).toContain(
      `<v20:FindDataBox><v20:dbOwnerInfo>${nil("dbID")}<v20:dbType>PO</v20:dbType>${nil("ic", "pnFirstName", "pnMiddleName", "pnLastName", "pnLastNameAtBirth")}` +
        `<v20:firmName>Firma &lt;&amp;&gt; &quot;x&quot;</v20:firmName>` +
        nil("biDate", "biCity", "biCounty", "biState", "adCity", "adStreet", "adNumberInStreet", "adNumberInMunicipality", "adZipCode", "adState",
          "nationality", "email", "telNumber", "identifier", "registryCode", "dbState", "dbEffectiveOVM", "dbOpenAddressing") +
        "</v20:dbOwnerInfo></v20:FindDataBox>",
    );
    expect(requests[0]?.body).not.toContain("<&>");
    expect(boxes.map((box) => ({ ...box, id: String(box.id) }))).toEqual([
      { id: "abc1234", name: "Firma & syn s.r.o.", ic: "12345678", type: "PO", state: "1", effectiveOvm: false, address: "Testovaci 5, Praha, 11000" },
    ]);
  });

  test("requires at least one criterion", async () => {
    const { client } = clientFor(() => ok(""));
    expect((await failureOf(() => client.findDataBox({ type: "PO" }))).kind).toBe("invalid_input");
  });
});

describe("markDownloaded", () => {
  test("posts the message id to the info service", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("MarkMessageAsDownloaded", "")));
    await client.markDownloaded(messageId("555"));
    expect(requests[0]?.body).toContain("<v20:MarkMessageAsDownloaded><v20:dmID>555</v20:dmID>");
  });
});

describe("createMessage", () => {
  const pdf = (name = "zaloba.pdf") => ({ name, mimeType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) });
  const created = () => ok(soapOk("CreateMessage", "<p:dmID>8001</p:dmID>"));
  const nilFields = (...fields: string[]) => fields.map((name) => `<v20:${name} xsi:nil="true"/>`).join("");

  test("includes every required nillable field in a minimal v3.11 send envelope", async () => {
    const { client, requests } = clientFor(created);
    await client.createMessage({ recipient: boxId("abc1234"), annotation: "Test", files: [pdf()] });
    expect(requests[0]?.body).toContain(
      "<v20:dmEnvelope>" + nilFields("dmSenderOrgUnit", "dmSenderOrgUnitNum") +
      "<v20:dbIDRecipient>abc1234</v20:dbIDRecipient>" + nilFields("dmRecipientOrgUnit", "dmRecipientOrgUnitNum", "dmToHands") +
      "<v20:dmAnnotation>Test</v20:dmAnnotation>" +
      nilFields("dmRecipientRefNumber", "dmSenderRefNumber", "dmRecipientIdent", "dmSenderIdent",
        "dmLegalTitleLaw", "dmLegalTitleYear", "dmLegalTitleSect", "dmLegalTitlePar", "dmLegalTitlePoint",
        "dmPersonalDelivery", "dmAllowSubstDelivery") + "</v20:dmEnvelope>",
    );
  });

  test("builds the envelope with escaped values and main/enclosure meta types", async () => {
    const { client, requests } = clientFor(created);
    const id = await client.createMessage({
      recipient: boxId("abc1234"),
      annotation: `Podani <vec> & "navrh"`,
      recipientRefNumber: "R-1",
      senderRefNumber: "SZ 1 & 2",
      recipientIdent: "R-2",
      senderIdent: "S-2",
      toHands: "JUDr. <Test>",
      personalDelivery: true,
      allowSubstDelivery: false,
      legalTitle: { law: "99", year: "1963", sect: "1", par: "2", point: "c" },
      files: [pdf("main & first.pdf"), pdf("priloha.pdf")],
    });
    expect(String(id)).toBe("8001");
    const body = requests[0]?.body ?? "";
    expect(requests[0]?.url).toEndWith("/DS/dz");
    expect(body).toContain(
      "<v20:dmEnvelope>" + nilFields("dmSenderOrgUnit", "dmSenderOrgUnitNum") +
      "<v20:dbIDRecipient>abc1234</v20:dbIDRecipient>" + nilFields("dmRecipientOrgUnit", "dmRecipientOrgUnitNum") +
      "<v20:dmToHands>JUDr. &lt;Test&gt;</v20:dmToHands><v20:dmAnnotation>Podani &lt;vec&gt; &amp; &quot;navrh&quot;</v20:dmAnnotation>" +
      "<v20:dmRecipientRefNumber>R-1</v20:dmRecipientRefNumber><v20:dmSenderRefNumber>SZ 1 &amp; 2</v20:dmSenderRefNumber>" +
      "<v20:dmRecipientIdent>R-2</v20:dmRecipientIdent><v20:dmSenderIdent>S-2</v20:dmSenderIdent>" +
      "<v20:dmLegalTitleLaw>99</v20:dmLegalTitleLaw><v20:dmLegalTitleYear>1963</v20:dmLegalTitleYear>" +
      "<v20:dmLegalTitleSect>1</v20:dmLegalTitleSect><v20:dmLegalTitlePar>2</v20:dmLegalTitlePar><v20:dmLegalTitlePoint>c</v20:dmLegalTitlePoint>" +
      "<v20:dmPersonalDelivery>true</v20:dmPersonalDelivery><v20:dmAllowSubstDelivery>false</v20:dmAllowSubstDelivery></v20:dmEnvelope>",
    );
    expect(body).toContain(`dmFileMetaType="main" dmFileDescr="main &amp; first.pdf"`);
    expect(body).toContain(`dmFileMetaType="enclosure" dmFileDescr="priloha.pdf"`);
    expect(body).toContain(`<v20:dmEncodedContent>${Buffer.from([37, 80, 68, 70]).toString("base64")}</v20:dmEncodedContent>`);
  });

  test("refuses control, line-separator and bidi characters in the subject and references instead of sending altered text", async () => {
    const { client, requests } = clientFor(created);
    const base = { recipient: boxId("abc1234"), annotation: "ok", files: [pdf()] };
    for (const bad of ["a\u0000b", "a\nb", "a\tb", "a\u007fb", "a\u2028b", "a\u2029b", "a\u202eb", "a\u2066b", "a\u2069b"]) {
      for (const input of [{ annotation: bad }, { senderRefNumber: bad }, { senderIdent: bad }, { recipientRefNumber: bad }, { recipientIdent: bad }, { toHands: bad }]) {
        expect((await failureOf(() => client.createMessage({ ...base, ...input }))).kind).toBe("invalid_input");
      }
    }
    expect(requests).toHaveLength(0);
  });

  test("validates input before sending", async () => {
    const { client, requests } = clientFor(created);
    const base = { recipient: boxId("abc1234"), annotation: "ok", files: [pdf()] };
    const kinds = await Promise.all([
      failureOf(() => client.createMessage({ ...base, annotation: "" })),
      failureOf(() => client.createMessage({ ...base, annotation: "x".repeat(256) })),
      failureOf(() => client.createMessage({ ...base, recipientRefNumber: "x".repeat(51) })),
      failureOf(() => client.createMessage({ ...base, legalTitle: { law: "99/1963" } })),
      failureOf(() => client.createMessage({ ...base, legalTitle: { year: "unknown" } })),
      failureOf(() => client.createMessage({ ...base, files: [] })),
      failureOf(() => client.createMessage({ ...base, files: [pdf("malware.exe")] })),
      failureOf(() => client.createMessage({ ...base, files: [{ ...pdf(), mimeType: "not a mime" }] })),
      failureOf(() => client.createMessage({ ...base, files: [{ ...pdf(), bytes: new Uint8Array(101 * 1024 * 1024) }] })),
      failureOf(() => client.createMessage({ ...base, messageType: "I" })),
      failureOf(() => client.createMessage({ ...base, messageType: "O" })),
    ]);
    expect(kinds.map((error) => error.kind)).toEqual(Array(11).fill("invalid_input"));
    expect(requests).toHaveLength(0);
  });

  test("a response without dmID is malformed", async () => {
    const { client } = clientFor(() => ok(soapOk("CreateMessage", "")));
    expect((await failureOf(() => client.createMessage({ recipient: boxId("abc1234"), annotation: "x", files: [pdf()] }))).kind).toBe(
      "malformed_response",
    );
  });
});

describe("large-volume messages (VoDZ)", () => {
  const MB = 1024 * 1024;
  const file = (name: string, size: number) => ({ name, mimeType: "application/pdf", bytes: new Uint8Array(size).fill(65) });
  const uploaded = (n: number) => ok(soapOk("UploadAttachment",
    `<p:dmAttID>att-${n}</p:dmAttID><p:dmAttHash1 AttHashAlg="SHA-256">h1-${n}</p:dmAttHash1><p:dmAttHash2 AttHashAlg="SHA3-256">h2-${n}</p:dmAttHash2>`));

  test("over 20 MB the attachments are uploaded one by one to ws2 as SOAP 1.2 streams, then CreateBigMessage refers to them", async () => {
    let uploads = 0;
    const events: string[] = [];
    const { client, requests } = clientFor((request) => {
      if (request.url.endsWith("/DS/vodz") && request.body.includes("<v20:UploadAttachment>")) { events.push("upload"); return uploaded(++uploads); }
      events.push("create");
      return ok(soapOk("CreateBigMessage", "<p:dmID>9001</p:dmID>"));
    }, "production");
    const id = await client.createMessage(
      { recipient: boxId("abc1234"), annotation: "Velké podání", files: [file("podani.pdf", 15 * MB), file("priloha.pdf", 6 * MB)] },
      { beforeCreate: () => events.push("dispatch") },
    );
    expect(id).toBe(messageId("9001"));
    expect(events).toEqual(["upload", "upload", "dispatch", "create"]);
    expect(requests.map((request) => request.url)).toEqual(Array(3).fill("https://ws2.datovka.gov.cz/DS/vodz"));
    expect(requests.every((request) => request.headers["Content-Type"] === "application/soap+xml; charset=utf-8" && !("SOAPAction" in request.headers))).toBe(true);
    expect(requests.slice(0, 2).every((request) => request.streamed && request.body.includes('xmlns:soapenv="http://www.w3.org/2003/05/soap-envelope"'))).toBe(true);
    const first = requests[0]!.body;
    const encoded = /<v20:dmEncodedContent>([^<]+)<\/v20:dmEncodedContent>/.exec(first)?.[1] ?? "";
    expect(Buffer.from(encoded, "base64").equals(Buffer.alloc(15 * MB, 65))).toBe(true);
    expect(first).toContain('dmFileDescr="podani.pdf"');
    const create = requests[2]!.body;
    expect(create).toContain('<v20:dmExtFile dmFileMetaType="main" dmAttID="att-1" dmAttHash1="h1-1" dmAttHash1Alg="SHA-256" dmAttHash2="h2-1" dmAttHash2Alg="SHA3-256"/>');
    expect(create).toContain('<v20:dmExtFile dmFileMetaType="enclosure" dmAttID="att-2"');
    expect(create).not.toContain("dmEncodedContent");
  });

  test("up to 20 MB the message stays an ordinary CreateMessage on ws1", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("CreateMessage", "<p:dmID>8001</p:dmID>")), "production");
    await client.createMessage({ recipient: boxId("abc1234"), annotation: "Podání", files: [file("podani.pdf", 20 * MB)] });
    expect(requests.map((request) => request.url)).toEqual(["https://ws1.datovka.gov.cz/DS/dz"]);
  });

  test("a large-volume message has at most 100 files", async () => {
    const { client, requests } = clientFor(() => uploaded(1));
    const files = Array.from({ length: 101 }, (_, index) => file(`p${index}.pdf`, index === 0 ? 21 * MB : 1));
    expect((await failureOf(() => client.createMessage({ recipient: boxId("abc1234"), annotation: "x", files }))).kind).toBe("invalid_input");
    expect(requests).toHaveLength(0);
  });

  test("an upload without its ID or hashes is malformed and nothing is created", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("UploadAttachment", "<p:dmAttID>att-1</p:dmAttID>")));
    expect((await failureOf(() => client.createMessage({ recipient: boxId("abc1234"), annotation: "x", files: [file("a.pdf", 21 * MB)] }))).kind).toBe("malformed_response");
    expect(requests.filter((request) => request.body.includes("CreateBigMessage"))).toHaveLength(0);
  });

  test("a large-volume message answers the ordinary download with 1281 and then comes from the VoDZ service", async () => {
    const { client, requests } = clientFor((request) => request.url.endsWith("/DS/vodz")
      ? ok(soapOk("SignedSentBigMessageDownload", `<p:dmSignature>${Buffer.from("ZFO").toString("base64")}</p:dmSignature>`))
      : ok(soapStatus("SignedSentMessageDownload", "1281", "Zvolená služba není určena pro tento typ zprávy.")));
    expect(Buffer.from(await client.downloadSignedMessage(messageId("9001"), "sent")).toString()).toBe("ZFO");
    expect(requests.map((request) => /<v20:(\w+)>/.exec(request.body.slice(request.body.indexOf("<soapenv:Body>")))?.[1])).toEqual(["SignedSentMessageDownload", "SignedSentBigMessageDownload"]);
  });

  test("the message list marks a large-volume message and an initiating postal message", async () => {
    const records = `<p:dmRecords><p:dmRecord dmType="I" dmVODZ="true"><p:dmID>9001</p:dmID><p:dmAttachmentSize>40960</p:dmAttachmentSize></p:dmRecord>` +
      `<p:dmRecord><p:dmID>9002</p:dmID></p:dmRecord></p:dmRecords>`;
    const { client } = clientFor(() => ok(soapOk("GetListOfReceivedMessages", records)));
    const { messages } = await client.listMessages({ direction: "received" });
    expect(messages.map((message) => [message.id, message.largeVolume, message.messageType])).toEqual([[messageId("9001"), true, "I"], [messageId("9002"), false, null]]);
  });

  test("an initiating postal message carries dmType on the envelope", async () => {
    const { client, requests } = clientFor(() => ok(soapOk("CreateMessage", "<p:dmID>8001</p:dmID>")));
    await client.createMessage({ recipient: boxId("abc1234"), annotation: "x", files: [file("a.pdf", 10)], messageType: "I", senderRefNumber: "INIT-1" });
    expect(requests[0]!.body).toContain('<v20:dmEnvelope dmType="I">');
  });
});

describe("identifiers", () => {
  test("data box ids are 7 lowercase alphanumerics", () => {
    expect(String(parseDataBoxId(" abc1234 "))).toBe("abc1234");
    for (const bad of ["ABC1234", "abc123", "abc12345", "abc-123", ""]) expect(parseDataBoxId(bad)).toBeNull();
  });

  test("message ids are digits", () => {
    expect(String(parseMessageId(12345))).toBe("12345");
    expect(String(parseMessageId("0042"))).toBe("0042");
    for (const bad of ["", "12a", "-1", "1 2"]) expect(parseMessageId(bad)).toBeNull();
    expect(parseMessageId(-3)).toBeNull();
  });
});

describe("ISDSSearch3 fulltext search", () => {
  test("sends ISDSSearch3 to /DS/df with XSD field order and maps tdbResult2 entries", async () => {
    const body =
      `<p:totalCount>2</p:totalCount><p:currentCount>2</p:currentCount><p:position>0</p:position><p:lastPage>true</p:lastPage>` +
      `<p:dbResults>` +
      `<p:dbResult><p:dbID>abc1234</p:dbID><p:dbType>PO</p:dbType><p:dbName>ALFA s.r.o.</p:dbName><p:dbAddress>Praha 1, Revoluční 1</p:dbAddress><p:dbICO>12345678</p:dbICO><p:dbIdOVM xsi:nil="true"/><p:dbSendOptions>ALL</p:dbSendOptions></p:dbResult>` +
      `<p:dbResult><p:dbID>xy98765</p:dbID><p:dbType>OVM</p:dbType><p:dbName>Městský soud v Praze</p:dbName><p:dbAddress>Slezská 9, Praha 2</p:dbAddress><p:dbICO>00024465</p:dbICO><p:dbIdOVM>00024465</p:dbIdOVM><p:dbSendOptions>ALL</p:dbSendOptions></p:dbResult>` +
      `</p:dbResults>`;
    const { client, requests } = clientFor(() => ok(soapOk("ISDSSearch3", body)), "production");
    const result = await client.searchDataBoxes({ text: "ALFA", type: "GENERAL", scope: "PO", page: 0, pageSize: 20 });

    expect(requests[0]?.url).toBe("https://ws1.datovka.gov.cz/DS/df");
    expect(requests[0]?.body).toContain("<v20:searchText>ALFA</v20:searchText><v20:searchType>GENERAL</v20:searchType><v20:searchScope>PO</v20:searchScope><v20:page>0</v20:page><v20:pageSize>20</v20:pageSize><v20:highlighting>false</v20:highlighting>");
    expect(result.totalCount).toBe(2);
    expect(result.lastPage).toBe(true);
    expect(result.boxes).toEqual([
      { id: boxId("abc1234"), name: "ALFA s.r.o.", ic: "12345678", type: "PO", state: "ALL", effectiveOvm: false, address: "Praha 1, Revoluční 1" },
      { id: boxId("xy98765"), name: "Městský soud v Praze", ic: "00024465", type: "OVM", state: "ALL", effectiveOvm: true, address: "Slezská 9, Praha 2" },
    ]);
  });

  test("returns empty result when ISDS reports 0003 / not_found", async () => {
    const { client } = clientFor(() => ok(soapStatus("ISDSSearch3", "0003", "Nebyl nalezen žádný záznam.")));
    expect(await client.searchDataBoxes({ text: "neexistujici" })).toEqual({ boxes: [], totalCount: 0, lastPage: true });
  });
});
