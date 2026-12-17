# LiveFlow Studio — Netlify Only v2.0.4

LiveFlow Studio is a community-built TikTok LIVE interaction dashboard. This version is designed for one Netlify project: the static dashboard, long-lived Node.js backend, WebSocket gateway, account system, and user data all deploy in the same Netlify site. It does not require a home PC to stay on, Railway, or a separate VPS.

The app is multi-user. Each creator registers their own LiveFlow username and password and receives an isolated workspace, counters, actions, sound library, TikTok LIVE connection, and private overlay keys.

## What is included

- Account registration and login; passwords are hashed with bcrypt.
- Per-user workspace data stored in Netlify Database (PostgreSQL).
- TikTok LIVE event connection via the community `tiktok-live-connector` package.
- Comment, gift, like, follow, share, join, and viewer events where the upstream connector provides them.
- Custom event rules, cooldowns, gift thresholds, comment keywords, alert messages, and sound actions.
- Browser Text-to-Speech for comments and gift notifications, played directly from the creator dashboard speaker.
- Default comment TTS is enabled for new and existing workspaces; comments are normalised from `comment`, `content`, or `text` payload fields.
- Private per-user OBS / TikTok LIVE Studio overlays for alerts, goals, and chat.
- User-specific audio uploads stored as database binary data (maximum 3 MB per file).
- Reconnecting Socket.IO client for temporary connection interruptions.
- Rate limiting on account endpoints and isolated tenant data.

## Important platform requirements

This project uses **Netlify Server**, not only static Netlify hosting. Netlify Server is in Early Access as of December 17, 2026, and is scheduled for General Availability on January 7, 2027. Your Netlify account/team must have access to the feature and a credit-based plan that supports it.

Netlify Server requires Node.js 24 or newer and Netlify CLI 27.17.0 or newer for local development. The server uses one instance (`scale.max = 1`) so the in-memory TikTok connector and WebSocket sessions stay together. Free/Personal plans are limited to one instance during Early Access.

Netlify Database is used for accounts, saved settings, actions, goals, counters, and sound files. It is provisioned by Netlify from the `@netlify/database` dependency and the SQL migration in `netlify/database/migrations/` during a Git-based/CLI deployment. Database compute and bandwidth consume Netlify credits; it is not a promise of unlimited free hosting.

**Do not use drag-and-drop static deploy for this project.** Drag-and-drop publishes the static site but does not build the Netlify Server or apply the database migration. Deploy using the GitHub import flow or Netlify CLI.

## Deployment — easiest path (GitHub + Netlify)

### 1. Upload this project to GitHub

1. Download and extract the ZIP.
2. Create a new, empty GitHub repository (for example, `liveflow-studio`).
3. Upload the *contents* of this project to the repository root. `netlify.toml`, `package.json`, `public/`, and `netlify/` must be at the root level. Do not place the whole project inside an extra nested folder.
4. Commit the files to the main branch.

### 2. Create the Netlify project

1. Open <https://app.netlify.com/>.
2. Choose **Add new project → Import an existing project**.
3. Select GitHub and choose the repository you just created.
4. Netlify should detect `netlify.toml`. Confirm:
   - Build command: `npm run build`
   - Publish directory: `public`
   - Node version: `24`
5. Before deploying, open **Project configuration → Environment variables** and add the required variable below.

### 3. Add the required secret

Create `LIVEFLOW_JWT_SECRET` with at least 32 random characters. Generate one in Windows PowerShell with:

```powershell
$bytes = New-Object byte[] 48
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToHexString($bytes).ToLower()
```

Copy the generated value into Netlify as:

- Key: `LIVEFLOW_JWT_SECRET`
- Value: the generated random string

Do not post this value in a public GitHub repository, chat, screenshot, or share it with other creators. If you change this secret later, all users will need to sign in again.

Optional environment variable:

- `LIVEFLOW_MAX_ACTIVE_LIVES`: maximum simultaneous creator LIVE connections on the single server instance. Defaults to `8`. Start with the default; raising it can overload the instance and increase usage.

### 4. Deploy

Start the deployment. Netlify installs the packages, provisions the managed database because `@netlify/database` is present, applies the SQL migration, builds the static frontend, and deploys the Netlify Server from `netlify/server/index.mjs`.

If your Netlify account does not show Netlify Server / Early Access support, this project cannot run its TikTok LIVE backend on that account yet. A static deploy alone is not a substitute.

### 5. Check the deployment

Open these URLs after the deployment finishes:

- `https://YOUR-SITE.netlify.app/` — app dashboard and account registration.
- `https://YOUR-SITE.netlify.app/health` — server and database health check. It should return JSON with `"ok": true`.

Register a LiveFlow account from the login screen. Usernames are 3–24 characters (letters, numbers, `_`, `.`); passwords are 10–128 characters. Keep the password safe: email-based reset is not included in this initial release.

## How creators use it

1. Open the public Netlify URL.
2. Select **Buat akun gratis** and create a LiveFlow account.
3. Sign in, enter the username of a TikTok account that is currently LIVE, and press **Hubungkan LIVE**.
4. Set up actions, sound alerts, TTS, and goals.
5. Keep the LiveFlow dashboard tab open during LIVE and click “Aktifkan suara browser” once. Audio alerts and TTS play directly from that tab.
6. Add the Screen / Goal / Chat overlay URL to OBS or TikTok LIVE Studio only when you want the visual overlay. OBS is not needed to hear LiveFlow audio. The client automatically reconnects when Netlify closes a WebSocket connection at its request-duration limit.

Each creator must use their own LiveFlow account. Never share dashboard passwords. Overlay links are bearer links: anyone who has a creator's overlay URL can view that creator's overlay events and play the linked sound files, so share them only with the intended streaming software.

## TikTok connection notice

The TikTok connection uses an unofficial community connector and publicly exposed LIVE event mechanisms. It is not an official TikTok API integration. TikTok may change the protocol, throttle connections, or block the connector, and some event types may not be available on every live stream. A username is sufficient for this connector; **do not enter your TikTok password or session cookie** into LiveFlow.

The target TikTok account must be actively LIVE and visible to the connector. This software does not automate likes, follows, gifts, comments, or other engagement actions back into TikTok.

## Deployment / runtime limitations

- Netlify Server Early Access has limits. Current Free/Personal server deployments run one instance and a server scales to zero after five idle minutes.
- Netlify WebSocket connections have a request-duration limit. The dashboard/overlay reconnects automatically, but the upstream TikTok connection can be interrupted when a server instance restarts or scales down. Reconnect to TikTok LIVE if the status shows disconnected.
- One active server instance is configured intentionally so all live sessions share the same in-memory event process. It is a low-volume starting point, not a high-scale public SaaS architecture.
- Netlify Server consumes credits while running; a small 1 GB instance uses 3 credits per hour. Free teams are not charged cash when credits run out, but Netlify can pause their projects until the next billing cycle. Netlify Database also consumes credits for compute and bandwidth.
- The current release does not include email verification, password reset, paid subscriptions, admin moderation, multi-instance clustering, or a guarantee of uninterrupted 24/7 TikTok connections.
- Event history and the active TikTok connection are runtime session data. Account settings, actions, goals, counters, and uploaded sound assets are saved to Netlify Database.

## Local development (optional)

Local development is for testing only; the deployed app does not use your PC as a live server.

1. Install Node.js 24 or newer.
2. Install dependencies: `npm install`.
3. Install Netlify CLI 27.17.0 or newer: `npm install -g netlify-cli`.
4. Link the project to a Netlify site with `netlify link`.
5. Initialize or connect the Netlify Database using `netlify database init` if it has not been created.
6. Add `LIVEFLOW_JWT_SECRET` to your local Netlify environment (or `.env` for local-only testing).
7. Run `netlify dev`.

Netlify's local database emulator and deployment database are separate environments. See the official Netlify Database local development guide before testing migrations.

## Project layout

```text
.
├── netlify.toml
├── package.json
├── public/
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   ├── overlay.html
│   ├── overlay.js
│   └── overlay.css
└── netlify/
    ├── server/
    │   └── index.mjs
    └── database/
        └── migrations/
            ├── 20261217000100_create_liveflow_accounts.sql
            └── 20261217000200_enable_comment_tts_and_audio_routing.sql
```


## Audio v2.0.4 — Speaker dashboard langsung

- Komentar, gift, follow, like, share, dan penonton bergabung memicu bunyi notifikasi dari dashboard, termasuk jika tidak ada aturan aksi yang cocok atau aksi sedang cooldown.
- TTS komentar dan gift dimainkan melalui browser/perangkat pada tab dashboard.
- Nilai `audioOutput` lama yang tersimpan sebagai `overlay` dipaksa menjadi `dashboard` saat workspace dibaca dan saat pengaturan disimpan.
- Overlay OBS hanya menampilkan elemen visual; audio tidak dimainkan ulang di overlay agar tidak bergantung pada OBS atau menghasilkan suara ganda.
- Klik “Aktifkan suara browser” sekali setelah membuka dashboard/masuk agar Chrome mengizinkan pemutaran audio otomatis selama sesi tersebut.

## v2.0.4 — Direct Dashboard Audio
Semua notifikasi audio diputar langsung dari tab dashboard yang sudah diaktifkan pengguna. OBS bersifat opsional untuk menampilkan overlay visual. Pengaturan lama yang mengarah ke audio overlay dinormalisasi ke speaker dashboard. Komentar, gift, follow, share, like, dan join memiliki alert bawaan apabila tidak ada aksi yang benar-benar dijalankan, termasuk saat aksi berada dalam masa cooldown.
