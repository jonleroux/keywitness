// The owner's view across every client: how many checks each one completed each month.
//
// Each client has a KeyWitness site of their own, and each site can report its own
// monthly counts to whoever holds the owner key. One site, the owner's, also keeps a list
// of the others and gathers their counts into one table. That is all this does. It
// handles numbers only: no check, no evidence and nothing about any buyer or member of
// staff ever passes through it.
//
// The owner key is KEYWITNESS_OWNER_KEY on each Netlify site. Without it, this is off.

import { createHash, timingSafeEqual } from "node:crypto";
import { usageMonths, retentionDays } from "./core.mjs";

export const SITES_KEY = "owner/sites";
export const MAX_SITES = 200;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const digest = (text) => createHash("sha256").update(String(text)).digest();
const sameKey = (given, kept) => timingSafeEqual(digest(given), digest(kept));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Turns what was typed into the plain address of a site, or "" if it is not one.
export function siteAddress(value) {
  let text = String(value || "").trim();
  if (text && !/^[a-z]+:\/\//i.test(text)) text = "https://" + text;
  try {
    const u = new URL(text);
    return u.protocol === "https:" && u.hostname.includes(".") ? u.origin : "";
  } catch (e) { return ""; }
}

// Asks another KeyWitness site for its counts.
export async function askSite(address, key) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 8000);
  try {
    const res = await fetch(address + "/api/owner", {
      method: "POST",
      headers: { "content-type": "application/json", "x-keywitness-owner": key },
      body: JSON.stringify({ action: "usage" }),
      signal: stop.signal,
    });
    const out = await res.json();
    if (!out || !out.ok) return { ok: false, error: res.status === 401 ? "That site has a different owner key." : (out && out.error) || "That site did not answer as expected." };
    return { ok: true, months: out.months || [], retentionDays: out.retentionDays };
  } catch (e) {
    return { ok: false, error: "That site could not be reached." };
  } finally {
    clearTimeout(timer);
  }
}

// deps: { store, ownerKey, siteName, retentionDays, ask? }
export async function handleOwner(request, deps) {
  if (!deps.ownerKey) return json(404, { ok: false, error: "The owner page is not switched on for this site." });
  if (request.method !== "POST") return json(405, { ok: false, error: "POST only." });
  const given = request.headers.get("x-keywitness-owner") || "";
  if (!given || !sameKey(given, deps.ownerKey)) { await pause(400); return json(401, { ok: false, error: "That owner key is not right." }); }

  let body;
  try { body = await request.json(); } catch (e) { return json(400, { ok: false, error: "Expected a JSON body." }); }
  const s = deps.store;
  const action = body && body.action;
  const sites = async () => (await s.get(SITES_KEY, { type: "json", consistency: "strong" })) || [];

  // This site's own counts. This is what one site asks of another.
  if (action === "usage") {
    return json(200, { ok: true, months: await usageMonths(s), retentionDays: retentionDays(deps) });
  }

  // This site and every site on the list, side by side.
  if (action === "summary") {
    const ask = deps.ask || askSite;
    const rows = [{ name: deps.siteName || "This site", address: "", own: true, ok: true, months: await usageMonths(s), retentionDays: retentionDays(deps) }];
    const others = await Promise.all((await sites()).map(async (site) => Object.assign({ name: site.name, address: site.address }, await ask(site.address, given))));
    return json(200, { ok: true, sites: rows.concat(others) });
  }

  if (action === "site-add") {
    const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const address = siteAddress(body.address);
    if (!name) return json(400, { ok: false, error: "Please give the broker a name." });
    if (!address) return json(400, { ok: false, error: "Please enter the address of their KeyWitness site, such as broker.netlify.app." });
    const list = await sites();
    if (list.some((x) => x.address === address)) return json(409, { ok: false, error: "That site is already on the list." });
    if (list.length >= MAX_SITES) return json(409, { ok: false, error: "The list is full." });
    list.push({ name, address });
    await s.setJSON(SITES_KEY, list);
    return json(200, { ok: true });
  }

  if (action === "site-remove") {
    const list = await sites();
    await s.setJSON(SITES_KEY, list.filter((x) => x.address !== body.address));
    return json(200, { ok: true });
  }

  return json(400, { ok: false, error: "Unknown action." });
}
