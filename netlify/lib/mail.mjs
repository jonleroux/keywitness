// Sending email. KeyWitness sends one kind: the link for someone who has forgotten their
// password. It goes through Resend, from an orfe.ai address, and looks the same on every
// client's site: these are KeyWitness emails, not the client's.
//
// A site sends nothing until it has an environment variable called RESEND_API_KEY.

export const MAIL_FROM = "KeyWitness by orfe.ai <info@orfe.ai>";

// Returns a function that sends one email, or null if the site has no key to send with.
export function resendSender(apiKey, from) {
  if (!apiKey) return null;
  return async ({ to, subject, text, html }) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
      body: JSON.stringify({ from: from || MAIL_FROM, to: [to], subject, text, html }),
    });
    if (!res.ok) throw new Error("The email could not be sent (" + res.status + ").");
  };
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// The forgotten password email. `site` is the address of the KeyWitness site it is for,
// so that someone with accounts on two sites can tell which one this is.
export function resetEmail({ name, link, site, minutes }) {
  const first = String(name || "").split(" ")[0] || "there";
  const subject = "Reset your KeyWitness password";
  const text = [
    "Hello " + first + ",",
    "",
    "Someone asked to reset the password for your KeyWitness account at " + site + ".",
    "",
    "To choose a new password, open this link:",
    link,
    "",
    "The link works once and runs out after " + minutes + " minutes.",
    "",
    "If you did not ask for this, ignore this email. Your password has not been changed.",
    "",
    "KeyWitness by orfe.ai",
  ].join("\n");
  const html =
    '<div style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1b2027;font-size:15px;line-height:1.5">' +
    '<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;border-top:4px solid #16382F;padding:28px">' +
    '<p style="margin:0 0 18px;font-size:19px;font-weight:700;color:#16382F">KeyWitness</p>' +
    '<p style="margin:0 0 14px">Hello ' + esc(first) + ",</p>" +
    '<p style="margin:0 0 20px">Someone asked to reset the password for your KeyWitness account at ' + esc(site) + ".</p>" +
    '<p style="margin:0 0 20px"><a href="' + esc(link) + '" style="display:inline-block;background:#16382F;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:6px">Choose a new password</a></p>' +
    '<p style="margin:0 0 14px;color:#5b6470;font-size:14px">The link works once and runs out after ' + minutes + " minutes.</p>" +
    '<p style="margin:0 0 22px;color:#5b6470;font-size:14px">If you did not ask for this, ignore this email. Your password has not been changed.</p>' +
    '<p style="margin:0;color:#5b6470;font-size:13px;border-top:1px solid #dde1e6;padding-top:14px">KeyWitness by <a href="https://orfe.ai" style="color:#5b6470">orfe.ai</a></p>' +
    "</div></div>";
  return { subject, text, html };
}
