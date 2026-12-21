# Finance Tracker setup

The app is a static website hosted free on GitHub Pages. Your data is stored in your own free Firebase project, and only your Google account can read or write it.

You only need to do this once. It takes about 15 minutes.

## 1. Create the Firebase project

1. Go to https://console.firebase.google.com and sign in with your Google account.
2. Click **Create a project** (or **Add project**). Name it something like `finance-tracker`. You can turn Google Analytics off.
3. In the left menu open **Authentication** (under **Build** or **Security**, depending on your console) and click **Get started**. Under **Sign-in method** choose **Google**, turn it on, pick your email as the support email and save.
4. Open **Databases & Storage > Firestore** and click **Create database**. Choose the location `australia-southeast1 (Sydney)` and **production mode**.
5. Still in Firestore, open the **Rules** tab along the top (it appears once the database exists). Replace everything there with the contents of `firestore.rules` from this folder and click **Publish**.
6. Click the gear icon next to **Project Overview**, then **Project settings**. Under **Your apps** click the web icon `</>`, give it a nickname and register it (you don't need Firebase Hosting).
7. Firebase shows a `firebaseConfig` block. Copy the `apiKey`, `authDomain`, `projectId` and `appId` values into `js/firebase-config.js`, replacing the PASTE placeholders.

These config values are not secret. They only say which project to use. Your data is protected by the sign-in and the rules.

## 2. Put the app on GitHub Pages

1. On GitHub create a new **public** repository, for example `finance-tracker`. (GitHub Pages is free for public repositories. The code is visible but your data is not in it.)
2. Upload everything in this folder: `index.html`, `css`, `js`, `img`, `tests`, `firestore.rules`, `SETUP.md` and `.gitignore`. Never upload your data `.json` files. The `.gitignore` blocks the usual file names if you use Git.
3. In the repository open **Settings > Pages**. Under **Build and deployment** choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. After a minute the site is live at `https://YOUR-GITHUB-NAME.github.io/finance-tracker/`.

## 3. Allow sign-in from your site

In Firebase open **Authentication > Settings > Authorized domains**, click **Add domain** and add `YOUR-GITHUB-NAME.github.io`.

## 4. Move your data in

1. Open the site and click **Sign in with Google**.
2. Click **Import** (bottom of the sidebar, or the row under the tabs on a phone) and pick your OneDrive data file. You can select your archived year files at the same time. Each file goes into its own year.
3. Check everything looks right. The year picker switches between years.

From then on the app saves to your account automatically. **Backup** downloads the year on screen as an Excel file you can open and read, so you can keep copies in OneDrive. **Import** restores those Excel backups (and still accepts the older JSON files). Changes made to a backup in Excel aren't imported.

## Sharing with your partner

Shopping and the Calendar are stored separately from your finances so you can share them. The person you add signs in with their own Google account. They get the shared Shopping and Calendar, plus their own Dashboard, Income, Expenses, Lists, Net Worth, Investments, Planning and Tax pages with their own data. They don't get Home, Home Loans or From Claude. They set up their own jobs on the Income page. The database rules stop them reading your finances, not just the screen. On the calendar, each person's entries are locked to everyone else until the person who made them ticks "Let others change this".

1. If you published the rules before 21 December 2026, publish them again: open **Firestore > Rules**, replace everything with the contents of `firestore.rules`, and click **Publish**.
2. In the app open the **Shopping** tab, scroll to **Sharing**, enter their Gmail address and press **Share**.
3. They open the same site and click **Sign in with Google**. The first time, the app asks whether you can see and edit their pages. If they say yes, the bottom of their page list says so.
4. Press **View as** at the bottom of your page list to see the app the way they do. Their own pages open from their data and you can edit them. Changes save to their data, and your own data comes back when you press **Stop**. Calendar and Shopping can't be changed while viewing.

You can only open their pages while you share with them. Press **Remove** under Sharing and that stops straight away.

Changes save a moment after they're made and appear on the other person's screen straight away. If you both change something at the same moment, both changes are kept. Press **Remove** under Sharing to stop sharing.

To check the rules (optional), open **Firestore > Rules > Rules Playground**, tick **Authenticated** and try these. Use your own uid (shown under **Authentication > Users**).

| Simulate | Location | Signed in as | Expected |
|---|---|---|---|
| get | `users/YOUR-UID/years/2026` | a different uid | Denied |
| get | `shared/YOUR-UID` | your uid | Allowed |
| get | `members/someone@gmail.com` | a uid with email someone@gmail.com (provider google.com) | Allowed |
| get | `users/YOUR-UID/years/2026` | your partner's uid | Denied |

The full rules tests run on Google's emulator with `npm run test:rules` in the `connector` folder (needs Java 25). `test/partner-rules.test.mjs` covers the partner pages.

## Optional: lock the project to your account

The rules already stop anyone seeing your data. Anyone else who signs in would only get their own empty space in your project. Locking it down also means nobody else can ever pretend to share with your partner. To block other accounts completely, change the `signedIn()` function in `firestore.rules` to list the accounts allowed to use the app (yours and anyone you share with):

```
function signedIn() {
  return request.auth != null && request.auth.token.firebase.sign_in_provider == 'google.com'
    && request.auth.token.email in ["you@gmail.com", "her@gmail.com"];
}
```

then publish the rules again.

## Claude connector (optional)

A Claude scheduled task can add shifts, expenses and home loan rate changes, for example from your emails. Each one waits in the **From Claude** tab for you to approve. Claude can't see anything in the app. Setup is in `connector/README.md`.

The rules changed in December 2026 for this. Publish `firestore.rules` again even if you don't set up the connector. They also make your finances need a Google sign-in.

## Updating the app later

Upload the changed files to the GitHub repository. Pages updates within a minute or two. Refresh the site (Ctrl+F5 if it still shows the old version).

## Running it on your computer

Google sign-in doesn't work from a file opened directly. Serve the folder instead, for example `python -m http.server 8000`, then open `http://localhost:8000`. `localhost` is allowed by Firebase by default.

## Tests

Run `node tests/run-tests.js` from this folder. They use made-up data and a fake database, with no network.

## Free limits

Firebase's free plan includes 1 GiB of storage, 50,000 reads and 20,000 writes a day. This app uses a tiny fraction of that. Each financial year must stay under 1 MB, and the app warns you if it doesn't.
