// The owner's summary of checks completed by each client, for invoicing. See ../lib/owner.mjs.

import { handleOwner } from "../lib/owner.mjs";
import { openStore, retentionSetting } from "../lib/store.mjs";

export default async (request) =>
  handleOwner(request, {
    store: openStore(),
    ownerKey: process.env.KEYWITNESS_OWNER_KEY,
    siteName: process.env.KEYWITNESS_CLIENT_NAME,
    retentionDays: retentionSetting(),
  });

export const config = { path: "/api/owner" };
