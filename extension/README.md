# Foooood Price Reader (Chrome extension)

Reads Jewel-Osco and Walmart fruits & vegetables prices **in the owner's own Chrome**, only after he taps
**Update Prices** in the Foooood app. Nothing here runs on a schedule against the stores: the extension checks
*our* server once a minute for a request; with none, it does nothing.

Rules it keeps: stops a store at any robot check, CAPTCHA, sign-in page or wrong store, saves nothing from that
run and never retries. Pages are read one at a time with a pause between them. The server allows 2 updates per
store per day.

## Install (once, on the always-on Mac)
1. Chrome → `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick this `extension/` folder.
2. Click the extension's icon → paste the admin token (Terminal: `security find-generic-password -s foooood-admin -a foooood -w | pbcopy`) → Save.
3. In this Chrome, make sure jewelosco.com is set to Carol Stream and walmart.com to Bloomingdale.
4. Keep the Mac awake: System Settings → Battery/Energy → "Prevent automatic sleeping when the display is off".

The icon's popup shows recent activity. Change `STORES` in background.js if the store or page addresses change.
