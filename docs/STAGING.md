# Staging: the test copy of Endorse

Staging is a separate copy of Endorse for checking changes before customers get them. It has its own website, backend, database and logins.

| Part | Live | Staging |
|---|---|---|
| Branch | `main` | `staging` |
| Website (Cloudflare Worker) | `endorsemain`, use-endorse.com | `endorsemain-staging`, staging.use-endorse.com |
| Backend (Vercel project) | `endorsemain-functions-u2j6` | `endorse-backend-staging` |
| Database and logins (Firebase) | `endorse-app` | `endorse-staging-f0d4f` |
| Payments (Polar) | Production | Sandbox |

## Two rules

1. **Never put a live key in staging**, above all the Firebase key and the Polar production token.
2. **Never copy customer data into it.** Use made-up accounts and documents.

The code helps: a staging build or backend that finds live settings stops with an error saying which one.

## Setting it up (once)

### 1. Firebase: database and logins

1. In the [Firebase console](https://console.firebase.google.com), create a project named `endorse-staging`. Analytics isn't needed. Note the **project ID**, which may have extra characters.
2. **Firestore Database** → create a database in **production mode**, in the same region as the live one.
3. **Authentication** → **Sign-in method** → turn on Email/Password and Google.
4. **Authentication** → **Settings** → **Authorized domains** → add `staging.use-endorse.com`.
5. **Project settings** → **General** → add a **Web app**. Keep its config values for step 3.
6. **Project settings** → **Service accounts** → **Generate new private key**. Keep it for step 2, then delete the downloaded file. Never commit it.
7. Deploy the database rules from this repo:

   ```bash
   npx firebase-tools deploy --only firestore:rules --project endorse-staging-f0d4f
   ```

### 2. Vercel: backend

1. **Add New → Project** → import this repo again. Name it `endorse-backend-staging`, with **Root Directory** `functions` and framework preset **Other**.
2. Add these environment variables before deploying:

   | Name | Value |
   |---|---|
   | `APP_ENV` | `staging` |
   | `APP_URL` | `https://staging.use-endorse.com` |
   | `EMAIL_ALLOWLIST` | Who staging may email, separated by commas: `tester@gmail.com, @yourcompany.com` |
   | `FIREBASE_SERVICE_ACCOUNT` | The **staging** key from step 1 |
   | `RESEND_API_KEY` | A new Resend key made just for staging |
   | `POLAR_SERVER` | `sandbox` |
   | `POLAR_ACCESS_TOKEN`, `POLAR_PRODUCT_PRO`, `POLAR_PRODUCT_BUSINESS` | From the Polar **sandbox** |
   | `POLAR_WEBHOOK_SECRET` | From step 4 |
   | `CRON_SECRET` | A new long random string |
   | `ANTHROPIC_API_KEY` | Optional: only for summaries and the chat assistant |

   Leave out the WhatsApp, Paystack and Stripe keys.
3. In the project's settings, set the **production branch** to `staging`, then deploy that branch.
4. Open the backend's address. It should show `{"ok":true,"service":"endorse-api"}`. If it fails, the deployment's logs say which setting is wrong.

### 3. Cloudflare: website

1. **Workers & Pages** → create a Worker from this repo, named exactly `endorsemain-staging`.
2. Build settings:

   | Setting | Value |
   |---|---|
   | Production branch | `staging` |
   | Root directory | `/frontend` |
   | Build command | `npm ci && npm run build` |
   | Deploy command | `npx wrangler deploy --config wrangler.staging.jsonc` |

3. **Build** variables (not runtime variables):

   | Name | Value |
   |---|---|
   | `SKIP_DEPENDENCY_INSTALL` | `true` |
   | `VITE_APP_ENV` | `staging` |
   | `VITE_API_URL` | The staging backend's address from step 2, without a `/` at the end |
   | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | From the staging web app in step 1 |
   | `VITE_FIREBASE_MEASUREMENT_ID` | `none` (analytics is off on staging) |

4. Add the custom domain `staging.use-endorse.com` to this Worker.

The live Worker may also try to build the `staging` branch as a preview. That build fails on purpose, because it has no staging settings. To stop the failure notices, turn off preview builds for the live Worker.

### 4. Polar: test payments

In the Polar **sandbox**, add a webhook to `https://YOUR-STAGING-BACKEND/polarWebhook` with the same events as the live one. Put its secret in `POLAR_WEBHOOK_SECRET` and redeploy the backend.

### 5. Check it works

- [ ] Every page shows the red **TEST SITE** label.
- [ ] A new account appears in the **staging** Firebase project and not in the live one.
- [ ] A document sent to an approved tester arrives with `[TEST]` in the subject, and its link opens staging.
- [ ] Sending to an address that isn't approved fails.
- [ ] A Polar sandbox payment turns on the plan.

If a page logs that Firestore needs an index, open the link in the browser console to create it.

## Releasing a change

1. Merge the change into `staging` and wait for the website and backend to deploy.
2. If `firestore.rules` changed, deploy the rules to staging.
3. QA tests it on staging and records the result.
4. The release approver says yes.
5. Open a pull request from `staging` to `main` and merge it. That releases the website.
6. Check that the live backend deployed in Vercel, and deploy the rules to `endorse-app` if they changed.
7. Do a quick check on the live site.

For an urgent fix, release to `main` first, then merge `main` back into `staging`.

## Not covered on staging

- WhatsApp sending, which needs its own test number.
- Profile photo and logo uploads, unless Firebase Storage is set up for the staging project.
