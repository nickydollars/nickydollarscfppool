# College Football Playoff Pool 2026

*Brought to you by Pig Entertainment.*

A 12-team CFP bracket pool with a live leaderboard and a Trash Talk chat.

**Stack:** Firebase only — Hosting (static `public/`), Cloud Firestore (data), Firebase Auth (anonymous for players, Google for the admin). Spark (free) plan; no Cloud Functions, no build step.

- Live: https://our-lacing-484721-n8.web.app (cfppool.com after the DNS cutover)
- Firebase project: `our-lacing-484721-n8` (display name "cfppool")

## Layout

| Path | What |
|---|---|
| `public/` | The whole website — the only folder that is deployed (`index.html`, `app.js`, `boot.js`) |
| `firestore.rules` | Security rules — the real access control |
| `firebase.json` | Hosting config (security headers, CSP, caching) + rules path |
| `firebase.emulators.json` | Test-only config (adds the Auth emulator) |
| `tests/` | Rules tests + browser tests against the emulators (dev only) |
| `.github/workflows/` | Deploy to live on merge to `main`; preview channel per PR |

## Deploying

- **Website:** merge a PR into `main`. GitHub Actions deploys `public/` to the live channel. Every PR gets a preview URL (comment on the PR, expires in 7 days). Previews talk to the production database.
- **Manual website deploy:** `firebase deploy --only hosting`
- **Security rules (manual, on purpose):** `firebase deploy --only firestore:rules`
  CI does not deploy rules: its service account only has Hosting permissions, so a leaked CI key or a bad workflow change can't open up the database. Run the rules tests first.

## Testing

Needs Node, Java 11+ and the Firebase CLI. Everything runs on local emulators under the `demo-cfppool` project — never production.

```
cd tests && npm install && npx playwright install chromium   # first time
npm test        # rules tests + browser tests (served with the production CSP/headers)
```

Screenshots (390px + 1280px, pre/post lock) go to `tests/screenshots/`:
```
cd tests && firebase emulators:exec --only firestore,auth --project demo-cfppool --config ../firebase.emulators.json 'node screens.js'
```
To click around locally, run the emulators with that config, serve `public/` on localhost, and open `http://localhost:PORT/?emulator` (the switch only works on localhost).

## How the admin works

- Scroll to the bottom (or tap **Admin** in the nav) and click **Admin sign-in**, then sign in with Google as `nickydollars@gmail.com`. The rules only accept that verified email; anyone else sees "not the organizer account".
- Admin can: set the 12 teams and the lock deadline (Selection Day), enter official results and the title-game total, see Payments (Venmo handles) and All Submissions (with View / Delete), delete chat messages, and preview the leaderboard before lock.
- Players don't log in: they're signed in anonymously on their first save or chat message. A bracket is found again by Venmo handle (document id = SHA-256 of the handle + slot), so anyone who knows a handle can edit that person's brackets until lock.
