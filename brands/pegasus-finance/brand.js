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
//   favicon      path to the small icon shown in the browser tab
//   fontFamily   the name of the brand typeface, and `fonts` the files for it, which are
//                served from this site so that no visitor's phone has to fetch a font
//                from anybody else. Leave both out and the phone's own font is used
//   primary      the main dark colour: banner, buttons, headings
//   accent       the highlight colour: progress bar and underline
//   accentText   a darker shade of the accent, for small text on white
//   tint         a very pale version of the primary, behind the step icons
//   background   the page background
window.BRAND = {
  product: "KeyWitness",
  company: "Pegasus Finance",
  demoLender: false,
  helpline: "0800 066 2882",
  logo: "/assets/pegasus-logo.png",
  logoInverse: "/assets/pegasus-logo-white.png",
  favicon: "/assets/favicon.svg",
  // Pegasus Finance green, as used on its Private Sale Checker.
  primary: "#17443B",     // main dark colour: banner, buttons, headings
  accent: "#4E9F68",      // highlight colour: progress bar and underline
  accentText: "#2E7347",  // a darker shade of the accent, for small text on white
  tint: "#E9F3EC",        // a very pale version of the primary
  background: "#F4F7F5"   // page background
};
