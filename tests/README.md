# Tests (not part of the deployed site)

Needs Java 11+ and the Firebase CLI. Everything runs against the local emulators under the `demo-cfppool` project — never production.

```
cd tests && npm install && npx playwright install chromium   # first time
npm test                                                      # 19 rules tests + 6 browser tests
PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH firebase emulators:exec --only firestore,auth --project demo-cfppool --config ../firebase.emulators.json 'node screens.js'   # screenshots -> tests/screenshots/
```

To click around by hand: start the emulators with the same config, serve the repo root on localhost, and open `http://localhost:PORT/?emulator`. The `?emulator` switch only works on localhost.
