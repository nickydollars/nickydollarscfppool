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

## How the pool works (states)

The page switches by itself, live, with no reload or redeploy:

1. **Pre-launch** (before `config/launch.opensAt`, or no launch time saved): countdown, Rules & Scoring, "Invite-only" note.
2. **Field being announced** (after launch, no `config/main` yet): "The field is being announced. Check back in a few minutes."
3. **Live** (after launch, field saved, before the deadline): leaderboard + Trash Talk + bracket entry, for invited members only.
4. **Locked** (after the deadline): picks revealed, live leaderboard.

The leaderboard, chat and bracket form are only put on the page for members after launch (and for the admin, with an "Admin preview" label). The rules enforce the same times on the server.

## Invite-only access

- The admin generates an invite code in **Admin → Pool settings** and texts the link `https://<site>/?k=<code>`.
- Opening the link signs the visitor in anonymously and creates `members/{uid}`. The rules only allow that when the code matches `secrets/invite`, which only the admin can read.
- Only members (and the admin) can enter brackets, use Find My Brackets, read or post in Trash Talk, or see the leaderboard. The countdown, rules and points are public.
- **Generate new code** only stops *new* people from joining. Everyone who already joined keeps access. **Remove all members** makes everyone rejoin with the current link.
- This is a soft gate: anyone who receives the link can forward it. It is not identity verification. Membership is per browser, so a new phone or browser needs the link again.

## How the admin works

- Scroll to the bottom (or tap **Admin**) → **Admin sign-in** with Google as `nickydollars@gmail.com`. The rules only accept that verified email.
- **Pool settings:** entries-open time (launch), invite code + link (copy / generate new), member count (and remove all), extra "House rules" text shown under the standard rules.
- **Set the Field** (12 teams + lock deadline) and **Reset field** (deletes `config/main` and `official/main` only), **Official Results**, **Payments to collect**, **All Submissions** (View / Delete).
- Players find their brackets again by the handle they entered (document id = SHA-256 of the handle + slot), so anyone who knows that handle can edit those brackets until lock.
