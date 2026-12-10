// Runs once a day and deletes every check, with its photographs, video and location, that
// is past its retention period. The staff list does the same on the way, as a backstop.

import { purgeExpired } from "../lib/core.mjs";
import { openStore, retentionSetting } from "../lib/store.mjs";

export default async () => {
  const removed = await purgeExpired({
    store: openStore(),
    retentionDays: retentionSetting(),
    now: () => new Date().toISOString(),
  });
  console.log("Retention clear-out removed " + removed + " checks.");
};

export const config = { schedule: "@daily" };
