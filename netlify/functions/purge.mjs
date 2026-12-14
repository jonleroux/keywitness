// Runs once a day and deletes every check, with its photographs, video and location, that
// is past its retention period. The staff list does the same on the way, as a backstop.
// It also tidies away expired sign in sessions and old access record lines.

import { purgeExpired } from "../lib/core.mjs";
import { tidyAccounts } from "../lib/accounts.mjs";
import { openStore, retentionSetting } from "../lib/store.mjs";

export default async () => {
  const store = openStore();
  const now = () => new Date().toISOString();
  const removed = await purgeExpired({ store, retentionDays: retentionSetting(), now });
  // Also clears sessions that have run out and access record lines over a year old.
  await tidyAccounts(store, now());
  console.log("Retention clear-out removed " + removed + " checks.");
};

export const config = { schedule: "@daily" };
