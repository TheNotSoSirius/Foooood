# Foooood price collector (Phase 2)

Runs on the owner's Mac, opens grocery store websites in a headless browser, reads prices for the items on the
watch list, and sends them to the Foooood backend (`/admin/collect/*`). It runs on the Mac, not in the cloud,
because store sites block data-centre traffic.

**Rules it follows:** only the watch-list items, one browser, 2–5 s between requests, twice a week. If a site shows
a CAPTCHA, a "press and hold" check, an access-denied page or rate limits it, that store **stops** for the run
and is reported as `blocked`. It never tries to get around those checks; that store's prices just go stale and the
app falls back to receipts.

## One-time setup (Terminal, on the Mac)
```sh
cd ~/Projects/Foooood/collector
npm install
npx playwright install chromium          # the browser it drives (~150 MB, one time)

# Store the admin token in your Keychain (same value as the Worker's ADMIN_TOKEN secret).
# It asks for the password: paste the token, press Enter. It is never written to a file.
security add-generic-password -s foooood-admin -a foooood -w

npm test                                 # stop rules + a full run against a stand-in backend
npm run capture -- aldi                  # pick your local Aldi + search 2 items (saves pages for building the adapter)
npm run set-store -- aldi 20764 "Aldi Bloomingdale"   # your store's location id: other locations are refused
npm run dry-run                          # real backend, sends nothing
npm run install-schedule                 # Mondays + Thursdays, 5:00 am
```

## Everyday
- `npm start`: collect now and send prices
- `npm run dry-run`: collect and print only
- `npm start -- --store aldi --term "toor dal" --headed`: one store, one item, with the browser visible (for building adapters)
- Log: `~/Library/Logs/Foooood/collector.log`
- `npm run uninstall-schedule`: stop the schedule

## Watch list (what gets priced)
Until the Phase 3 shopping list exists, items are added by hand (uses the Keychain token; nothing to paste):
```sh
npm run watch                                  # show the list
npm run watch -- add "basmati rice" onion ghee # add
npm run watch -- remove onion                  # remove
```

## Stores
| Store | Source | Adapter |
|---|---|---|
| Aldi | collector | done (P2): searches like a person, reads the Items data the page loads |
| Patel Brothers | collector | P3 |
| Jewel-Osco | collector | P3 |
| Walmart | collector | P3 (strongest bot protection; may end up receipts-only) |
| Costco | receipts only | none: Costco.com shows delivered prices, not warehouse prices |

Each store has its own browser profile in `~/Library/Application Support/Foooood/profiles/<store>`; it remembers
the local store picked during `npm run capture -- <store>`. Saved pages go to `collector/fixtures/<store>/`
(git-ignored: retailers' pages don't belong in a public repo).

Each adapter lives in `src/adapters/<store>.ts`, registered in `src/adapters/index.ts`, with tests against saved
copies of the store's pages so site changes are caught.
