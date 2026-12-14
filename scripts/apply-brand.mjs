// Puts one client's branding in place when their site is built.
//
// Every client's site is built from this same project. What differs is the brand: a
// brand.js file and the logo files it points to, kept in brands/<name>/. The site's
// KEYWITNESS_BRAND setting on Netlify says which folder to use. With no setting, the site
// keeps the KeyWitness demonstration brand that is already in app/.
//
//     KEYWITNESS_BRAND=acme-finance node scripts/apply-brand.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const name = (process.env.KEYWITNESS_BRAND || "").trim();

if (!name) {
  console.log("No KEYWITNESS_BRAND set: keeping the demonstration brand.");
  process.exit(0);
}
if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name) ) {
  console.error('KEYWITNESS_BRAND must be lower case letters, numbers and hyphens, such as "acme-finance". It is "' + name + '".');
  process.exit(1);
}

const from = path.join(root, "brands", name);
const brandFile = path.join(from, "brand.js");
if (!fs.existsSync(brandFile)) {
  console.error("There is no brands/" + name + "/brand.js. Check the KEYWITNESS_BRAND setting against the folder name.");
  process.exit(1);
}

fs.copyFileSync(brandFile, path.join(root, "app", "brand.js"));
let copied = 1;
const assets = path.join(from, "assets");
if (fs.existsSync(assets)) {
  for (const file of fs.readdirSync(assets)) {
    if (fs.statSync(path.join(assets, file)).isFile()) {
      fs.copyFileSync(path.join(assets, file), path.join(root, "app", "assets", file));
      copied++;
    }
  }
}
console.log('Applied the "' + name + '" brand: ' + copied + " files.");
