// The KeyWitness API: issuing links, receiving what the buyer sends, and handing it to
// staff. The work is in ../lib/core.mjs, kept apart so it can be tested without a store.

import { getStore } from "@netlify/blobs";
import { handle, geocodePostcode } from "../lib/core.mjs";

export default async (request, context) =>
  handle(request, context, {
    store: getStore({ name: "keywitness-checks", consistency: "strong" }),
    secret: process.env.KEYWITNESS_SHARED_SECRET,
    geocode: geocodePostcode,
    now: () => new Date().toISOString(),
  });

export const config = { path: "/api/collect" };
