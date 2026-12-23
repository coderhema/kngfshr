# Deploy kngfshr on Render

One always-on paid web service. The Starter plan (`starter`, the same size as `0.5c-512mb`) is 0.5 CPU and 512 MB RAM, about $7 a month. A 1 GB disk is about $0.25 a month. A $50 credit covers many months of this single service. The free plan sleeps and cannot attach a disk, so do not use it.

WhatsApp allows one linked session. The blueprint sets `numInstances: 1` and attaches a disk. A disk cannot be scaled, and Render stops the old instance before starting the new one. Do not add a `scaling` block, and do not raise the instance count in the dashboard. Two processes with the same auth folder will fight over the login.

## What the service runs

`render.yaml` builds with `npm ci && npm run build` and starts with `npm start` on Node 22. Render sets `PORT`. The process binds `0.0.0.0` on that port and serves:

- `GET /` is the public landing page. It loads Inter and JetBrains Mono from Google Fonts and Phosphor duotone icons from jsDelivr. It sets no cookies and runs no analytics. `/fischer.webp` is Fischer. `/fischer-mark.webp` is the header logo. `/stickers/` serves the pack used as character marks. `/favicon.ico` and `/favicon.png` are Fischer's head, `/apple-touch-icon.png` and the manifest icons are the same crop, `/favicon.svg` is a fallback, and `/og.png` is the WhatsApp preview image. The page reads `GET /stats.json` for totals only.
- `GET /stats.json` returns users, messages, direct messages, group messages, and community messages. It has no names, phone numbers, JIDs, or hashes, and caches for about 60 seconds. It does not replace `/dashboard`.
- `GET /healthz` returns `ok`. Render uses this as the health check. It does not wait for WhatsApp.
- `GET /cv/<token>` serves a saved CV when the token belongs to a profile.
- `GET /pair?token=...` shows the current pairing code. It stays hidden until `PAIR_TOKEN` is set, and a wrong token gets `401` with no code in the body.
- `GET /dashboard?token=...` and `GET /dashboard.json?token=...` show aggregate message counts. The page refreshes every 30 seconds. It stays hidden until `DASHBOARD_TOKEN` is set. A wrong token gets `401` and no counts. The page has no names, phone numbers, JIDs, or message text.

`DATA_DIR=/var/data` is the disk. Unless you override them, the process stores:

| Data | Path |
| --- | --- |
| WhatsApp auth | `/var/data/auth` |
| SQLite | `/var/data/kngfshr.sqlite` |
| CV files | `/var/data/cvs` |

`CV_PUBLIC_BASE` is left empty. On Render the process uses `RENDER_EXTERNAL_URL` (the `https://….onrender.com` origin) so the browser can fetch a CV. Set `CV_PUBLIC_BASE` yourself only when you put a different public origin in front.

On `SIGTERM` (a deploy or a manual stop) the process stops reconnecting, closes the WhatsApp socket, then closes SQLite and the HTTP server. Render does not allow `maxShutdownDelaySeconds` on a service that has a disk, so the process should exit as soon as that close finishes.

The pairing code is printed in the logs as `Pairing code: ABCD-EFGH` and, when `PAIR_TOKEN` is set, on `/pair`.

## Connect the repository

Render's git connection supports GitHub, GitLab, Bitbucket, and Cursor Origin. Cursor Origin is in beta. Only an admin of the Cursor workspace can connect it, and you cannot sign in to Render with a Cursor Origin account.

1. In the Render dashboard, open Account Settings and find Git Deployment Credentials.
2. Add a credential and choose Cursor Origin.
3. Install the Render app for the Cursor workspace when the browser asks.
4. Create a Blueprint and pick this repository. Render looks for `render.yaml` at the root.

If this repository is a Cursor Origin mirror of a GitHub repo, automatic deploys and pull request previews do not run for that mirror. Connect the GitHub repository instead.

If the Origin connection is unavailable (the beta rejects the workspace, or you are not a workspace admin), use one of these:

1. Push a mirror to GitHub, GitLab, or Bitbucket and create the Blueprint from that remote. This is the path with automatic deploys.
2. Build the `Dockerfile` in this repo and deploy the image. Render can pull a public image, or a private image from Docker Hub, GitHub Container Registry, GitLab Container Registry, Google Artifact Registry, or Amazon ECR. Image services do not redeploy on git push. Trigger a deploy from the dashboard, or call a deploy hook, when you publish a new image.

The Dockerfile installs Chromium and sets `TINYBROWSER_ENGINE=chromium` and `CHROMIUM_BIN=/usr/bin/chromium`, then runs `node dist/index.js` from `node:22-bookworm-slim`. The native Node blueprint (`render.yaml`) does not use the Dockerfile and has no Chromium package; it uses the bundled tinybrowser engine unless `TINYBROWSER_CDP_URL` points at an external browser. An image service still needs the same env vars, the same disk at `/var/data`, one instance, and health check `/healthz`. Set `DATA_DIR=/var/data` and `AUTH_MODE=pairing` in the dashboard. Render still injects `PORT` and `RENDER_EXTERNAL_URL`.

```bash
docker build -t kngfshr .
docker tag kngfshr YOUR_REGISTRY/kngfshr:latest
docker push YOUR_REGISTRY/kngfshr:latest
```

In Render: New → Web Service → Existing Image, then enter that image URL. Attach the disk under Advanced. Do not set a build command.

## Create the service from the blueprint

1. In Render: New → Blueprint. Select the repo and the `main` branch.
2. Render reads `render.yaml` and asks for every `sync: false` value. Enter them there. They are not stored in the repo, and later blueprint syncs will not overwrite them.
   - `NVIDIA_API_KEY` (optional; primary chat provider)
   - `OPENROUTER_API_KEY` (optional; chat fallback and decision model)
   - `JEV_API_KEY` (the `apikey_...` value, no `Bearer ` prefix)
   - `PAIRING_PHONE` (digits with country code, no `+` and no trunk `0`, for example `2348023008587`). If this is left blank, the service still binds `PORT` and `/healthz` returns 200. The log warns that WhatsApp login is off until the number is set.
   - `PAIR_TOKEN` (a long random string you choose; this is the password for `/pair`)
3. Apply the blueprint. The first deploy builds on Node 22, mounts `/var/data`, and waits until `/healthz` returns 200.
4. Open the service logs. With an empty auth folder the log prints a pairing code. The same code is at `https://YOUR-SERVICE.onrender.com/pair?token=YOUR_PAIR_TOKEN`. The page refreshes every few seconds. On the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead. Type the eight characters. The hyphen is only a separator.
5. After the phone links, the page says there is no code, and the log says WhatsApp connected. Later restarts reuse `/var/data/auth`.
6. If WhatsApp logs the number out, the process does not exit. It backs up `/var/data/auth`, clears that folder, and logs `Needs pairing: open /pair`. Open `/pair?token=YOUR_PAIR_TOKEN` for the new code. The page refreshes every few seconds, and an expired code is replaced.

Do not also set `CV_HOST`, `CV_PORT`, `AUTH_DIR`, `DATABASE_PATH`, or `CV_DIR` on the service. `CV_HOST=127.0.0.1` would make Render's health check fail. Those three paths, when set, replace the files under `DATA_DIR`.

`INTERACTIVE_MESSAGES` is false in the blueprint. Help, filters, and confirm stay as bullets with the index inside (`- *1. …*`). Students still reply `1`, `2`, and so on. Buttons and lists from this linked-device login render as "This message couldn't load" on WhatsApp Web and on the phone. Set the variable to `true` only if you want those controls anyway. `POLLS` defaults to on, so results, confirm, and short menus also send a one-choice poll beside that numbered text. Set `POLLS=off` for numbers only. A group poll vote is visible to everyone in the group.

Region defaults to your account. Frankfurt is closer to Nigeria than Oregon if you want to set `region` later. Changing region means a new disk; copy the data across before you delete the old one.

## Move an existing login instead of pairing again

Stop the bot everywhere else first. Two machines must not use the same WhatsApp auth at the same time.

1. On the machine that is already linked, stop the process (Ctrl+C or `SIGTERM`) and wait until it exits. That closes SQLite.
2. In the Render dashboard, suspend the service if a deploy is already running, so it is not connected while you copy.
3. Turn on SSH for the service (Settings → SSH) and copy the local data onto the disk. From the machine that has `./data`:

```bash
scp -r -s ./data/auth YOUR_SERVICE@ssh.YOUR_REGION.render.com:/var/data/auth
scp -s ./data/kngfshr.sqlite YOUR_SERVICE@ssh.YOUR_REGION.render.com:/var/data/kngfshr.sqlite
scp -r -s ./data/cvs YOUR_SERVICE@ssh.YOUR_REGION.render.com:/var/data/cvs
```

If `kngfshr.sqlite-wal` or `kngfshr.sqlite-shm` exist, copy those too. They are absent after a clean shutdown.

4. Resume the Render service and leave the local process stopped. The log should say WhatsApp connected without a new code.
5. Confirm with a DM to the bot, such as `!help`.

To pair again instead, delete `/var/data/auth` from the shell (`rm -rf /var/data/auth`) while the service is suspended, resume it, and use the new code from the logs or `/pair`. Delete that folder only when you mean to link the phone again. A real logout from the phone needs the same fresh pair.

Profiles, the catalog, and CV files live in the SQLite file and `/var/data/cvs`. Copying only `auth` keeps the WhatsApp login and starts with an empty catalog, which the next refresh fills.

## After it is up

A push to the linked branch rebuilds the service. Render stops this instance, then starts the new one. Expect a short gap where the bot is offline. The disk keeps the login, so it should reconnect without a new code.

`/healthz` only proves the process is listening. A failed WhatsApp login still passes the health check. Read the logs if messages stop.

Secrets added after the first blueprint sync are not filled in by the YAML. Set new ones on the service's Environment page.

## Pairing code after every deploy?

Open `https://<service>.onrender.com/healthz/storage`. `"persistent": false` means the WhatsApp login is on the container's own disk, which each deploy wipes. Fix: Starter plan or higher, add a disk mounted at `/var/data`, set `DATA_DIR=/var/data`, leave `AUTH_DIR` unset, keep one instance, then pair once at `/pair?token=<PAIR_TOKEN>`. The boot log also warns about this.
