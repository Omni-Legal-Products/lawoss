export type IsdsEnvironment = "production" | "test";

export const BASE_URLS: Readonly<Record<IsdsEnvironment, string>> = {
  production: "https://ws1.datovka.gov.cz",
  test: "https://ws1.datovka-test.gov.cz",
};

export const ISDS_NAMESPACE = "http://isds.czechpoint.cz/v20";

export const SERVICE_PATHS = {
  dmOperations: "/DS/dz",
  dmInfo: "/DS/dx",
  dbSearch: "/DS/df",
  dbAccess: "/DS/DsManage",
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
  CreateMessage: "dmOperations",
} as const satisfies Record<string, ServiceName>;

export type OperationName = keyof typeof OPERATIONS;

export function operationUrl(environment: IsdsEnvironment, operation: OperationName): string {
  return `${BASE_URLS[environment]}${SERVICE_PATHS[OPERATIONS[operation]]}`;
}
