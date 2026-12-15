import { z } from "zod";

// The ISDS v20 schema uses XML Schema 1.0, whose calendar starts at year 0001 for positive years.
export const isdsDay = z.iso.date().regex(/^(?!0000)/, "The ISDS date must have a positive year");
