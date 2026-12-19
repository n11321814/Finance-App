# Claude connector for the finance app

This lets a Claude scheduled task add **shifts, expenses and home loan rate changes** (for example, from your emails) to your finance app.

- **Nothing goes straight into your data.** Each entry waits in the app's **From Claude** tab until you approve or reject it.
- **Claude can't see anything in your app.** The connector only returns your job names and expense category names, so Claude can pick valid ones.
- **It's free.** It runs on Cloudflare's free plan and uses your existing free Firebase.

## How it's kept safe

- **Your Firebase rules do the protecting, not just the code.** The connector signs in to Firebase with its own account, and the rules only let that account do three things. It can read the settings, check whether an identical entry was already sent, and add entries and log lines. It can't read, change or delete anything else, anywhere.
- **Daily caps.** Every write has to add one to a daily count in the same step. The rules cap this at 50 entries and 200 requests a day.
- **Duplicates.** The same shift, expense or rate change sent twice is ignored.
- **Only you can connect.** Only Claude can start a connection, and only after you sign in with your Google account. The connector refuses Claude calls that come from outside Anthropic's network.
- **Checks on every entry.** Your job and category names only, real dates within the last 90 days or next 30, and sensible hours, amounts and rates. Text is kept short, and anything that looks like an account or card number is rejected.
- **Off switch and sign-out.** The switch in the app works straight away, and **Sign Claude out** cancels Claude's access.
- **Log.** Every request is logged with its time, tool and what was sent, and shown in the app for 90 days.

## What you need

- A computer with [Node.js](https://nodejs.org) 20 or newer
- About 30 minutes
- Your Google account, and a free Cloudflare account

The connector's address appears in step 4. A few steps need it, so you'll come back to them.

## 1. Publish the new Firebase rules

1. Open the Firebase console, then go to **Firestore > Rules**.
2. Replace everything with the contents of `firestore.rules` from the app folder.
3. Click **Publish**.

These rules also make the app's own data need a Google sign-in, so a password account can never reach your finances.

## 2. Make the connector's own Firebase account

1. In the Firebase console, go to **Authentication > Sign-in method**. Turn on **Email/Password** if it's off.
   This lets anyone make a password account in your project, but the rules give those accounts nothing. Only the one ID you save in the app counts.
2. Go to **Authentication > Users > Add user**.
   - **Email:** something like `connector@finance-app.invalid`. It doesn't need to be a real inbox.
   - **Password:** a long random one from your password manager.
3. Copy the new user's **User UID**.
4. Open the app, go to the **From Claude** tab and click **Set up**.
5. Under **Setup**, paste the UID into **Connector account ID** and click **Save**.
6. Copy **Your Firebase user ID** from the same box. You'll need it in step 5.

Leave the switch off for now.

## 3. Get Cloudflare ready

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com) and open **Workers & Pages** once, so it gives you a `workers.dev` subdomain.
2. On your computer, open a terminal in this `connector` folder and run:

```
npm install
npx wrangler login
npx wrangler kv namespace create OAUTH_KV
```

3. The last command prints an `id`. Paste it into `wrangler.jsonc` in place of `PASTE_YOUR_KV_ID_HERE`.

## 4. First deploy, to get the address

```
npx wrangler deploy
```

1. The deploy prints the connector's address, something like `https://finance-connector.yourname.workers.dev`.
2. Put that address in `wrangler.jsonc` as `PUBLIC_URL`, with no slash at the end.

## 5. A Google sign-in for the connector

1. Open [console.cloud.google.com](https://console.cloud.google.com) and choose your Firebase project (`finance-app-2dc6f`).
2. Go to **APIs & Services > Credentials > Create credentials > OAuth client ID**.
   - **Type:** Web application
   - **Name:** Claude connector
   - **Authorised redirect URI:** your address from step 4 plus `/callback`, for example `https://finance-connector.yourname.workers.dev/callback`
3. Copy the **Client ID** and **Client secret**.

If Google asks you to set up the consent screen first, choose **External**, fill in the app name and your email, and add yourself as a test user.

## 6. Give the connector its settings

Run each line. Each one asks you to paste a value.

```
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ALLOWED_EMAIL
npx wrangler secret put FIREBASE_API_KEY
npx wrangler secret put OWNER_UID
npx wrangler secret put BOT_EMAIL
npx wrangler secret put BOT_PASSWORD
```

| Setting | What to paste |
| --- | --- |
| GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET | From step 5 |
| ALLOWED_EMAIL | Your Gmail address. The only account that can connect. |
| FIREBASE_API_KEY | The `apiKey` in the app's `js/firebase-config.js` |
| OWNER_UID | **Your Firebase user ID** from step 2 |
| BOT_EMAIL, BOT_PASSWORD | The connector account from step 2 |

Then deploy again:

```
npx wrangler deploy
```

Open your connector's address in a browser. You should see a short "Finance connector" page. If it lists missing settings, add those and deploy again.

## 7. Add it to Claude

1. In Claude, go to **Customize > Connectors > Add custom connector**.
   - **Name:** Finance app
   - **URL:** your address plus `/mcp`, for example `https://finance-connector.yourname.workers.dev/mcp`
   - **Authentication:** sign in (OAuth)
   - **OAuth client:** **Use Claude's published identity**. The connector has no other way to register.
2. Click **Add**, then **Connect**.
   - The connector asks whether to allow Claude. Click **Continue with Google**.
   - Pick your Google account. You land back in Claude.
3. Open the connector's settings in Claude and allow its five tools, so scheduled runs don't stop to ask.

## 8. Test it safely

Keep the switch **off** in the app to start.

1. In a normal Claude chat, ask: "Use the Finance app connector to list my jobs."
   You should get your job names, and a "Read names" line in the app's log.
2. Ask: "Add a test expense for today, $1.23, category Food, description Test."
   Claude should say the connector is switched off. The log shows "Switched off".
3. Turn the switch **on** and ask again.
   It should be queued and appear under **Waiting for you**. Reject it.
4. Ask for the same expense again. It should say "Already sent".
5. Ask for an expense in a category you don't have. It should be refused.
6. Click **Sign Claude out**. Claude's next try should fail until you reconnect in Claude.

## 9. The scheduled task

Create a scheduled task in Claude with your Gmail connector and this connector turned on. Here's a prompt to start from:

> Check my Gmail from the last 2 days. Use the Finance app connector to add:
> - shifts from Deputy roster emails, using add_shift (job names from list_jobs). Ignore removed shifts.
> - bills and purchases (amaysim, Urban Utilities, AAMI, 7-Eleven fuel, Amazon and other order emails), using add_expense (categories from list_expense_categories)
> - home loan rate changes from Macquarie, using add_home_loan_rate_change
>
> Put where each one came from in "source". Never include account, card or order numbers. Skip anything you're unsure about. Finish with a short list of what you sent.

Everything it sends waits in the **From Claude** tab for you.

## If something goes wrong

- **Stop it straight away:** turn the switch off in the app.
- **Cut Claude off:** click **Sign Claude out**, or remove the connector in Claude.
- **Shut the connector down completely:** in the Cloudflare dashboard, delete the `finance-connector` Worker, or disable the connector account under Firebase **Authentication > Users**.
- **"Not allowed" page when connecting:** it shows which client asked. If it was Claude, add the start of that address to an `ALLOWED_CLIENT_PREFIXES` variable in `wrangler.jsonc` (comma separated) and deploy again.
- **Claude can't reach it:** Anthropic may have changed its network range. Check [their published range](https://claude.com/docs/connectors/building/authentication#network-reference), update `ALLOWED_IPS` in `wrangler.jsonc` and deploy again.

## Updating the connector later

Replace the files in this folder and run `npx wrangler deploy`.

### Without installing wrangler

`deploy.mjs` does the same deploy using only Node. It's how this connector was first set up.

1. Build `dist/index.js` on any computer that has wrangler, using `npx wrangler deploy --dry-run --outdir dist`.
2. Put your Cloudflare API token in `cloudflare-token.txt` in this folder.
3. Put any settings to change in `secrets.txt` as `NAME=value` lines.
4. Run `node deploy.mjs`.

It never prints secrets, and it blanks the two secret values in `secrets.txt` once they're saved. Settings left out of `secrets.txt` keep their current values. `cloudflare-token.txt`, `secrets.txt` and `dist/` are kept out of Git by `.gitignore`.

## Tests (optional)

- `npm test` checks the input checks.
- `npm run test:rules` runs the Firebase rules against Google's local emulator.
- `npm run test:local` runs the whole thing on your computer: sign-in, tools, duplicates, switch and sign-out.

The last two need Java 25 for the Firebase emulator. All tests use made-up data.
