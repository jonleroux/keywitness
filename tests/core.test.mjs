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
const DEAL = { action: "create", buyerName: "Jane Example", reg: "ab12 cde", dealerName: "Alton Motors", dealerPostcode: "gu341aa" };
const MANAGER = { name: "Sam Staff", email: "sam@example.com", password: "correct horse battery" };

// Keys that hold checks and counts, leaving out accounts, sessions and the access record.
const dataKeys = (t) => [...t.store.m.keys()].filter((k) => !/^(user|session|audit)\//.test(k));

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
    return {
      status: res.status,
      out: res.headers.get("content-type").includes("json") ? await res.json() : await res.arrayBuffer(),
      cookie: (res.headers.get("set-cookie") || "").split(";")[0],
    };
  };
  // The first call sets the site up with a manager and signs them in. If the session has
  // since run out (some tests move the clock on by weeks), it signs in again.
  let cookie = "";
  const signIn = async () => {
    const first = !store.m.size || ![...store.m.keys()].some((k) => k.startsWith("user/"));
    const res = await call(first ? Object.assign({ action: "setup", key: SECRET }, MANAGER)
                                 : { action: "signin", email: MANAGER.email, password: MANAGER.password });
    cookie = res.cookie;
  };
  const staff = async (body) => {
    if (!cookie) await signIn();
    let res = await call(body, { cookie });
    if (res.status === 401 && res.out.signedOut) { await signIn(); res = await call(body, { cookie }); }
    return res;
  };
  const as = (c) => (body) => call(body, { cookie: c });
  const upload = async (token, item, part, parts, bytes, type) => {
    const res = await handle(new Request("https://x/api/collect", {
      method: "POST",
      headers: { "content-type": type, "x-collect-token": token, "x-collect-item": item,
                 "x-collect-part": String(part), "x-collect-parts": String(parts) },
      body: bytes,
    }), {}, deps);
    return { status: res.status, out: await res.json() };
  };
  return { store, deps, call, staff, as, upload, tick: (ms) => { clock += ms; } };
}
const tokenOf = (check) => check.path.split("#")[1];
const ALL = { viewed: true, happy: true, proceed: true, authorise: true };

test("helpers", () => {
  assert.equal(extractPostcode("Unit 4, Mill Lane, Alton gu341aa"), "GU34 1AA");
  assert.equal(extractPostcode("no postcode"), "");
  assert.deepEqual([250, 251, 1001].map(locationVerdict), ["pass", "refer", "fail"]);
});

test("staff actions need someone to be signed in", async () => {
  const t = setup();
  for (const action of ["create", "list", "status", "revoke", "delete", "media", "usage", "legacy", "downloaded", "users", "audit", "user-add"]) {
    assert.equal((await t.call(Object.assign({}, DEAL, { action }))).status, 401, action);
  }
  // The old shared password, sent the old way, opens nothing.
  assert.equal((await t.call(DEAL, { "x-keywitness-secret": SECRET })).status, 401);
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
  assert.deepEqual(dataKeys(t), ["usage/2026-12"]);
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
  assert.equal(dataKeys(t).length, 5);                  // two checks, two tokens, one tally

  // The link runs out after 48 hours; 29 days on from that, both are still there.
  t.tick(2 * DAY + 29 * DAY);
  assert.equal((await t.staff({ action: "list" })).out.rows.length, 2);

  // Two more days and they are gone, tokens and all. Only the tally is left.
  t.tick(2 * DAY);
  const list = await t.staff({ action: "list" });
  assert.equal(list.out.rows.length, 0);
  assert.equal(list.out.retentionDays, 30);
  assert.deepEqual(dataKeys(t), ["usage/2026-12"]);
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

/* ------------------------------------------------------------------ accounts */

test("the first manager is set up once, with the set up key", async () => {
  const t = setup();
  assert.deepEqual((await t.call({ action: "auth-state" })).out, { ok: true, signedIn: false, setupNeeded: true, resetByEmail: false });

  const ask = (extra) => t.call(Object.assign({ action: "setup", key: SECRET }, MANAGER, extra));
  assert.equal((await ask({ key: "wrong" })).status, 401);
  assert.equal((await ask({ name: "Sam" })).status, 400);
  assert.equal((await ask({ email: "not an email" })).status, 400);
  assert.equal((await ask({ password: "short" })).status, 400);
  assert.equal((await ask({ password: MANAGER.email })).status, 400);

  const made = await ask();
  assert.equal(made.status, 200);
  assert.equal(made.out.user.role, "manager");
  assert.match(made.cookie, /^kw_session=[A-Za-z0-9_-]{40,}$/);

  // The password is not kept in a readable form, and nor is the session token.
  const stored = [...t.store.m.entries()].map(([k, v]) => k + v).join(" ");
  assert.ok(!stored.includes(MANAGER.password));
  assert.ok(!stored.includes(made.cookie.split("=")[1]));

  // A second go is refused, even with the key.
  assert.equal((await ask({ email: "other@example.com" })).status, 409);

  const state = await t.call({ action: "auth-state" }, { cookie: made.cookie });
  assert.equal(state.out.user.email, MANAGER.email);
  assert.equal(state.out.user.hash, undefined);
});

test("signing in, wrong passwords, lock out and signing out", async () => {
  const t = setup();
  await t.staff({ action: "list" });                    // sets the site up
  const go = (password, email) => t.call({ action: "signin", email: email || MANAGER.email, password });

  assert.equal((await go("wrong wrong wrong")).status, 401);
  assert.equal((await go(MANAGER.password, "nobody@example.com")).status, 401);
  const ok = await go(MANAGER.password, "  SAM@Example.com ");
  assert.equal(ok.status, 200);
  assert.equal((await t.as(ok.cookie)({ action: "list" })).status, 200);

  // Signing out ends that session for good.
  assert.equal((await t.as(ok.cookie)({ action: "signout" })).status, 200);
  assert.equal((await t.as(ok.cookie)({ action: "list" })).status, 401);

  // Five wrong attempts lock the account, even against the right password.
  for (let i = 0; i < 5; i++) assert.equal((await go("wrong wrong wrong")).status, 401);
  assert.equal((await go(MANAGER.password)).status, 423);
  t.tick(16 * 60000);
  assert.equal((await go(MANAGER.password)).status, 200);
});

test("a session ends after twelve hours, or two hours of nothing", async () => {
  const t = setup();
  await t.staff({ action: "list" });
  const a = (await t.call({ action: "signin", email: MANAGER.email, password: MANAGER.password })).cookie;
  t.tick(119 * 60000);
  assert.equal((await t.as(a)({ action: "list" })).status, 200);
  t.tick(121 * 60000);
  assert.equal((await t.as(a)({ action: "list" })).status, 401);

  const b = (await t.call({ action: "signin", email: MANAGER.email, password: MANAGER.password })).cookie;
  for (let i = 0; i < 7; i++) { t.tick(100 * 60000); assert.equal((await t.as(b)({ action: "list" })).status, 200, "hour " + i); }
  t.tick(100 * 60000);                                  // past twelve hours in all
  assert.equal((await t.as(b)({ action: "list" })).status, 401);
});

test("a manager adds staff, who must replace their temporary password", async () => {
  const t = setup();
  assert.equal((await t.staff({ action: "user-add", name: "Pat", email: "pat@example.com" })).status, 400);
  assert.equal((await t.staff({ action: "user-add", name: "Pat Person", email: MANAGER.email })).status, 409);
  const added = await t.staff({ action: "user-add", name: "Pat Person", email: "pat@example.com", role: "staff" });
  assert.equal(added.status, 200);
  assert.match(added.out.temporary, /^[a-z2-9]{5}-[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal(added.out.user.mustChange, true);

  // Pasted with a stray space and line break, as happens when copying from a screen.
  const signedIn = await t.call({ action: "signin", email: "pat@example.com", password: " " + added.out.temporary + "\n" });
  assert.equal(signedIn.status, 200);
  const pat = t.as(signedIn.cookie);
  // Nothing opens until the temporary password has been replaced.
  const blocked = await pat({ action: "list" });
  assert.deepEqual([blocked.status, blocked.out.mustChange], [403, true]);
  assert.equal((await pat({ action: "change-password", current: "nope", next: "a much better password" })).status, 401);
  assert.equal((await pat({ action: "change-password", current: added.out.temporary, next: "short" })).status, 400);
  assert.equal((await pat({ action: "change-password", current: added.out.temporary, next: added.out.temporary })).status, 400);
  assert.equal((await pat({ action: "change-password", current: added.out.temporary, next: "a much better password" })).status, 200);
  assert.equal((await pat({ action: "list" })).status, 200);
  // A password someone chose is compared exactly: extra spaces do not pass.
  assert.equal((await t.call({ action: "signin", email: "pat@example.com", password: " a much better password " })).status, 401);

  // Staff create and view checks under their own name, but cannot manage or delete.
  const check = (await pat(DEAL)).out.check;
  assert.equal(check.createdBy, "Pat Person");
  for (const body of [{ action: "users" }, { action: "audit" }, { action: "user-add", name: "X Y", email: "x@example.com" },
                      { action: "delete", id: check.id }, { action: "legacy", clear: true }, { action: "user-reset", id: added.out.user.id }]) {
    assert.equal((await pat(body)).status, 403, body.action);
  }
  assert.equal((await t.staff({ action: "delete", id: check.id })).status, 200);
});

test("a manager can reset, demote and remove access, but never the last manager", async () => {
  const t = setup();
  const pat = (await t.staff({ action: "user-add", name: "Pat Person", email: "pat@example.com", role: "manager" })).out;
  const me = (await t.staff({ action: "users" })).out.users.find((u) => u.email === MANAGER.email);

  // You cannot lock yourself out.
  assert.equal((await t.staff({ action: "user-update", id: me.id, disabled: true })).status, 409);
  assert.equal((await t.staff({ action: "user-update", id: me.id, role: "staff" })).status, 409);

  const first = await t.call({ action: "signin", email: "pat@example.com", password: pat.temporary });
  await t.as(first.cookie)({ action: "change-password", current: pat.temporary, next: "a much better password" });
  assert.equal((await t.as(first.cookie)({ action: "users" })).status, 200);

  // A reset signs them out everywhere and the old password stops working.
  const reset = await t.staff({ action: "user-reset", id: pat.user.id });
  assert.notEqual(reset.out.temporary, pat.temporary);
  assert.equal((await t.as(first.cookie)({ action: "users" })).status, 401);
  assert.equal((await t.call({ action: "signin", email: "pat@example.com", password: "a much better password" })).status, 401);
  const again = await t.call({ action: "signin", email: "pat@example.com", password: reset.out.temporary });
  assert.equal(again.status, 200);

  // Removing access ends their session and refuses their password.
  assert.equal((await t.staff({ action: "user-update", id: pat.user.id, disabled: true })).status, 200);
  assert.equal((await t.as(again.cookie)({ action: "change-password", current: reset.out.temporary, next: "another good password" })).status, 401);
  assert.equal((await t.call({ action: "signin", email: "pat@example.com", password: reset.out.temporary })).status, 401);

  // With Pat gone there is one manager left, and that cannot be undone from here.
  assert.equal((await t.staff({ action: "user-update", id: me.id, role: "staff" })).status, 409);
});

test("the access record says who did what, once each", async () => {
  const t = setup();
  const check = (await t.staff(DEAL)).out.check;
  for (let i = 0; i < 5; i++) await t.staff({ action: "status", id: check.id });   // the page polls
  await t.staff({ action: "downloaded", id: check.id });
  await t.staff({ action: "revoke", id: check.id });
  await t.staff({ action: "delete", id: check.id });
  await t.call({ action: "signin", email: MANAGER.email, password: "wrong wrong wrong" });

  const audit = (await t.staff({ action: "audit" })).out;
  assert.equal(audit.month, "2026-12");
  const seen = audit.lines.map((l) => l.action).sort();
  assert.deepEqual(seen, ["check-cancelled", "check-created", "check-deleted", "check-viewed", "record-downloaded", "sign-in-failed", "site-set-up"]);
  for (const line of audit.lines) assert.equal(line.name, "Sam Staff");
  const viewed = audit.lines.find((l) => l.action === "check-viewed");
  assert.deepEqual([viewed.checkId, viewed.detail], [check.id, "AB12 CDE"]);
  // The record never holds the buyer's name.
  assert.ok(!JSON.stringify(audit.lines).includes("Jane"));
});

test("a forgotten password is reset through a link sent by email", async () => {
  const t = setup();
  const sent = [];
  t.deps.sendMail = async (mail) => { sent.push(mail); };
  await t.staff({ action: "list" });                    // sets the site up
  const old = (await t.call({ action: "signin", email: MANAGER.email, password: MANAGER.password })).cookie;
  assert.equal((await t.call({ action: "auth-state" })).out.resetByEmail, true);

  const ask = (email) => t.call({ action: "reset-request", email });
  const finish = (token, password) => t.call({ action: "reset-finish", token, password });
  const tokenIn = (mail) => mail.text.match(/#reset=([A-Za-z0-9_-]+)/)[1];

  // An address with no account gets the same answer, and no email.
  assert.equal((await ask("not an email")).status, 400);
  assert.deepEqual((await ask("nobody@example.com")).out, { ok: true });
  assert.equal(sent.length, 0);

  assert.deepEqual((await ask(" SAM@example.com ")).out, { ok: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, MANAGER.email);
  assert.match(sent[0].subject, /KeyWitness/);
  assert.ok(sent[0].html.includes("https://x/#reset="));
  const first = tokenIn(sent[0]);

  // The link is not kept in a readable form.
  assert.ok(![...t.store.m.values()].join(" ").includes(first));

  // Asking again straight away sends nothing more. A little later, a new link replaces the old.
  await ask(MANAGER.email);
  assert.equal(sent.length, 1);
  t.tick(3 * 60000);
  await ask(MANAGER.email);
  assert.equal(sent.length, 2);
  const token = tokenIn(sent[1]);
  assert.equal((await finish(first, "a brand new password")).status, 410);

  assert.equal((await finish("x".repeat(43), "a brand new password")).status, 410);
  assert.equal((await finish(token, "short")).status, 400);
  assert.equal((await finish(token, MANAGER.password)).status, 400);      // not the one just used

  const done = await finish(token, "a brand new password");
  assert.equal(done.status, 200);
  assert.equal((await t.as(done.cookie)({ action: "list" })).status, 200); // signed in
  assert.equal((await t.as(old)({ action: "list" })).status, 401);         // other browsers are not
  assert.equal((await finish(token, "yet another password")).status, 410); // works once
  assert.equal((await t.call({ action: "signin", email: MANAGER.email, password: MANAGER.password })).status, 401);
  assert.equal((await t.call({ action: "signin", email: MANAGER.email, password: "a brand new password" })).status, 200);

  const audit = (await t.as(done.cookie)({ action: "audit" })).out.lines.map((l) => l.action);
  assert.equal(audit.filter((a) => a === "reset-link-sent").length, 2);
  assert.equal(audit.filter((a) => a === "password-reset-by-email").length, 1);
});

test("an emailed link runs out, unlocks a locked account, and is withdrawn by any other password change", async () => {
  const t = setup();
  const sent = [];
  t.deps.sendMail = async (mail) => { sent.push(mail); };
  await t.staff({ action: "list" });
  const ask = () => t.call({ action: "reset-request", email: MANAGER.email });
  const finish = (token, password) => t.call({ action: "reset-finish", token, password });
  const latest = () => sent[sent.length - 1].text.match(/#reset=([A-Za-z0-9_-]+)/)[1];

  await ask();
  t.tick(31 * 60000);
  assert.equal((await finish(latest(), "a brand new password")).status, 410);

  // Changing the password in the ordinary way cancels a link still waiting.
  await ask();
  const waiting = latest();
  assert.equal((await t.staff({ action: "change-password", current: MANAGER.password, next: "changed by hand 123" })).status, 200);
  assert.equal((await finish(waiting, "a brand new password")).status, 410);

  // A locked account can be rescued by its owner.
  t.tick(3 * 60000);
  for (let i = 0; i < 5; i++) await t.call({ action: "signin", email: MANAGER.email, password: "wrong wrong wrong" });
  assert.equal((await t.call({ action: "signin", email: MANAGER.email, password: "changed by hand 123" })).status, 423);
  await ask();
  assert.equal((await finish(latest(), "a brand new password")).status, 200);
  assert.equal((await t.call({ action: "signin", email: MANAGER.email, password: "a brand new password" })).status, 200);
});

test("without an email key the site says so, and a failed send still gives the same answer", async () => {
  const t = setup();
  await t.staff({ action: "list" });
  assert.equal((await t.call({ action: "reset-request", email: MANAGER.email })).status, 503);
  t.deps.sendMail = async () => { throw new Error("down"); };
  assert.deepEqual((await t.call({ action: "reset-request", email: MANAGER.email })).out, { ok: true });
});
