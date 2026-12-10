// The KeyWitness API: issuing links, receiving what the buyer sends, and handing it to
// staff. The work is in ../lib/core.mjs, kept apart so it can be tested without a store.

import { getStore } from "@netlify/blobs";
import { handle, geocodePostcode } from "../lib/core.mjs";

// Evidence is held in Frankfurt, not in Netlify's default United States region. Every call
// that opens this store must name the same region, or it would look in the wrong place.
const STORE_REGION = "eu-central-1";

export default async (request, context) =>
  handle(request, context, {
    store: getStore({ name: "keywitness-checks", consistency: "strong", region: STORE_REGION }),
    // Where evidence was kept before the move to Frankfurt. Used only by the staff
    // "clear old storage" action, so that nothing is left behind in the United States.
    // Opened exactly as it was then, with no region, so it reaches the same place.
    legacyStore: getStore({ name: "keywitness-checks", consistency: "strong" }),
    secret: process.env.KEYWITNESS_SHARED_SECRET,
    geocode: geocodePostcode,
    now: () => new Date().toISOString(),
  });

// The function runs in Netlify's default region. Choosing a function region needs a paid
// Netlify plan; add region: "fra" here once the site is on one.
export const config = { path: "/api/collect" };
