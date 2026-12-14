// Checks over the owner summary, run against a fake store and fake sites.
//
//     node --test tests/owner.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { handleOwner, siteAddress } from "../netlify/lib/owner.mjs";

function fakeStore(seed) {
  const m = new Map(Object.entries(seed || {}).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    m,
    async get(key, opts) { if (!m.has(key)) return null; const v = m.get(key); return opts && opts.type === "json" ? JSON.parse(v) : v; },
    async setJSON(key, value) { m.set(key, JSON.stringify(value)); },
    async list({ prefix }) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}

const KEY = "owner-key-for-tests";

function setup(extra) {
  const store = fakeStore({
    "usage/2026-11": { created: 12, completed: 9 },
    "usage/2026-12": { created: 41, completed: 38 },
    "check/abc123": { buyerName: "Jane Example" },
    "user/0123456789ab": { name: "Sam Staff", email: "sam@example.com" },
  });
  const asked = [];
  const deps = Object.assign({
    store, ownerKey: KEY, siteName: "Home Brokers", retentionDays: "30",
    ask: async (address, key) => {
      asked.push([address, key]);
      if (address.includes("down")) return { ok: false, error: "That site could not be reached." };
      return { ok: true, months: [{ month: "2026-12", created: 5, completed: 4 }], retentionDays: 90 };
    },
  }, extra || {});
  const call = async (body, key) => {
    const res = await handleOwner(new Request("https://x/api/owner", {
      method: "POST", headers: Object.assign({ "content-type": "application/json" }, key === undefined ? { "x-keywitness-owner": KEY } : key ? { "x-keywitness-owner": key } : {}),
      body: JSON.stringify(body),
    }), deps);
    return { status: res.status, out: await res.json() };
  };
  return { store, call, asked };
}

test("it is off unless the site has an owner key, and needs the right one", async () => {
  assert.equal((await setup({ ownerKey: undefined }).call({ action: "usage" })).status, 404);
  const t = setup();
  assert.equal((await t.call({ action: "usage" }, "")).status, 401);
  assert.equal((await t.call({ action: "usage" }, "wrong")).status, 401);
  assert.equal((await t.call({ action: "summary" }, "wrong")).status, 401);
  assert.equal((await t.call({ action: "usage" })).status, 200);
});

test("a site reports its monthly counts and nothing else", async () => {
  const t = setup();
  const out = (await t.call({ action: "usage" })).out;
  assert.deepEqual(out, { ok: true, retentionDays: 30, months: [
    { month: "2026-12", created: 41, completed: 38 },
    { month: "2026-11", created: 12, completed: 9 },
  ] });
  const text = JSON.stringify(out);
  assert.ok(!text.includes("Jane") && !text.includes("sam@"));
});

test("the summary gathers this site and every listed site", async () => {
  const t = setup();
  assert.equal((await t.call({ action: "site-add", name: "", address: "a.netlify.app" })).status, 400);
  assert.equal((await t.call({ action: "site-add", name: "Bad", address: "http://insecure.example.com" })).status, 400);
  assert.equal((await t.call({ action: "site-add", name: "Alpha Finance", address: "alpha-kw.netlify.app/some/page" })).status, 200);
  assert.equal((await t.call({ action: "site-add", name: "Alpha again", address: "https://alpha-kw.netlify.app" })).status, 409);
  assert.equal((await t.call({ action: "site-add", name: "Beta Brokers", address: "https://down.example.com" })).status, 200);

  const sum = (await t.call({ action: "summary" })).out.sites;
  assert.deepEqual(sum.map((x) => [x.name, x.ok]), [["Home Brokers", true], ["Alpha Finance", true], ["Beta Brokers", false]]);
  assert.equal(sum[0].months[0].completed, 38);
  assert.deepEqual([sum[1].months[0].completed, sum[1].retentionDays], [4, 90]);
  assert.match(sum[2].error, /could not be reached/);
  // The other sites are asked with the same key, at their plain address.
  assert.deepEqual(t.asked, [["https://alpha-kw.netlify.app", KEY], ["https://down.example.com", KEY]]);

  assert.equal((await t.call({ action: "site-remove", address: "https://down.example.com" })).status, 200);
  assert.equal((await t.call({ action: "summary" })).out.sites.length, 2);
});

test("site addresses are tidied, and only https ones are accepted", () => {
  assert.deepEqual(["alpha.netlify.app", " https://Alpha.netlify.app/x?y ", "http://alpha.netlify.app", "localhost", "", "not a site"].map(siteAddress),
    ["https://alpha.netlify.app", "https://alpha.netlify.app", "", "", "", ""]);
});
