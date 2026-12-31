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

## Open entrance (on since Dec 2026)

Anyone who opens plain cfppool.com joins automatically with the master code, set as `OPEN_CODE` in `public/app.js`, and goes straight to the leaderboard, chat and brackets. Old and used-up invite links end up there too.

- `OPEN_CODE` must match `secrets/invite`. After **Generate new code**, change it and redeploy, or new visitors get the invite page.
- **Remove** in Admin → Members no longer keeps someone out: they rejoin on their next visit.
- The **Want in?** card is hidden from everyone, including the admin. Requests already received stay in Admin → Invite requests.
- To go back to invite-only, set `OPEN_CODE` to `''` and generate a new code (the old one is public). The sections below describe that mode.

## Invite-only access

Two ways in, both enforced by `firestore.rules`:

- **Master link** (organizer): **Admin → Pool settings** shows `https://<site>/?k=<code>` from `secrets/invite` (admin-only). No limit. **Generate new code** only stops *new* people; existing members keep access.
- **Member links:** any member can open **Invite a friend** and make single-use codes, up to the per-member cap (default 10, `config/settings.memberInviteCap`). Each link looks like `https://<site>/?k=<CODE>&by=<inviter>`. The `by` part is needed because only the owner and the admin can read a code document.
  - Joining writes `members/{uid}` (`invitedBy` = the inviter) **and** marks the code used, in one batch; the rules require both, so a code can't be used twice, even at the same moment.
  - The cap is enforced with a `codesMade` counter on the member's own doc, bumped in the same batch as each new code. Raising the cap later applies to everyone.
  - **Pause member invites**, and **Stop member invites at the entry deadline**, block making *and* redeeming member codes. The master link keeps working.
- **Admin → Members** lists every member (short ID; members are anonymous), who invited them, when they joined, and codes made/used, with **Remove** and **Remove + invited** (the people they directly invited).
- This is a soft gate: anyone with a link can forward it. Membership is per browser.

## Leaderboard (summary doc)

- Standings live in `leaderboard/main` (and `p2`, `p3`… if there are over 1000 brackets): `{updatedAt, pages, count, finals, rows: [{id, name, bracketName, slot, champion, pts, max, tiebreak}]}`.
- They are computed in the **admin's browser** with the same scoring code: automatically when official results are saved or a bracket is deleted after lock, when the admin opens Admin after the deadline and the standings are older than it, and with **Rebuild leaderboard**.
- **After the deadline, open Admin once** (or press Rebuild) so the standings exist. Members can read them only after lock.
- The Leaderboard panel listens to that one doc. A full bracket is read by id only when someone clicks a row, and kept in the browser for 24 hours.
- **Pool Picks** (after lock, next to Trash Talk; under it on phones) shows the current round's games and the share of brackets on each team. It uses `leaderboard/main.counts` (`{gameId: {seed: brackets}}`, written by the same rebuild) and the official results.
  - A bracket counts for a team if it has that team winning that game, even if it expected a different opponent. Brackets whose pick is already out are left out, so the two sides add up to 100%.
  - It moves to the next round when the last result of the current round is saved.
- **Official Results** (after lock, under the leaderboard row): a read-only bracket of the saved `official/main` results, updated live. Open on desktop, collapsed on phones. The admin still enters results in Admin.
- **Percentages on the bracket:** after lock, My Bracket and any bracket opened from the leaderboard show the pool's percentages for finished rounds and the current round, with a line naming the real matchup. A round appears once the round before it is complete. When a result is saved, its line says **Expected** (most live picks had the winner), **Upset** (fewer than half did) or **Even split**. They are not printed.

## Payments and the pot

- **Admin → Payments** lists one row per bracket (person, bracket, Venmo) with a **Paid** checkbox that saves immediately to `payments/{bracketId}` (`paid`, `paidAt`). Payments stay admin-read-only; a member re-saving a bracket can't change `paid`/`paidAt` (rules).
- The header shows brackets entered, paid count, **pot collected** (paid × $20) and **still owed** (unpaid × $20).
- **Before lock**, everyone who opens the site (invited or not) sees **Current Jackpot $X** and the number of paid brackets, above the countdown. It comes from `config/jackpot` (`{total, paidCount}`, public read, admin write), which the admin's browser updates when a Paid box is toggled or Admin is opened. Nothing shows while it is $0.
- **After lock**, members see **Jackpot: $X** on the leaderboard. The admin's browser writes `potPaid`/`paidCount` into `leaderboard/main` when a box is toggled or the leaderboard is rebuilt.
- To hide the jackpot in both places: untick **Show the jackpot … to everyone** in Admin → Payments. That saves `config/settings.showPotPublicly` (default true) and mirrors it to `leaderboard/main.showPot`; `config/jackpot` is set to zeros while hidden.

## Printing / PDF

**Download / Print PDF** (My Bracket, and on any bracket opened from the leaderboard after lock) opens the browser's print dialog with only that bracket on one landscape page. Choose *Save as PDF*. **Print all my brackets** prints one per page. Correct/wrong picks are marked ✓/✗ (not colour only). Before lock, members can only print brackets they loaded with Find My Brackets.

## "Want in?" invite requests

- The countdown page shows visitors without an invite a **Want in?** card (name, who sent them, mobile number). It does **not** grant access; it only tells the organizer who to text.
- Requests are stored in Firestore `inviteRequests/{anonymous uid}` as `{name, phone (10 digits), referrer, ts, contacted}`. There's one per browser. Only the admin can read, update or delete them, and nobody else can ever read them.
- **Admin → Invite requests** lists them with Text invite (`sms:` link with the master invite link), Mark contacted, Delete, filters, search and Copy all phone numbers.
- **To delete personal data:** use the row's **Delete** button, or delete documents in Firebase Console → Firestore → `inviteRequests`.
- Nothing is sent anywhere automatically (no webhooks, SMS or email). Phone numbers never go into the leaderboard, chat, URLs or logs.

## How the admin works

- Scroll to the bottom (or tap **Admin**) → **Admin sign-in** with Google as `nickydollars@gmail.com`. The rules only accept that verified email.
- **Pool settings:** entries-open time (launch), invite code + link (copy / generate new), member count (and remove all), extra "House rules" text shown under the standard rules.
- **Set the Field** (12 teams + lock deadline) and **Reset field** (deletes `config/main` and `official/main` only), **Official Results**, **Payments to collect**, **All Submissions** (View / Delete).
- Players find their brackets again by the handle they entered (document id = SHA-256 of the handle + slot), so anyone who knows that handle can edit those brackets until lock.
- **Brackets per Venmo handle:** 5 by default. **Pool settings → Higher bracket limit for specific Venmo handles** sets another limit (1–50) for one handle, stored in `bracketLimits/{SHA-256 of handle + ":limit"}` as `{handle, limit}`. Only the admin can list or change these; a player's page reads only the doc for the handle typed in. The rules enforce it: a new bracket must sit at `SHA-256(handle + ":" + slot)`, be saved with its `payments` doc naming that handle, and have `slot` ≤ that handle's limit.
