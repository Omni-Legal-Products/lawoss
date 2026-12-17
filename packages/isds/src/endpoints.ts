export type IsdsEnvironment = "production" | "test";

export const BASE_URLS: Readonly<Record<IsdsEnvironment, string>> = {
  production: "https://ws1.datovka.gov.cz",
  test: "https://ws1.datovka-test.gov.cz",
};

/** Large-volume messages (VoDZ) have their own SOAP 1.2 service on ws2, still with name and password. */
export const VODZ_BASE_URLS: Readonly<Record<IsdsEnvironment, string>> = {
  production: "https://ws2.datovka.gov.cz",
  test: "https://ws2.datovka-test.gov.cz",
};

export const ISDS_NAMESPACE = "http://isds.czechpoint.cz/v20";

export const SERVICE_PATHS = {
  dmOperations: "/DS/dz",
  dmInfo: "/DS/dx",
  dbSearch: "/DS/df",
  dbAccess: "/DS/DsManage",
  vodz: "/DS/vodz",
} as const;

export type ServiceName = keyof typeof SERVICE_PATHS;

export const OPERATIONS = {
  GetOwnerInfoFromLogin: "dbAccess",
  GetListOfReceivedMessages: "dmInfo",
  GetListOfSentMessages: "dmInfo",
  SignedMessageDownload: "dmOperations",
  SignedSentMessageDownload: "dmOperations",
  GetSignedDeliveryInfo: "dmInfo",
  MarkMessageAsDownloaded: "dmInfo",
  FindDataBox: "dbSearch",
  ISDSSearch3: "dbSearch",
  CreateMessage: "dmOperations",
  UploadAttachment: "vodz",
  CreateBigMessage: "vodz",
  SignedBigMessageDownload: "vodz",
  SignedSentBigMessageDownload: "vodz",
} as const satisfies Record<string, ServiceName>;

export type OperationName = keyof typeof OPERATIONS;

export const isVodzOperation = (operation: OperationName): boolean => OPERATIONS[operation] === "vodz";

export function operationUrl(environment: IsdsEnvironment, operation: OperationName): string {
  const base = isVodzOperation(operation) ? VODZ_BASE_URLS : BASE_URLS;
  return `${base[environment]}${SERVICE_PATHS[OPERATIONS[operation]]}`;
}
