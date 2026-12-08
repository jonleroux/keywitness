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
  company: "KeyWitness Demo",
  demoLender: true,
  helpline: "",
  logo: "/assets/keywitness-logo.svg",
  logoInverse: "/assets/keywitness-logo-white.svg",
  favicon: "/assets/favicon.svg",
  fontFamily: "IBM Plex Sans",
  fonts: [
    { weight: 400, src: "/assets/fonts/ibm-plex-sans-latin-400-normal.woff2" },
    { weight: 600, src: "/assets/fonts/ibm-plex-sans-latin-600-normal.woff2" }
  ],
  // The KeyWitness identity, "Handover in evergreen".
  primary: "#16382F",     // Evergreen
  accent: "#2E9E6B",      // Fern: graphics only, never text
  accentText: "#1F7049",  // Deep fern: small text on white
  tint: "#E3F4EB",        // Fern tint
  background: "#F7F8F4"   // Soft paper
};
