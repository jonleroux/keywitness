// The KeyWitness API: issuing links, receiving what the buyer sends, and handing it to
// staff. The work is in ../lib/core.mjs, kept apart so it can be tested without a store.

import { handle, geocodePostcode } from "../lib/core.mjs";
import { openStore, openLegacyStore, retentionSetting } from "../lib/store.mjs";
import { resendSender } from "../lib/mail.mjs";

export default async (request, context) =>
  handle(request, context, {
    store: openStore(),
    legacyStore: openLegacyStore(),
    retentionDays: retentionSetting(),
    secret: process.env.KEYWITNESS_SHARED_SECRET,
    geocode: geocodePostcode,
    // Forgotten password emails. Without a key the site sends none and says so.
    sendMail: resendSender(process.env.RESEND_API_KEY),
    now: () => new Date().toISOString(),
  });

// The function runs in Netlify's default region. Choosing a function region needs a paid
// Netlify plan; add region: "fra" here once the site is on one.
export const config = { path: "/api/collect" };
