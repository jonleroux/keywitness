// Checks the staff password.
//
// The password is KEYWITNESS_SHARED_SECRET in Netlify, and nowhere else. The page asks
// here rather than holding its own copy, so there is one place to change it and none to
// forget. The same value is sent to the other endpoints as a shared secret, so they
// cannot be used as open proxies by anyone who finds their URLs.

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export default async (request) => {
  if (request.method !== "POST") return json(405, { ok: false, error: "POST only." });

  const expected = process.env.KEYWITNESS_SHARED_SECRET;
  // Not configured: say so plainly. There is no built-in password to fall back on.
  if (!expected) return json(503, { ok: false, error: "No password is configured on this site." });

  let body;
  try { body = await request.json(); } catch (e) {
    return json(400, { ok: false, error: "Expected a JSON body." });
  }

  const given = body && typeof body.password === "string" ? body.password : "";
  if (given === expected) return json(200, { ok: true });

  // Slow down anyone trying passwords in bulk.
  await pause(400);
  return json(401, { ok: false, error: "That password is not right." });
};

export const config = { path: "/api/unlock" };
