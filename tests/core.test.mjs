// Checks over the KeyWitness server code, run against a fake store.
//
//     node --test tests/core.test.mjs
//
// Nothing here touches the network or a real store.

import test from "node:test";
import assert from "node:assert/strict";
import { handle, extractPostcode, locationVerdict, retentionDays, deleteAfter } from "../netlify/lib/core.mjs";

function fakeStore() {
  const m = new Map();
  return {
    m,
    async get(key, opts) {
      if (!m.has(key)) return null;
      const v = m.get(key);
      return opts && opts.type === "json" ? JSON.parse(v) : v;
    },
    async setJSON(key, value) { m.set(key, JSON.stringify(value)); },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
    async list({ prefix }) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}

const SECRET = "s3cret";
const DEAL = { action: "create", buyerName: "Jane Example", reg: "ab12 cde", dealerName: "Alton Motors", dealerPostcode: "gu341aa", by: "Sam Staff" };

function setup() {
  const store = fakeStore();
  let clock = Date.parse("2026-12-08T10:00:00Z");
  const deps = {
    store, secret: SECRET,
    geocode: async (pc) => (pc === "GU34 1AA" ? { lat: 51.1494, lng: -0.975, postcode: pc } : null),
    now: () => new Date(clock).toISOString(),
  };
  const call = async (body, headers) => {
    const res = await handle(new Request("https://x/api/collect", {
      method: "POST", headers: Object.assign({ "content-type": "application/json" }, headers || {}),
      body: JSON.stringify(body),
    }), { geo: { city: "Alton", country: { name: "United Kingdom" } } }, deps);
    return { status: res.status, out: res.headers.get("content-type").includes("json") ? await res.json() : await res.arrayBuffer() };
  };
  const staff = (body) => call(body, { "x-keywitness-secret": SECRET });
  const upload = async (token, item, part, parts, bytes, type) => {
    const res = await handle(new Request("https://x/api/collect", {
      method: "POST",
      headers: { "content-type": type, "x-collect-token": token, "x-collect-item": item,
                 "x-collect-part": String(part), "x-collect-parts": String(parts) },
      body: bytes,
    }), {}, deps);
    return { status: res.status, out: await res.json() };
  };
  return { store, deps, call, staff, upload, tick: (ms) => { clock += ms; } };
}
const tokenOf = (check) => check.path.split("#")[1];
const ALL = { viewed: true, happy: true, proceed: true, authorise: true };

test("helpers", () => {
  assert.equal(extractPostcode("Unit 4, Mill Lane, Alton gu341aa"), "GU34 1AA");
  assert.equal(extractPostcode("no postcode"), "");
  assert.deepEqual([250, 251, 1001].map(locationVerdict), ["pass", "refer", "fail"]);
});

test("staff actions need the staff secret", async () => {
  const t = setup();
  for (const action of ["create", "list", "status", "revoke", "delete", "media"]) {
    assert.equal((await t.call(Object.assign({}, DEAL, { action }))).status, 401, action);
  }
});

test("creating a check validates what it is given", async () => {
  const t = setup();
  assert.equal((await t.staff(Object.assign({}, DEAL, { buyerName: " " }))).status, 400);
  assert.equal((await t.staff(Object.assign({}, DEAL, { reg: "" }))).status, 400);
  assert.equal((await t.staff(Object.assign({}, DEAL, { dealerName: "" }))).status, 400);
  assert.equal((await t.staff(Object.assign({}, DEAL, { dealerPostcode: "nope" }))).status, 400);
  assert.equal((await t.staff(Object.assign({}, DEAL, { dealerPostcode: "ZZ99 9ZZ" }))).status, 400);
  const made = (await t.staff(DEAL)).out.check;
  assert.equal(made.reg, "AB12 CDE");
  assert.equal(made.postcode, "GU34 1AA");
  assert.equal(made.state, "sent");
});

test("the whole journey, and what the buyer is and is not told", async () => {
  const t = setup();
  const made = (await t.staff(DEAL)).out.check;
  const token = tokenOf(made);

  const opened = await t.call({ action: "open", token });
  assert.deepEqual(Object.keys(opened.out).sort(), ["completed", "consented", "dealerName", "done", "firstName", "lenderName", "ok"]);
  assert.equal(opened.out.lenderName, "");
  assert.equal(opened.out.dealerName, "Alton Motors");
  assert.equal(opened.out.firstName, "Jane");

  assert.equal((await t.call({ action: "location", token, lat: 51.15, lng: -0.975 })).status, 409);   // no consent yet
  await t.call({ action: "consent", token });
  const loc = await t.call({ action: "location", token, lat: 51.15, lng: -0.975, accuracy: 12 });
  assert.deepEqual(Object.keys(loc.out).sort(), ["done", "ok"]);   // no distance, no verdict

  const jpeg = new Uint8Array([1, 2, 3]);
  for (const item of ["selfie", "plate", "premises"]) {
    assert.equal((await t.upload(token, item, 0, 1, jpeg, "image/jpeg")).status, 200);
  }
  assert.equal((await t.upload(token, "v5c", 0, 1, jpeg, "image/jpeg")).status, 400);
  assert.equal((await t.upload(token, "selfie", 0, 1, jpeg, "text/html")).status, 415);
  assert.equal((await t.upload(token, "video", 0, 2, jpeg, "video/mp4")).status, 409);   // no code yet

  const code = (await t.call({ action: "code", token })).out.code;
  assert.match(code, /^\d{4}$/);
  await t.upload(token, "video", 0, 2, new Uint8Array([9, 9]), "video/mp4");
  await t.upload(token, "video", 1, 2, new Uint8Array([8]), "video/mp4");
  assert.equal((await t.call({ action: "complete", token })).status, 409);                // no confirmations
  assert.equal((await t.call({ action: "complete", token, confirm: ALL })).status, 200);
  assert.equal((await t.upload(token, "selfie", 0, 1, jpeg, "image/jpeg")).status, 409);  // closed for good

  const seen = (await t.staff({ action: "status", id: made.id })).out.check;
  assert.equal(seen.state, "completed");
  assert.equal(seen.path, "");                       // a used link is not handed back
  assert.equal(seen.location.verdict, "pass");
  assert.equal(seen.network.city, "Alton");
  assert.equal(seen.code, code);
  assert.equal(seen.items.video.parts, 2);
  assert.equal(seen.confirmed.authorise, true);

  const part = await t.staff({ action: "media", id: made.id, item: "video", part: 1 });
  assert.deepEqual([...new Uint8Array(part.out)], [8]);

  const rows = (await t.staff({ action: "list" })).out.rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].verdict, "pass");
  assert.equal(rows[0].token, undefined);
});

test("a demonstration can be given in a lender's name", async () => {
  const t = setup();
  const made = (await t.staff(Object.assign({}, DEAL, { lenderName: "  Example   Bank " }))).out.check;
  assert.equal(made.lenderName, "Example Bank");
  assert.equal((await t.call({ action: "open", token: tokenOf(made) })).out.lenderName, "Example Bank");
});

test("links expire, can be switched off, and bad tokens are refused", async () => {
  const t = setup();
  const a = (await t.staff(DEAL)).out.check, b = (await t.staff(DEAL)).out.check;
  await t.staff({ action: "revoke", id: a.id });
  assert.equal((await t.call({ action: "open", token: tokenOf(a) })).status, 410);
  assert.equal((await t.call({ action: "open", token: "nope" })).status, 404);
  assert.equal((await t.call({ action: "open", token: "A".repeat(32) })).status, 404);
  assert.equal((await t.staff({ action: "status", id: "../etc" })).status, 404);
  t.tick(49 * 3600000);
  assert.equal((await t.call({ action: "open", token: tokenOf(b) })).status, 410);
  assert.equal((await t.staff({ action: "status", id: b.id })).out.check.state, "expired");
});

test("a far-away phone fails, and deleting a check removes every trace", async () => {
  const t = setup();
  const made = (await t.staff(DEAL)).out.check, token = tokenOf(made);
  await t.call({ action: "consent", token });
  await t.call({ action: "location", token, lat: 53.48, lng: -2.24, accuracy: 20 });
  await t.upload(token, "selfie", 0, 1, new Uint8Array([1]), "image/jpeg");
  assert.equal((await t.staff({ action: "status", id: made.id })).out.check.location.verdict, "fail");
  await t.staff({ action: "delete", id: made.id });
  // Nothing about the buyer is left. Only the month's running count remains, which holds numbers alone.
  assert.deepEqual([...t.store.m.keys()], ["usage/2026-12"]);
  assert.equal((await t.call({ action: "open", token })).status, 404);
});

test("clearing old storage empties the old store and leaves the current one alone", async () => {
  const t = setup();
  const made = await t.staff(DEAL);
  assert.equal(made.status, 200);

  const legacy = fakeStore();
  await legacy.setJSON("check/oldone1", { id: "oldone1" });
  await legacy.set("media/oldone1/selfie/0", "bytes");
  await legacy.setJSON("token/abc", { id: "oldone1" });
  t.deps.legacyStore = legacy;

  // Needs the staff secret.
  assert.equal((await t.call({ action: "legacy", clear: true })).status, 401);
  assert.equal(legacy.m.size, 3);

  // Asking without clear only counts.
  const seen = await t.staff({ action: "legacy" });
  assert.deepEqual([seen.out.checks, seen.out.remaining], [1, 3]);
  assert.equal(legacy.m.size, 3);

  const done = await t.staff({ action: "legacy", clear: true });
  assert.deepEqual([done.out.removed, done.out.remaining], [3, 0]);
  assert.equal(legacy.m.size, 0);

  // The current store still has the check made above.
  const list = await t.staff({ action: "list" });
  assert.equal(list.out.rows.length, 1);
});

test("checks are deleted after the retention period, and the monthly count survives", async () => {
  const t = setup();
  t.deps.retentionDays = "30";
  const DAY = 86400000;

  const first = (await t.staff(DEAL)).out.check;       // never completed
  const second = (await t.staff(DEAL)).out.check;
  assert.equal(t.store.m.size, 5);                      // two checks, two tokens, one tally

  // The link runs out after 48 hours; 29 days on from that, both are still there.
  t.tick(2 * DAY + 29 * DAY);
  assert.equal((await t.staff({ action: "list" })).out.rows.length, 2);

  // Two more days and they are gone, tokens and all. Only the tally is left.
  t.tick(2 * DAY);
  const list = await t.staff({ action: "list" });
  assert.equal(list.out.rows.length, 0);
  assert.equal(list.out.retentionDays, 30);
  assert.deepEqual([...t.store.m.keys()], ["usage/2026-12"]);
  assert.equal((await t.staff({ action: "status", id: first.id })).status, 404);
  assert.equal((await t.staff({ action: "status", id: second.id })).status, 404);

  const usage = await t.staff({ action: "usage" });
  assert.deepEqual(usage.out.months, [{ month: "2026-12", created: 2, completed: 0 }]);

  // The count is for staff only.
  assert.equal((await t.call({ action: "usage" })).status, 401);
});

test("the retention setting falls back to 30 days when it is missing or silly", () => {
  assert.deepEqual([undefined, "", "0", "abc", "90", "99999"].map((v) => retentionDays({ retentionDays: v })), [30, 30, 30, 30, 90, 30]);
  assert.equal(deleteAfter({ completedAt: "2026-12-10T10:00:00.000Z", expiresAt: "2026-12-09T00:00:00.000Z" }, 30), "2027-01-09T10:00:00.000Z");
});
