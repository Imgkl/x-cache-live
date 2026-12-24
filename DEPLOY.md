# Installing X-Cache

You need a 64-bit machine (amd64 or arm64; a Raspberry Pi prints `aarch64` for `uname -m`) with Docker and its Compose plugin, and about 1 GB of free disk. Nothing is built on it: the image comes from GitHub.

> **Keys:** enter them only on the app's **Settings** page, never in this folder or in `compose.yaml`. They are stored in `data/secrets.json` (readable by the app's user only), never written to the database, logs or exports, and never sent back to the browser: Settings shows just the last four characters.

## 1. Start it

```bash
mkdir x-cache-live && cd x-cache-live
curl -fsSL https://raw.githubusercontent.com/Imgkl/x-cache-live/main/compose.example.yaml -o compose.yaml
                                                # change the port, time zone or address in it
mkdir -p data && sudo chown 1000:1000 data      # the container runs as uid 1000
docker compose up -d
docker compose ps                               # "healthy" after about a minute
curl -s http://127.0.0.1:8080/api/health        # {"ok":true,…}
```

The first start creates `data/xcache.db` with 15 folders and no posts, and copies the starting folder list, rules and filing guide to `data/config/`.

## 2. Choose how you open it

X only accepts a callback address you registered, letter for letter. Settings lists the ones for your setup, with a copy button.

| | How you open it | Callback to register |
|---|---|---|
| **SSH tunnel** | `ssh -N -L 8080:127.0.0.1:8080 you@your-server`, then http://127.0.0.1:8080 | `http://127.0.0.1:8080/auth/x/callback` |
| **Tailscale** | on the server: `sudo tailscale serve --bg 8080`, then `https://<name>.<tailnet>.ts.net` | `https://<name>.<tailnet>.ts.net/auth/x/callback` |

- Use `http://127.0.0.1`, not `localhost` or a `.local` name: X insists.
- With Tailscale, also set `PUBLIC_BASE_URL` in `compose.yaml`, or the Public URL in Settings › Connections.

## 3. First time in the app

1. Choose a username and password.
2. **Settings › Connections**: paste the four keys (see below), Save, and press **Test** on each.
3. **Connect X** and approve on x.com.
4. In the Library, open the menu next to Refresh and choose **Fetch all**. It reads your latest 800 bookmarks at most and files them. Allow about half an hour for 800.
5. File a few posts yourself wherever a folder is wrong, or use the **Teach** page. Those become the examples for later posts.
6. Optional: Settings › Diagnostics runs one small real call per provider. Settings › Schedule refreshes by itself (off by default, and it stops at your monthly budget).

## 4. Backups, restore, updates

`data/` is all there is to save.

```bash
# leaves out the keys, and the live database because it may be mid-write: data/backup/xcache.db is its hourly copy
tar czf x-cache-backup-$(date +%F).tgz --exclude=data/secrets.json --exclude=data/logs --exclude='data/xcache.db*' data
# restore
docker compose down && tar xzf x-cache-backup-YYYY-MM-DD.tgz && rm -f data/xcache.db-wal data/xcache.db-shm && cp data/backup/xcache.db data/xcache.db && sudo chown -R 1000:1000 data && docker compose up -d
```

After a restore, enter the four keys again and press Connect X. Agents need new tokens too.

To update: `docker compose pull && docker compose up -d`. With a fixed version in `compose.yaml`, change it there first. The database is brought up to date on start, and an older version may not read it afterwards, so keep a backup from before. What changed is in [CHANGELOG.md](CHANGELOG.md).

## 5. Troubleshooting

| Symptom | Fix |
|---|---|
| Not healthy | `docker compose logs --tail=100`; check that `data/` belongs to 1000:1000 |
| *X isn't connected* | Settings › Connections › Connect X |
| X complains about `redirect_uri` | Register the exact address Settings shows for the page you're on |
| *Key failed: OpenAI (401)* | Paste a new key, Save, Test |
| *X rate limit, resumes at …* | Wait for that time |
| Budget reached | Raise it in Settings › Schedule, or wait for next month |

---

# Getting the keys

### X (Client ID for OAuth 2.0)
1. Go to **https://console.x.com** and sign in with the X account whose bookmarks you want.
2. Buy a small amount of credit: X API is pay-per-use with credits bought up front in the Developer Console, and your own bookmarks cost $0.001 each. A first Fetch all of 800 bookmarks uses about $3.20 of it, so $5 is a good start. (X advertises $20 of free credit when you save your first eligible card.)
3. **Create App** (name, description, use case: "Personal dashboard for my own bookmarks"). If the console asks for a Project first, create one.
4. In the app's **authentication / user authentication settings**, enable **OAuth 2.0**:
   - Type of app: **Native App** (a public client, no secret).
   - App permissions: **Read and write** (needed to unbookmark). On OAuth 2.0 the real permissions come from the scopes the app requests: `tweet.read users.read bookmark.read bookmark.write offline.access`.
   - **Callback URI / Redirect URL:** exactly the address(es) from step 2, for example `http://127.0.0.1:8080/auth/x/callback` and/or `https://<pi-name>.<tailnet>.ts.net/auth/x/callback`.
   - **Website URL:** any URL you own, e.g. `https://x.com/<your-handle>`.
5. Save, then open **Keys and tokens** and copy the **Client ID** (under OAuth 2.0). You don't need the API Key, Bearer Token or Client Secret.
6. In Settings: paste the Client ID → Save → **Connect X** → approve on x.com → Test.

### OpenAI (for Luna)
1. Add credit at **https://platform.openai.com/settings/organization/billing** (a few dollars is plenty).
2. Create a key at **https://platform.openai.com/api-keys** → "Create new secret key" → copy it (it's shown once).
3. In Settings: paste → Save → **Test** (checks access to `gpt-6-luna`).

### Google Gemini (for matching)
1. Open **https://aistudio.google.com/apikey** (Google AI Studio → API keys) and create a key. AI Studio creates a default Google Cloud project for you.
2. **Enable the paid tier:** go to **https://aistudio.google.com/billing** (or **Projects** at https://aistudio.google.com/projects → your project → **Set up billing**). New accounts use **Prepay**: buy credits, **minimum $5**; credits expire after 12 months; if the balance hits $0, the keys stop until you top up. Optionally set a project spend cap.
   - Why paid: on the free tier, Google marks the data as "Used to improve our products: Yes"; on the paid tier it's "No". Your bookmarks and images are personal, so use the paid tier. $5 covers years of use.
   - The Google Cloud $300 Welcome credit **can't** be used for the Gemini API.
3. In Settings: paste → Save → **Test**.

### TypeSafe (for Jev)
1. Sign up or log in at **https://console.typesafe.ai** and create a key at **https://console.typesafe.ai/keys**.
2. Add credits in the console's billing area.
3. In Settings: paste → Save → **Test** (`GET /v1/models`, free).

---

## Login and shared posts

The first visit asks for a username and password (only a scrypt hash goes to `data/secrets.json`). Change it in
Settings › Login; that needs the current password and signs out other devices.
Forgot it? Remove the `"login"` entry from `data/secrets.json`, then `docker compose restart`; the next visit sets a new one.

Share (in a post's detail view) copies `/p/<id>/<sig>/`: anyone opening it sees just that post until they sign in.
The link never expires; it stops working only if the post is archived. The signature only reaches that post and its media.
