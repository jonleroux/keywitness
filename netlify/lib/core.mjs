// KeyWitness: the server side of a handover check.
//
// On collection day a lender or broker sends the buyer a one-time link. Standing at the
// dealership with the vehicle, the buyer shares their location, takes a selfie,
// photographs the number plate and the dealer's premises, records a short walk-around
// video while saying a code aloud, and ticks four confirmations. This file issues the
// link, takes the evidence in, and hands it to staff.
//
// Things worth knowing before changing it:
//
//   - The buyer's phone is never told where it is supposed to be. The dealer's location
//     stays on the server, the distance is worked out here, and the buyer hears only
//     "location captured". Somebody probing the page learns nothing from it.
//   - Only the location is scored, because a distance is arithmetic. Whether the face is
//     the buyer's and the plate is the right plate are for a person to judge.
//   - Media arrives in small parts. A function request is capped at a few megabytes and a
//     phone video is not, so the page slices it and the parts are stored as sent.
//   - A finished check is closed. The link works once, so what staff review is what the
//     buyer sent on the day.
//
// The store is passed in rather than imported so the tests can hand over a fake.

import { randomBytes } from "node:crypto";
import { OPEN_ACTIONS, ACCOUNT_ACTIONS, openAction, accountAction, whoIs, record, firstOpening } from "./accounts.mjs";

export const CHECK_PREFIX = "check/";     // check/<id>                 the record
export const TOKEN_PREFIX = "token/";     // token/<token>              { id }
export const MEDIA_PREFIX = "media/";     // media/<id>/<item>/<part>
export const USAGE_PREFIX = "usage/";     // usage/<YYYY-MM>            { created, completed }

export const LINK_HOURS = 48;
export const PASS_METRES = 250;
export const REFER_METRES = 1000;
export const MAX_PART_BYTES = 3 * 1024 * 1024;
export const MAX_PARTS = 12;
export const LIST_LIMIT = 200;
export const DEFAULT_RETENTION_DAYS = 30;
export const LEGACY_BATCH = 150;      // old-region entries deleted per request

// What the buyer ticks on the last screen. All four, or the check is not complete.
export const CONFIRMATIONS = ["viewed", "happy", "proceed", "authorise"];

export const ITEMS = {
  selfie: ["image/jpeg"],
  plate: ["image/jpeg"],
  premises: ["image/jpeg"],
  video: ["video/mp4", "video/webm"],
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/* ------------------------------------------------------------------ small helpers */

export function extractPostcode(text) {
  const found = String(text || "").toUpperCase().match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g);
  if (!found) return "";
  const raw = found[found.length - 1].replace(/\s+/g, "");
  return raw.slice(0, -3) + " " + raw.slice(-3);
}

export function metresBetween(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180;
  const x = (lat2 - lat1) * r, y = (lng2 - lng1) * r;
  const h = Math.sin(x / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(y / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// A postcode is a street or a trading estate, not a front door, so "pass" means "in the
// right place to the precision we have". The staff console says so beside the result.
export function locationVerdict(distance) {
  if (distance <= PASS_METRES) return "pass";
  if (distance <= REFER_METRES) return "refer";
  return "fail";
}

export async function geocodePostcode(postcode) {
  const res = await fetch("https://api.postcodes.io/postcodes/" + encodeURIComponent(postcode));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("the postcode service answered " + res.status);
  const out = await res.json();
  if (!out || !out.result) return null;
  return { lat: out.result.latitude, lng: out.result.longitude, postcode: out.result.postcode };
}

const clean = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const firstName = (name) => clean(name, 80).split(" ")[0] || "";

async function listKeys(s, prefix) {
  const out = await s.list({ prefix });
  return ((out && out.blobs) || []).map((b) => b.key);
}

/* ------------------------------------------------------------------ views */

function stateOf(rec, now) {
  if (rec.revokedAt) return "revoked";
  if (rec.completedAt) return "completed";
  if (now > rec.expiresAt) return "expired";
  if (rec.consentAt) return "in progress";
  if (rec.openedAt) return "opened";
  return "sent";
}

function doneMap(rec) {
  const items = rec.items || {};
  return {
    location: !!rec.location,
    selfie: !!items.selfie,
    plate: !!items.plate,
    premises: !!items.premises,
    video: !!items.video,
  };
}

// What the buyer's phone is allowed to know: their first name, the dealer they are
// buying from (which they know already, and which they confirm on the last screen), and
// how far through they are. Never where the dealer is, and never a result.
function buyerView(rec, now) {
  return {
    ok: true,
    firstName: rec.firstName,
    dealerName: rec.dealerName,
    // Only set on a demonstration site. Empty means "use the name in brand.js".
    lenderName: rec.lenderName || "",
    consented: !!rec.consentAt,
    completed: stateOf(rec, now) === "completed",
    done: doneMap(rec),
  };
}

function summaryView(rec, now) {
  return {
    id: rec.id,
    state: stateOf(rec, now),
    reference: rec.reference,
    buyerName: rec.buyerName,
    reg: rec.reg,
    dealerName: rec.dealerName,
    lenderName: rec.lenderName || "",
    postcode: rec.target.postcode,
    createdAt: rec.createdAt,
    createdBy: rec.createdBy,
    completedAt: rec.completedAt || "",
    verdict: rec.location ? rec.location.verdict : "",
  };
}

function staffView(rec, now) {
  const live = ["sent", "opened", "in progress"].includes(stateOf(rec, now));
  return Object.assign(summaryView(rec, now), {
    // The link is only handed back while it can still be used.
    path: live ? "/collect/#" + rec.token : "",
    expiresAt: rec.expiresAt,
    openedAt: rec.openedAt || "",
    consentAt: rec.consentAt || "",
    location: rec.location || null,
    network: rec.network || null,
    device: rec.device || "",
    code: rec.code || "",
    codeAt: rec.codeAt || "",
    items: rec.items || {},
    confirmed: rec.confirmed || null,
  });
}

/* ------------------------------------------------------------------ deleting */

// A check holds a face, a location and a voice. Deleting it removes every part of it.
export async function deleteCheck(s, id) {
  const rec = await s.get(CHECK_PREFIX + id, { type: "json" });
  for (const key of await listKeys(s, MEDIA_PREFIX + id + "/")) await s.delete(key);
  if (rec && rec.token) await s.delete(TOKEN_PREFIX + rec.token);
  await s.delete(CHECK_PREFIX + id);
  return !!rec;
}

/* ------------------------------------------------------------------ retention and usage */

export function retentionDays(deps) {
  const n = parseInt(deps && deps.retentionDays, 10);
  return n >= 1 && n <= 3650 ? n : DEFAULT_RETENTION_DAYS;
}

// The moment a check and its evidence are due to be deleted: a set number of days after
// it was completed or, if it never was, after it was cancelled or its link ran out.
export function deleteAfter(rec, days) {
  const from = rec.completedAt || rec.revokedAt || rec.expiresAt || rec.createdAt;
  return new Date(Date.parse(from) + days * 86400000).toISOString();
}

// Deletes every check that is past its retention period. Returns how many went.
export async function purgeExpired(deps) {
  const { store: s, now } = deps;
  const days = retentionDays(deps);
  const stamp = now();
  let removed = 0;
  for (const key of await listKeys(s, CHECK_PREFIX)) {
    const rec = await s.get(key, { type: "json" });
    if (rec && stamp > deleteAfter(rec, days)) { await deleteCheck(s, rec.id); removed++; }
  }
  if (removed) await record(s, stamp, null, "retention-deleted", { detail: removed + (removed === 1 ? " check" : " checks") + " past " + days + " days" });
  return removed;
}

// A running count for each month, kept apart from the checks so that it survives their
// deletion. It holds numbers only, nothing about any buyer, and is what billing rests on.
async function countUsage(s, stamp, field) {
  const key = USAGE_PREFIX + stamp.slice(0, 7);
  const tally = (await s.get(key, { type: "json", consistency: "strong" })) || { created: 0, completed: 0 };
  tally[field] = (tally[field] || 0) + 1;
  await s.setJSON(key, tally);
}

// Every month's count, newest first.
export async function usageMonths(s) {
  const months = [];
  for (const key of await listKeys(s, USAGE_PREFIX)) {
    const tally = await s.get(key, { type: "json" });
    if (tally) months.push({ month: key.slice(USAGE_PREFIX.length), created: tally.created || 0, completed: tally.completed || 0 });
  }
  months.sort((x, y) => (x.month < y.month ? 1 : -1));
  return months;
}

/* ------------------------------------------------------------------ staff side */

async function loadCheck(s, id) {
  if (!/^[a-z0-9]{6,20}$/.test(String(id || ""))) return null;
  return s.get(CHECK_PREFIX + id, { type: "json", consistency: "strong" });
}

async function staffAction(body, deps, auth) {
  const { store: s, now } = deps;
  const action = body.action;
  const me = auth.user;
  const managerOnly = () => json(403, { ok: false, error: "Only a manager can do that." });

  if (action === "create") {
    const buyerName = clean(body.buyerName, 80);
    const reg = clean(body.reg, 12).toUpperCase();
    const dealerName = clean(body.dealerName, 80);
    if (!firstName(buyerName)) return json(400, { ok: false, error: "Enter the buyer's name." });
    if (!reg) return json(400, { ok: false, error: "Enter the vehicle's registration." });
    if (!dealerName) return json(400, { ok: false, error: "Enter the dealer's name." });
    const postcode = extractPostcode(body.dealerPostcode);
    if (!postcode) return json(400, { ok: false, error: "Enter the dealership's postcode." });
    let target;
    try { target = await deps.geocode(postcode); } catch (e) {
      return json(502, { ok: false, error: "The postcode could not be looked up just now. Please try again." });
    }
    if (!target) return json(400, { ok: false, error: "The postcode " + postcode + " is not recognised. Please check it." });

    const stamp = now();
    const rec = {
      id: randomBytes(6).toString("hex"),
      token: randomBytes(24).toString("base64url"),
      reference: clean(body.reference, 40),
      buyerName, firstName: firstName(buyerName), reg, dealerName, target,
      lenderName: clean(body.lenderName, 80),
      createdAt: stamp,
      createdBy: me.name,
      expiresAt: new Date(Date.parse(stamp) + LINK_HOURS * 3600000).toISOString(),
      items: {},
    };
    await s.setJSON(CHECK_PREFIX + rec.id, rec);
    await s.setJSON(TOKEN_PREFIX + rec.token, { id: rec.id });
    await countUsage(s, stamp, "created");
    await record(s, stamp, me, "check-created", { checkId: rec.id, detail: rec.reg });
    return json(200, { ok: true, check: staffView(rec, stamp) });
  }

  if (action === "list") {
    // Anything past its retention period is cleared on the way, in case the daily
    // clear-out has not run yet.
    await purgeExpired(deps);
    const keys = (await listKeys(s, CHECK_PREFIX)).slice(0, LIST_LIMIT);
    const rows = [];
    for (const key of keys) {
      const rec = await s.get(key, { type: "json" });
      if (rec) rows.push(summaryView(rec, now()));
    }
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return json(200, { ok: true, rows, retentionDays: retentionDays(deps) });
  }

  if (action === "usage") {
    return json(200, { ok: true, months: await usageMonths(s), retentionDays: retentionDays(deps) });
  }

  // Evidence used to be kept in a different storage region. This reports what is left
  // there and, when asked, deletes it for good. It never touches the current store.
  if (action === "legacy") {
    if (me.role !== "manager") return body.clear === true ? managerOnly() : json(200, { ok: true, checks: 0, remaining: 0 });
    const old = deps.legacyStore;
    if (!old) return json(200, { ok: true, checks: 0, remaining: 0 });
    const keys = await listKeys(old, "");
    if (body.clear !== true) {
      return json(200, { ok: true, checks: keys.filter((k) => k.startsWith(CHECK_PREFIX)).length, remaining: keys.length });
    }
    const batch = keys.slice(0, LEGACY_BATCH);
    for (const key of batch) await old.delete(key);
    if (batch.length === keys.length) await record(s, now(), me, "old-storage-cleared");
    return json(200, { ok: true, removed: batch.length, remaining: keys.length - batch.length });
  }

  const rec = await loadCheck(s, body.id);
  if (!rec) return json(404, { ok: false, error: "That check could not be found." });

  const about = { checkId: rec.id, detail: rec.reg };

  // The page asks for this every few seconds while a check is open, so the access record
  // gets one line the first time and then stays quiet for a while.
  if (action === "status") {
    if (await firstOpening(s, auth, rec.id, now())) await record(s, now(), me, "check-viewed", about);
    return json(200, { ok: true, check: staffView(rec, now()) });
  }

  if (action === "revoke") {
    if (!rec.completedAt && !rec.revokedAt) {
      rec.revokedAt = now();
      await s.setJSON(CHECK_PREFIX + rec.id, rec);
      await record(s, rec.revokedAt, me, "check-cancelled", about);
    }
    return json(200, { ok: true, check: staffView(rec, now()) });
  }

  if (action === "delete") {
    if (me.role !== "manager") return managerOnly();
    await deleteCheck(s, rec.id);
    await record(s, now(), me, "check-deleted", about);
    return json(200, { ok: true });
  }

  // The PDF record is made in the browser, which tells us when someone has saved one.
  if (action === "downloaded") {
    await record(s, now(), me, "record-downloaded", about);
    return json(200, { ok: true });
  }

  // One part of one photograph or of the video, as raw bytes. The console asks for each
  // part in turn and joins them in the browser.
  if (action === "media") {
    const item = String(body.item || "");
    const part = parseInt(body.part, 10);
    const meta = rec.items && rec.items[item];
    if (!meta || !(part >= 0 && part < meta.parts)) return json(404, { ok: false, error: "That file is not there." });
    if (await firstOpening(s, auth, "evidence:" + rec.id, now())) await record(s, now(), me, "evidence-opened", about);
    const bytes = await s.get(MEDIA_PREFIX + rec.id + "/" + item + "/" + part, { type: "arrayBuffer" });
    if (!bytes) return json(404, { ok: false, error: "That file is not there." });
    return new Response(bytes, { status: 200, headers: { "content-type": meta.type, "cache-control": "no-store" } });
  }

  return json(400, { ok: false, error: "Unknown action." });
}

/* ------------------------------------------------------------------ buyer side */

const GONE = "This link is no longer active. Please ask for a new one.";

async function liveRecord(s, token, now, allowCompleted) {
  const bad = { fail: json(404, { ok: false, error: "This link is not valid." }) };
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ""))) return bad;
  const ptr = await s.get(TOKEN_PREFIX + token, { type: "json", consistency: "strong" });
  const rec = ptr && (await s.get(CHECK_PREFIX + ptr.id, { type: "json", consistency: "strong" }));
  if (!rec || rec.token !== token) return bad;
  const state = stateOf(rec, now);
  if (state === "revoked" || state === "expired") return { fail: json(410, { ok: false, error: GONE }) };
  if (state === "completed" && !allowCompleted) {
    return { fail: json(409, { ok: false, error: "This check has already been completed." }) };
  }
  return { rec };
}

async function buyerUpload(request, deps) {
  const { store: s, now } = deps;
  const { rec, fail } = await liveRecord(s, request.headers.get("x-collect-token"), now());
  if (fail) return fail;
  if (!rec.consentAt) return json(409, { ok: false, error: "Consent has not been given." });

  const item = String(request.headers.get("x-collect-item") || "");
  const allowed = ITEMS[item];
  if (!allowed) return json(400, { ok: false, error: "Unknown item." });
  const type = String(request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!allowed.includes(type)) return json(415, { ok: false, error: "That kind of file is not accepted here." });

  const part = parseInt(request.headers.get("x-collect-part"), 10);
  const parts = parseInt(request.headers.get("x-collect-parts"), 10);
  if (!(parts >= 1 && parts <= MAX_PARTS) || !(part >= 0 && part < parts)) {
    return json(400, { ok: false, error: "The upload was not understood." });
  }
  // The code is issued by the server immediately before recording, so a video cannot be
  // accepted without one having been shown to the buyer.
  if (item === "video" && !rec.code) return json(409, { ok: false, error: "No code has been issued for the video." });

  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json(400, { ok: false, error: "The upload was empty." });
  if (bytes.byteLength > MAX_PART_BYTES) return json(413, { ok: false, error: "That upload is too large." });

  const base = MEDIA_PREFIX + rec.id + "/" + item + "/";
  await s.set(base + part, bytes);

  if (!rec.uploads) rec.uploads = {};
  const running = part === 0 ? { bytes: 0 } : (rec.uploads[item] || { bytes: 0 });
  running.bytes += bytes.byteLength;
  rec.uploads[item] = running;

  if (part === parts - 1) {
    // A retake may be shorter than what it replaces: clear any parts left over.
    for (const key of await listKeys(s, base)) {
      if (parseInt(key.slice(base.length), 10) >= parts) await s.delete(key);
    }
    rec.items[item] = { parts, type, bytes: running.bytes, at: now() };
    delete rec.uploads[item];
  }
  await s.setJSON(CHECK_PREFIX + rec.id, rec);
  return json(200, { ok: true, received: part, done: doneMap(rec) });
}

async function buyerAction(body, request, context, deps) {
  const { store: s, now } = deps;
  const action = body && body.action;
  const { rec, fail } = await liveRecord(s, body && body.token, now(), action === "open");
  if (fail) return fail;
  const save = () => s.setJSON(CHECK_PREFIX + rec.id, rec);

  if (action === "open") {
    if (!rec.openedAt) {
      rec.openedAt = now();
      rec.device = String(request.headers.get("user-agent") || "").slice(0, 300);
      await save();
    }
    return json(200, buyerView(rec, now()));
  }

  if (action === "consent") {
    if (!rec.consentAt) { rec.consentAt = now(); await save(); }
    return json(200, buyerView(rec, now()));
  }

  if (!rec.consentAt) return json(409, { ok: false, error: "Consent has not been given." });

  if (action === "location") {
    const lat = Number(body.lat), lng = Number(body.lng), accuracy = Number(body.accuracy);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return json(400, { ok: false, error: "The location was not understood." });
    }
    const distance = Math.round(metresBetween(lat, lng, rec.target.lat, rec.target.lng));
    rec.location = {
      lat, lng,
      accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
      distance,
      verdict: locationVerdict(distance),
      at: now(),
    };
    // Where the network thinks the phone is. Coarse, and wrong for anyone on mobile data
    // routed through another city, so it is shown to staff as context and never scored.
    const geo = context && context.geo;
    if (geo && (geo.city || geo.country)) {
      rec.network = { city: geo.city || "", country: (geo.country && (geo.country.name || geo.country.code)) || "" };
    }
    await save();
    return json(200, { ok: true, done: doneMap(rec) });
  }

  if (action === "code") {
    rec.code = String(1000 + (randomBytes(2).readUInt16BE(0) % 9000));
    rec.codeAt = now();
    await save();
    return json(200, { ok: true, code: rec.code });
  }

  if (action === "complete") {
    const done = doneMap(rec);
    if (Object.keys(done).some((k) => !done[k])) {
      return json(409, { ok: false, error: "Some steps are not finished yet.", done });
    }
    const given = (body && body.confirm) || {};
    if (!CONFIRMATIONS.every((k) => given[k] === true)) {
      return json(409, { ok: false, error: "Please tick every box to finish.", done });
    }
    rec.completedAt = now();
    rec.confirmed = { at: rec.completedAt };
    for (const k of CONFIRMATIONS) rec.confirmed[k] = true;
    await save();
    await countUsage(s, rec.completedAt, "completed");
    return json(200, { ok: true, completed: true });
  }

  return json(400, { ok: false, error: "Unknown action." });
}

/* ------------------------------------------------------------------ entry point */

const STAFF_ACTIONS = ["create", "list", "status", "revoke", "delete", "media", "legacy", "usage", "downloaded"];

// deps: { store, secret, geocode, now, retentionDays?, legacyStore?, sendMail? }
export async function handle(request, context, deps) {
  if (!deps.secret) {
    return json(503, { ok: false, error: "This site has no KEYWITNESS_SHARED_SECRET set, so it refuses to answer." });
  }
  if (request.method !== "POST") return json(405, { ok: false, error: "POST only." });

  try {
    // An upload is recognised by its headers, because its body is the file itself.
    if (request.headers.get("x-collect-item")) return await buyerUpload(request, deps);

    let body;
    try { body = await request.json(); } catch (e) {
      return json(400, { ok: false, error: "Expected a JSON body." });
    }
    const action = body && body.action;
    // Signing in and the one-off first manager are open to anyone who reaches the page.
    if (OPEN_ACTIONS.includes(action)) return await openAction(body, request, deps, context);

    // Staff actions need someone to be signed in. Buyer actions carry only their token.
    // The two sets of action names do not overlap.
    if (STAFF_ACTIONS.includes(action) || ACCOUNT_ACTIONS.includes(action)) {
      const auth = await whoIs(request, deps.store, deps.now());
      if (!auth) return json(401, { ok: false, signedOut: true, error: "Please sign in." });
      // A temporary password opens nothing until it has been replaced.
      if (auth.user.mustChange && action !== "change-password") {
        return json(403, { ok: false, mustChange: true, error: "Please choose a new password first." });
      }
      if (ACCOUNT_ACTIONS.includes(action)) {
        const out = await accountAction(body, auth, deps);
        return out || json(400, { ok: false, error: "Unknown action." });
      }
      return await staffAction(body, deps, auth);
    }
    return await buyerAction(body, request, context, deps);
  } catch (err) {
    return json(502, { ok: false, error: "Something went wrong: " + (err && err.message) });
  }
}
