// Where KeyWitness keeps its evidence, in one place so every function agrees.

import { getStore } from "@netlify/blobs";

// Evidence is held in Frankfurt, not in Netlify's default United States region. Every call
// that opens this store must name the same region, or it would look in the wrong place.
const STORE_REGION = "eu-central-1";

export const openStore = () => getStore({ name: "keywitness-checks", consistency: "strong", region: STORE_REGION });

// Where evidence was kept before the move to Frankfurt. Used only by the staff "clear old
// storage" action. Opened exactly as it was then, with no region, so it reaches the same place.
export const openLegacyStore = () => getStore({ name: "keywitness-checks", consistency: "strong" });

// How many days a check is kept after it is completed. Set per client with the
// KEYWITNESS_RETENTION_DAYS setting on their Netlify site; 30 if it is not set.
export const retentionSetting = () => process.env.KEYWITNESS_RETENTION_DAYS;
