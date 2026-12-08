// The white label settings. This one file is what changes between clients: their name,
// their logo, their colours and their help line. Both the staff console and the buyer's
// page read it, and neither has a brand of its own written into it.
//
//   product      the name shown to staff, and to the buyer when there is no logo
//   company      who the buyer is dealing with. It appears in the consent statement and
//                the final confirmations, so it should be the client's trading name
//   demoLender   true on a demonstration site only. It adds a "Lender's name" box to the
//                new check form, so a demo can be given in the name of whoever is
//                watching it. That name then stands in for `company` on the buyer's
//                page for that one check. A client's own site leaves this false: there
//                the lender is always the client, and is set once, above.
//   helpline     a phone number the buyer can call if they get stuck. Leave it empty and
//                every mention of calling for help disappears
//   logo         path to a logo for light backgrounds, e.g. "/assets/client-logo.png"
//   logoInverse  path to a white logo for the dark welcome banner
//   primary      the main dark colour: banner, buttons, headings
//   accent       the highlight colour: progress bar and underline
//   accentText   a darker shade of the accent, for small text on white
//   tint         a very pale version of the primary, behind the step icons
//   background   the page background
window.BRAND = {
  product: "KeyWitness",
  company: "KeyWitness Demo",
  demoLender: true,
  helpline: "",
  logo: "",
  logoInverse: "",
  primary: "#13233a",
  accent: "#fd5a19",
  accentText: "#b5400d",
  tint: "#eef1f5",
  background: "#f4f5f7"
};
