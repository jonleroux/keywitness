# Client brands

Every client's KeyWitness site is built from this one project. A client's brand lives in a
folder here, and their Netlify site's `KEYWITNESS_BRAND` setting names that folder.

To add a client:

1. Copy `_template` to a new folder named for the client, in lower case with hyphens, such
   as `acme-finance`.
2. Edit `brand.js` in the new folder: trading name, help line, colours.
3. Put their logo files in the folder's `assets`, named as `brand.js` expects:
   `client-logo.svg` for light backgrounds and `client-logo-white.svg` for the dark
   welcome banner. PNG files work too if `brand.js` is changed to match.
4. On the client's Netlify site, set `KEYWITNESS_BRAND` to the folder name and deploy.

A site with no `KEYWITNESS_BRAND` setting shows the KeyWitness demonstration brand.
