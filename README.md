# KeyWitness

Handover verification for motor finance, by orfe.ai.

On collection day a lender or broker sends the buyer a one-time link. Standing at the
dealership with the vehicle, the buyer uses their own phone to:

1. share their location
2. take a selfie
3. photograph the number plate
4. photograph the dealership's signage
5. record a 15 second walk-around video while saying a four digit code aloud
6. tick four confirmations to finish

Staff watch the check arrive in the console, which refreshes by itself, and review what
was sent beside what it has to be compared with.

A completed check can be downloaded as a PDF record, to be filed with the deal wherever
the deal is kept. That is how KeyWitness fits beside a lender's own systems without being
wired into them. The PDF holds the facts of the check, the three photographs and one
frame from the video. It is built in the browser, so nothing extra is sent anywhere.

## What it does and does not decide

Only the location is scored: within 0.25 km of the dealership's postcode is a pass, up to
1 km is a refer, further is a fail. That is the centre of a postcode, not a front door.

Everything else is shown as a question for a person. KeyWitness never approves or
declines a payout.

A phone's location can be faked by somebody determined. A pass is strong evidence and not
proof, which is why the photographs and the video sit beside it.

## The parts

| Part | File |
|---|---|
| Staff console | `app/index.html` |
| Buyer's page | `app/collect/index.html` |
| White label settings | `app/brand.js` |
| PDF writer | `app/assets/pdfwrite.js` |
| Server logic | `netlify/lib/core.mjs` |
| API endpoint | `netlify/functions/collect.mjs` |
| Staff password check | `netlify/functions/unlock.mjs` |
| Tests | `tests/core.test.mjs` |

There is no build step and no framework. Each page is one file.

## White label

`app/brand.js` is the only file that changes between clients: product name, company
name, logo, colours and help line. The buyer's page carries no orfe.ai or KeyWitness
branding of its own once a client's logo and name are set. Each client should run as
their own Netlify site, with their own password and their own storage, so one client's
buyers are never held alongside another's.

## Setting it up on Netlify

1. Create a new site from this repository. The settings in `netlify.toml` are picked up
   automatically.
2. Add an environment variable called `KEYWITNESS_SHARED_SECRET`. Its value is the set up
   key: it is typed once, to create the first manager, and opens nothing after that.
   Without it the site refuses to answer.
3. Deploy. Evidence is kept in Netlify Blobs, which needs no setting up.
   It is stored in Frankfurt (`eu-central-1`), set in `netlify/functions/collect.mjs`.
   Changing that region does not move existing evidence.

## Retention and usage

- Each check, with its photographs, video and location, is deleted automatically a set
  number of days after it is completed (or after its link ran out or was cancelled, if it
  never was). The default is 30. Set `KEYWITNESS_RETENTION_DAYS` on a client's Netlify site
  to change it for that client. `netlify/functions/purge.mjs` runs the clear-out daily and
  the staff list does the same on the way.
- A running count of links created and checks completed is kept for each month, apart from
  the checks, so it survives their deletion. It holds numbers only. The staff page shows it
  under Usage, and it is what per check billing rests on.

## Things worth knowing

- **The buyer's phone is told nothing useful.** It never receives the dealership's
  location, the distance or the result.
- **Live capture only.** The buyer's page has no file picker, and the video code is issued
  by the server at the moment recording starts.
- **Links work once and last 48 hours.** A completed check is closed.
- **Deleting a check deletes everything**: photographs, video, location and the record.
  Checks are also deleted automatically after the retention period described below.
  This is personal data of an obvious kind: a face, a voice, a location.
- **Everyone signs in as themselves**, with a work email and a password of their own
  (12 characters or more, stored scrambled with scrypt, never readable). Five wrong
  attempts lock an account for 15 minutes. A session lasts 12 hours, or 2 without activity,
  and is held in a cookie that scripts on the page cannot read.
- **A forgotten password** is reset by its owner, through a link sent to their work email.
  The link works once, runs out after 30 minutes and is kept only as a hash. The page gives
  the same answer whether or not the address has an account. This needs an environment
  variable called `RESEND_API_KEY` (a key from resend.com, where the orfe.ai domain is
  verified). The email comes from info@orfe.ai and looks the same on every client's site.
  Without the key the site sends nothing and the sign in page says to ask a manager.
- **Managers and staff.** Staff create and review checks. Managers also add and remove
  people, reset passwords (a temporary one, shown once, that must be replaced at the next
  sign in), delete checks and read the access record.
- **The access record** notes who signed in, and who created, opened, downloaded, cancelled
  or deleted each check. It holds the vehicle registration but never the buyer's name, and
  is kept for a year.
- **There is no second step at sign in** (such as a code from an authenticator app). A bank
  is likely to ask for one.

## The owner summary

`/owner/` shows how many checks each client completed in each month, for invoicing. It
handles counts only: no check, no evidence and nothing about any buyer or member of staff.

- It is off until the site has an environment variable called `KEYWITNESS_OWNER_KEY`. Choose
  a long random value and set the same one on every client's site.
- `KEYWITNESS_CLIENT_NAME` is the name this site goes by in the table.
- One site is the owner's. On its `/owner/` page, add the address of each client's site.
  That site then asks the others for their counts, using the owner key.
- The key is typed on each visit and is never saved in the browser.

## Testing

    node --test tests/core.test.mjs tests/owner.test.mjs

The server logic runs against a fake store, with nothing touching the network.
