---
title: Secret Chancellor
emoji: ⚖️
colorFrom: blue
colorTo: red
sdk: docker
app_port: 7860
---

# Secret Chancellor — Global Couch Party Game

A **Secret Hitler** social deduction party game inspired by **Gaming Couch** & **Jackbox**:
- **Main Screen (`/host`)**: Animated council table showing **The Plot** (Liberal & Fascist tracks, Chaos pips, ballot reveals, card throws, and live speaking indicators).
- **Phone Controllers (`/join`)**: Players anywhere in the world scan the QR code or click the link to view their **Secret Dossier**, cast `JA!`/`NEIN!` votes, enact policies, and talk over **WebRTC Voice Chat**.

---

## Free Online Hosting Options (Permanent `https://` URL)

### Option 1: Hugging Face Spaces (Recommended Free Host — No Credit Card)
- **Why:** 100% free, permanent `https://...hf.space` URL, WebSockets/Socket.IO supported, and stays awake for **48 hours** of idle time (won't drop mid-game!).
- **Steps:**
  1. Create a free account on [huggingface.co](https://huggingface.co).
  2. Click **New Space** → choose **Docker** (Blank) → **Free CPU basic** → Create Space.
  3. Upload all project files (excluding `node_modules`) or `git push` to the Space repo.
  4. Once built, open `https://<your-username>-<space-name>.hf.space/host`.

### Option 2: Koyeb (Free Tier, GitHub Auto-Deploy)
- **Why:** Native WebSockets + HTTPS directly from a GitHub repo.
- **Steps:**
  1. Push this folder to a GitHub repo.
  2. On [app.koyeb.com](https://app.koyeb.com), create a **Web Service** from your GitHub repo (`npm start`, port `3000`, env `NO_TUNNEL=1`).

### Option 3: Render (Free Tier via `render.yaml`)
- **Note:** Render's free tier spins down after **15 minutes** of inactivity (wakes up on refresh, ~30s cold start).
- **Steps:** Push to GitHub → on [render.com](https://render.com) click **New + → Blueprint** and select this repo (`render.yaml` is already configured).

---

## Run Locally (With Automatic HTTPS Tunnel)

```bash
npm install
npm test
node server/index.js
```

Open `http://localhost:3000/host` — the server automatically opens an `https://` tunnel for phone mics and cross-country play.
