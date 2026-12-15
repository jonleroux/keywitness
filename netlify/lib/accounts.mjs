// Staff accounts, sign in sessions and the access record.
//
// Everything lives in the same store as the checks, under its own prefixes:
//
//   user/<id>                 one member of staff. Never holds a readable password.
//   session/<hash of token>   one signed in browser.
//   audit/<YYYY-MM>/<stamp>   one line of the access record.
//
// Passwords are scrambled with scrypt and a salt of their own, so nobody can read them
// back, including whoever runs the site. A session is a long random token held in a
// cookie that scripts on the page cannot read; the store keeps only a hash of it.

import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { resetEmail } from "./mail.mjs";

export const USER_PREFIX = "user/";
export const SESSION_PREFIX = "session/";
export const AUDIT_PREFIX = "audit/";

export const COOKIE = "kw_session";
export const MIN_PASSWORD = 12;
export const MAX_FAILS = 5;
export const LOCK_MINUTES = 15;
export const SESSION_HOURS = 12;        // signed out this long after signing in, whatever happens
export const IDLE_MINUTES = 120;        // or after this long without doing anything
export const AUDIT_DAYS = 365;          // the access record is kept this long
export const AUDIT_LIMIT = 300;         // lines shown at once
export const RESET_MINUTES = 30;        // an emailed password link runs out after this long
export const RESET_GAP_MINUTES = 2;     // and a second one is not sent sooner than this

export const ROLES = ["manager", "staff"];

const sha = (text) => createHash("sha256").update(String(text)).digest("hex");
const minutesOn = (stamp, n) => new Date(Date.parse(stamp) + n * 60000).toISOString();

export function cleanEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email) ? email : "";
}

function cleanName(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/* ------------------------------------------------------------------ passwords */

export function hashPassword(password, salt) {
  const s = salt || randomBytes(16).toString("hex");
  return { salt: s, hash: scryptSync(String(password), s, 64).toString("hex") };
}

export function passwordMatches(password, user) {
  if (!user || !user.salt || !user.hash) return false;
  const given = Buffer.from(hashPassword(password, user.salt).hash, "hex");
  const kept = Buffer.from(user.hash, "hex");
  return given.length === kept.length && timingSafeEqual(given, kept);
}

// A temporary password is copied and pasted from a screen, and a stray space or line break
// often comes with it. So while one is waiting to be replaced, spaces around it are ignored.
// A password someone chose for themselves is always compared exactly as typed.
export function signInMatches(password, user) {
  if (passwordMatches(password, user)) return true;
  return !!(user && user.mustChange) && passwordMatches(String(password || "").trim(), user);
}

// Says what is wrong with a new password, or "" if it will do.
export function passwordProblem(password, user) {
  const p = String(password || "");
  if (p.length < MIN_PASSWORD) return "Use at least " + MIN_PASSWORD + " characters.";
  if (p.length > 200) return "That password is too long.";
  if (user && p.toLowerCase() === user.email) return "Do not use your email address as your password.";
  if (user && passwordMatches(p, user)) return "Choose a password you have not just been using.";
  return "";
}

// A password for a manager to pass on once. The person must replace it when they sign in.
export function temporaryPassword() {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(15);
  let out = "";
  for (let i = 0; i < 15; i++) out += letters[bytes[i] % letters.length] + (i % 5 === 4 && i < 14 ? "-" : "");
  return out;
}

/* ------------------------------------------------------------------ users */

async function keys(s, prefix) {
  const out = await s.list({ prefix });
  return ((out && out.blobs) || []).map((b) => b.key);
}

export async function allUsers(s) {
  const users = [];
  for (const key of await keys(s, USER_PREFIX)) {
    const u = await s.get(key, { type: "json", consistency: "strong" });
    if (u) users.push(u);
  }
  return users;
}

const getUser = (s, id) =>
  /^[a-f0-9]{12}$/.test(String(id || "")) ? s.get(USER_PREFIX + id, { type: "json", consistency: "strong" }) : null;

const saveUser = (s, user) => s.setJSON(USER_PREFIX + user.id, user);

// What the page is allowed to know about someone. Never the password fields.
export function userView(u, now) {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role,
    disabled: !!u.disabledAt,
    mustChange: !!u.mustChange,
    locked: !!(u.lockedUntil && now < u.lockedUntil),
    lastSignIn: u.lastSignIn || "",
    createdAt: u.createdAt,
  };
}

function newUser({ name, email, role, password, mustChange, by, stamp }) {
  return Object.assign({
    id: randomBytes(6).toString("hex"),
    name, email, role,
    mustChange: !!mustChange,
    failed: 0,
    createdAt: stamp,
    createdBy: by || "",
  }, hashPassword(password));
}

/* ------------------------------------------------------------------ access record */

// One line of the access record. `who` is the person acting, or null for the system.
export async function record(s, stamp, who, action, extra) {
  const line = Object.assign({
    at: stamp,
    userId: who ? who.id : "",
    name: who ? who.name : "System",
    action,
  }, extra || {});
  await s.setJSON(AUDIT_PREFIX + stamp.slice(0, 7) + "/" + stamp + "-" + randomBytes(3).toString("hex"), line);
}

export async function readAudit(s, month) {
  const all = await keys(s, AUDIT_PREFIX);
  const months = [...new Set(all.map((k) => k.slice(AUDIT_PREFIX.length, AUDIT_PREFIX.length + 7)))].sort().reverse();
  const want = /^\d{4}-\d{2}$/.test(String(month || "")) ? month : months[0] || "";
  const wanted = all.filter((k) => k.startsWith(AUDIT_PREFIX + want + "/")).sort().reverse();
  const shown = wanted.slice(0, AUDIT_LIMIT);
  const lines = [];
  for (let i = 0; i < shown.length; i += 25) {
    const batch = await Promise.all(shown.slice(i, i + 25).map((k) => s.get(k, { type: "json" })));
    for (const line of batch) if (line) lines.push(line);
  }
  return { month: want, months, lines, more: wanted.length - shown.length };
}

// Clears access record lines past their keeping time and sessions that have run out.
export async function tidyAccounts(s, stamp) {
  const cutoff = new Date(Date.parse(stamp) - AUDIT_DAYS * 86400000).toISOString();
  for (const key of await keys(s, AUDIT_PREFIX)) {
    const at = key.slice(AUDIT_PREFIX.length + 8, AUDIT_PREFIX.length + 8 + 24);
    if (at < cutoff) await s.delete(key);
  }
  for (const key of await keys(s, SESSION_PREFIX)) {
    const sess = await s.get(key, { type: "json" });
    if (!sess || stamp > sess.expiresAt) await s.delete(key);
  }
}

/* ------------------------------------------------------------------ sessions */

function cookieValue(request) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return "";
}

const setCookie = (token, seconds) =>
  COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + seconds;

async function startSession(s, user, stamp) {
  const token = randomBytes(32).toString("base64url");
  await s.setJSON(SESSION_PREFIX + sha(token), {
    userId: user.id,
    createdAt: stamp,
    seenAt: stamp,
    expiresAt: minutesOn(stamp, SESSION_HOURS * 60),
    opened: {},
  });
  return setCookie(token, SESSION_HOURS * 3600);
}

// Who is signed in on this browser, if anyone. Also keeps the session's "last seen" fresh.
export async function whoIs(request, s, stamp) {
  const token = cookieValue(request);
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
  const key = SESSION_PREFIX + sha(token);
  const sess = await s.get(key, { type: "json", consistency: "strong" });
  if (!sess) return null;
  if (stamp > sess.expiresAt || stamp > minutesOn(sess.seenAt, IDLE_MINUTES)) { await s.delete(key); return null; }
  const user = await getUser(s, sess.userId);
  if (!user || user.disabledAt) { await s.delete(key); return null; }
  // Written at most every five minutes, so an open page polling does not write constantly.
  if (stamp > minutesOn(sess.seenAt, 5)) { sess.seenAt = stamp; await s.setJSON(key, sess); }
  return { user, session: sess, key };
}

async function endSessionsOf(s, userId, exceptKey) {
  for (const key of await keys(s, SESSION_PREFIX)) {
    if (key === exceptKey) continue;
    const sess = await s.get(key, { type: "json" });
    if (sess && sess.userId === userId) await s.delete(key);
  }
}

// Notes that this person has opened a check's evidence, and says whether that is news:
// true the first time in a while, so the access record gets one line and not dozens.
export async function firstOpening(s, auth, checkId, stamp) {
  const opened = auth.session.opened || (auth.session.opened = {});
  if (opened[checkId] && stamp < minutesOn(opened[checkId], 30)) return false;
  opened[checkId] = stamp;
  await s.setJSON(auth.key, auth.session);
  return true;
}

/* ------------------------------------------------------------------ actions */

function reply(status, body, cookie) {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(JSON.stringify(body), { status, headers });
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Withdraws any emailed password link still waiting to be used.
const NO_RESET = { resetHash: "", resetExpires: "" };

// Actions anyone may call: finding out where things stand, the one-off first manager,
// signing in and signing out.
export const OPEN_ACTIONS = ["auth-state", "setup", "signin", "signout", "reset-request", "reset-finish"];

export async function openAction(body, request, deps, context) {
  const { store: s, now } = deps;
  const stamp = now();
  const action = body.action;

  if (action === "auth-state") {
    const auth = await whoIs(request, s, stamp);
    if (auth) return reply(200, { ok: true, signedIn: true, user: userView(auth.user, stamp), resetByEmail: !!deps.sendMail });
    const any = (await keys(s, USER_PREFIX)).length > 0;
    return reply(200, { ok: true, signedIn: false, setupNeeded: !any, resetByEmail: !!deps.sendMail });
  }

  // The first manager. Allowed once, while there are no accounts at all, and only with
  // the site's set up key. After that the key opens nothing.
  if (action === "setup") {
    if ((await keys(s, USER_PREFIX)).length > 0) return reply(409, { ok: false, error: "This site has already been set up. Please sign in." });
    if (String(body.key || "") !== deps.secret) { await pause(400); return reply(401, { ok: false, error: "That set up key is not right." }); }
    const name = cleanName(body.name), email = cleanEmail(body.email);
    if (name.split(" ").length < 2) return reply(400, { ok: false, error: "Please enter your first and last name." });
    if (!email) return reply(400, { ok: false, error: "Please enter a valid email address." });
    const problem = passwordProblem(body.password, { email });
    if (problem) return reply(400, { ok: false, error: problem });
    const user = newUser({ name, email, role: "manager", password: body.password, stamp });
    user.lastSignIn = stamp;
    await saveUser(s, user);
    await record(s, stamp, user, "site-set-up");
    return reply(200, { ok: true, user: userView(user, stamp) }, await startSession(s, user, stamp));
  }

  if (action === "signin") {
    const email = cleanEmail(body.email);
    const wrong = () => reply(401, { ok: false, error: "That email address or password is not right." });
    const user = email ? (await allUsers(s)).find((u) => u.email === email) : null;
    if (!user) {
      hashPassword(String(body.password || ""));        // take as long as a real check would
      await pause(300);
      if (email) await record(s, stamp, null, "sign-in-failed", { detail: email });
      return wrong();
    }
    if (user.lockedUntil && stamp < user.lockedUntil) {
      return reply(423, { ok: false, error: "Too many wrong attempts. This account is locked for " + LOCK_MINUTES + " minutes." });
    }
    if (user.disabledAt || !signInMatches(body.password, user)) {
      await pause(300);
      if (!user.disabledAt) {
        user.failed = (user.failed || 0) + 1;
        if (user.failed >= MAX_FAILS) { user.lockedUntil = minutesOn(stamp, LOCK_MINUTES); user.failed = 0; }
        await saveUser(s, user);
      }
      await record(s, stamp, user, user.lockedUntil && stamp < user.lockedUntil ? "account-locked" : "sign-in-failed");
      return wrong();
    }
    user.failed = 0; user.lockedUntil = ""; user.lastSignIn = stamp;
    await saveUser(s, user);
    await record(s, stamp, user, "signed-in");
    return reply(200, { ok: true, user: userView(user, stamp) }, await startSession(s, user, stamp));
  }

  // Forgotten password, first half: email a link to the address given, if it has an account.
  // The answer is the same either way, so this cannot be used to find out who has one.
  if (action === "reset-request") {
    if (!deps.sendMail) return reply(503, { ok: false, error: "This site cannot send email yet. Ask a manager to reset your password." });
    const email = cleanEmail(body.email);
    if (!email) return reply(400, { ok: false, error: "Please enter a valid email address." });
    const user = (await allUsers(s)).find((u) => u.email === email);
    const recent = user && user.resetAskedAt && stamp < minutesOn(user.resetAskedAt, RESET_GAP_MINUTES);
    if (user && !user.disabledAt && !recent) {
      const token = randomBytes(32).toString("base64url");
      Object.assign(user, { resetHash: sha(token), resetExpires: minutesOn(stamp, RESET_MINUTES), resetAskedAt: stamp });
      await saveUser(s, user);
      await record(s, stamp, user, "reset-link-sent");
      // The token rides after the # so that it is never sent to, or logged by, a server.
      const origin = new URL(request.url).origin;
      const mail = resetEmail({ name: user.name, link: origin + "/#reset=" + token, site: new URL(origin).host, minutes: RESET_MINUTES });
      const sending = deps.sendMail(Object.assign({ to: user.email }, mail)).catch((err) => console.error("reset email:", err && err.message));
      // Sent after the answer where the host allows it, so the wait gives nothing away.
      if (context && typeof context.waitUntil === "function") context.waitUntil(sending); else await sending;
    }
    await pause(300);
    return reply(200, { ok: true });
  }

  // Second half: the link was opened and a new password chosen.
  if (action === "reset-finish") {
    const token = String(body.token || "");
    const hash = /^[A-Za-z0-9_-]{40,50}$/.test(token) ? sha(token) : "";
    const user = hash ? (await allUsers(s)).find((u) => u.resetHash === hash) : null;
    if (!user || user.disabledAt || !user.resetExpires || stamp >= user.resetExpires) {
      await pause(300);
      return reply(410, { ok: false, expired: true, error: "That link has run out or has already been used. Ask for a new one." });
    }
    const problem = passwordProblem(body.password, user);
    if (problem) return reply(400, { ok: false, error: problem });
    Object.assign(user, hashPassword(body.password), { mustChange: false, failed: 0, lockedUntil: "", lastSignIn: stamp }, NO_RESET);
    await saveUser(s, user);
    await endSessionsOf(s, user.id, "");                // every browser has to sign in again
    await record(s, stamp, user, "password-reset-by-email");
    return reply(200, { ok: true, user: userView(user, stamp) }, await startSession(s, user, stamp));
  }

  if (action === "signout") {
    const auth = await whoIs(request, s, stamp);
    if (auth) { await s.delete(auth.key); await record(s, stamp, auth.user, "signed-out"); }
    return reply(200, { ok: true }, setCookie("gone", 0));
  }

  return reply(400, { ok: false, error: "Unknown action." });
}

// Actions about accounts for someone already signed in. Returns null if the action is
// not one of these, so the caller can carry on to the checks.
export const ACCOUNT_ACTIONS = ["change-password", "users", "user-add", "user-update", "user-reset", "audit"];

export async function accountAction(body, auth, deps) {
  const { store: s, now } = deps;
  const stamp = now();
  const me = auth.user;
  const action = body.action;

  if (action === "change-password") {
    if (!signInMatches(body.current, me)) { await pause(300); return reply(401, { ok: false, error: "Your current password is not right." }); }
    const problem = passwordProblem(body.next, me);
    if (problem) return reply(400, { ok: false, error: problem });
    Object.assign(me, hashPassword(body.next), { mustChange: false }, NO_RESET);
    await saveUser(s, me);
    await endSessionsOf(s, me.id, auth.key);            // any other browser has to sign in again
    await record(s, stamp, me, "password-changed");
    return reply(200, { ok: true, user: userView(me, stamp) });
  }

  // Everything below is for managers.
  if (me.role !== "manager") return reply(403, { ok: false, error: "Only a manager can do that." });

  if (action === "users") {
    const users = (await allUsers(s)).map((u) => userView(u, stamp)).sort((a, b) => a.name.localeCompare(b.name));
    return reply(200, { ok: true, users });
  }

  if (action === "audit") {
    return reply(200, Object.assign({ ok: true }, await readAudit(s, body.month)));
  }

  if (action === "user-add") {
    const name = cleanName(body.name), email = cleanEmail(body.email);
    const role = ROLES.includes(body.role) ? body.role : "staff";
    if (name.split(" ").length < 2) return reply(400, { ok: false, error: "Please enter their first and last name." });
    if (!email) return reply(400, { ok: false, error: "Please enter a valid email address." });
    if ((await allUsers(s)).some((u) => u.email === email)) return reply(409, { ok: false, error: "Someone already has that email address." });
    const temporary = temporaryPassword();
    const user = newUser({ name, email, role, password: temporary, mustChange: true, by: me.name, stamp });
    await saveUser(s, user);
    await record(s, stamp, me, "user-added", { detail: name + " (" + role + ")" });
    return reply(200, { ok: true, user: userView(user, stamp), temporary });
  }

  const target = await getUser(s, body.id);
  if (!target) return reply(404, { ok: false, error: "That person could not be found." });

  if (action === "user-reset") {
    const temporary = temporaryPassword();
    Object.assign(target, hashPassword(temporary), { mustChange: true, failed: 0, lockedUntil: "" }, NO_RESET);
    await saveUser(s, target);
    await endSessionsOf(s, target.id, target.id === me.id ? auth.key : "");
    await record(s, stamp, me, "password-reset", { detail: target.name });
    return reply(200, { ok: true, user: userView(target, stamp), temporary });
  }

  if (action === "user-update") {
    const role = ROLES.includes(body.role) ? body.role : target.role;
    const disabled = typeof body.disabled === "boolean" ? body.disabled : !!target.disabledAt;
    if (target.id === me.id && (disabled || role !== "manager")) {
      return reply(409, { ok: false, error: "You cannot remove your own access. Ask another manager." });
    }
    // There must always be someone who can manage the team.
    const others = (await allUsers(s)).filter((u) => u.id !== target.id && u.role === "manager" && !u.disabledAt);
    if (!others.length && (disabled || role !== "manager")) {
      return reply(409, { ok: false, error: "There has to be at least one manager." });
    }
    const changes = [];
    if (role !== target.role) { changes.push("now " + role); target.role = role; }
    if (disabled !== !!target.disabledAt) {
      changes.push(disabled ? "access removed" : "access restored");
      target.disabledAt = disabled ? stamp : "";
      if (disabled) await endSessionsOf(s, target.id, "");
    }
    if (changes.length) {
      await saveUser(s, target);
      await record(s, stamp, me, "user-changed", { detail: target.name + ": " + changes.join(", ") });
    }
    return reply(200, { ok: true, user: userView(target, stamp) });
  }

  return null;
}
