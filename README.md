# Endorse

Endorse lets people send documents, get them signed online, and prove later that a signed document is genuine.

Live site: **[use-endorse.com](https://use-endorse.com)**

## What it does

- **Sign documents:** upload a PDF or Word file, add signers, and send it by email or WhatsApp.
- **Verify documents:** anyone can check that a signed document hasn't been changed.
- **Teams:** invite colleagues and work on documents together.
- **AI help:** summaries of documents and a chat assistant.
- **Plans:** 3 free documents, then Pro or Business plans paid through Polar.

## How it fits together

| Part | Folder | Where it runs |
|---|---|---|
| **Website**: everything users see | `frontend/` | Cloudflare |
| **Backend**: sends emails, handles payments, processes documents | `functions/` | Vercel |
| **Database and logins** | `firestore.rules` | Firebase (project `endorse-app`) |

Other services: **Resend** sends emails, **Polar** takes payments, **Anthropic** powers the AI features, and **Meta WhatsApp** sends WhatsApp messages.

`scripts/` holds one-off admin scripts. You won't need them day to day.

## Run it on your computer

You need **Node.js 22** and **npm**.

### 1. Website

```bash
cd frontend
npm install
cp .env.production .env.local
npm run dev
```

Open **http://localhost:8080**.

> ⚠️ This setup talks to the **live** backend and database, so what you do is real: emails get sent and data gets saved. Use a test account.

### 2. Backend (only if you're changing it)

Ask the team for the backend's secret keys, put them in `functions/.env`, then run:

```bash
cd functions
npm install
npm run vercel-build
PORT=8081 npm run server
```

Then set `VITE_API_URL=http://localhost:8081` in `frontend/.env.local` and restart the website. The full list of keys is in [`functions/server/README.md`](functions/server/README.md).

## Putting changes live

| What changed | How it goes live |
|---|---|
| **Website** (`frontend/`) | Push to `main`. Cloudflare builds and publishes it within a few minutes. |
| **Backend** (`functions/`) | Push to `main`, then check Vercel. If no new deployment appears, click **Create Deployment** in the Vercel project. |
| **Database rules** (`firestore.rules`) | Run `firebase deploy --only firestore:rules` |

To test changes before customers get them, use the staging copy: see [`docs/STAGING.md`](docs/STAGING.md).

Before you push, make sure the code builds:
- website: `cd frontend && npm run build`
- backend: `cd functions && npm run build`

If a Cloudflare build fails, the site keeps showing the last working version.

## Rules

- **Never commit secrets** (`.env`, service account keys). `.gitignore` already blocks the common ones.
- **Work on a branch** and merge to `main` when it's ready, because `main` goes live.
- **Keep `e-ndorse.online` running.** Older emails link to it.
