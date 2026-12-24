# X-Cache

Your X bookmarks as a white, Pinterest-style wall, sorted into folders. Refresh brings new bookmarks in, saves their text and pictures, and files each one. It runs in one Docker container on your own machine (it was built for a Raspberry Pi) and keeps everything there.

- **Stack:** Node 24, Hono, SQLite (better-sqlite3), sharp, zod. The web app is React 19, Vite and Tailwind.
- **A new install starts empty** and walks you through it: connect X, add three keys, choose the folders, bring in your bookmarks. X only gives out the latest 800.
- **Nothing personal is in this repo.** Posts, pictures, keys, the folder list as you changed it and your own guide all live in `data/`, which git ignores.

**Install it → [DEPLOY.md](DEPLOY.md)** · Images for amd64 and arm64: `ghcr.io/imgkl/x-cache-live` · [What changed](CHANGELOG.md)

## How a post gets its folder

1. **Your rules** first: an author, a site or a word always goes to a folder (Settings › Classifier › Author rules).
2. **The nearest posts you filed yourself** are looked up by meaning (Gemini embeddings). They serve as examples.
3. **The judge** (an OpenAI model) picks the folder. It reads the folder descriptions, your filing guide and those examples.
4. **The grader** (TypeSafe Jev) scores the pick and answers the yes/no tag questions. At 0.7 or more the post is filed quietly, below that it is filed as a best guess marked *Unsure*.

Every decision is kept and shown under *Why here?*. A post you filed yourself is never moved. The more you file by hand (or answer on the Teach page), the better the examples get.

The guide's main rule: jokes and chatter go to Misc whatever they are about, and real things go by topic. Change it in Settings › Classifier › Filing guide.

## What it costs

You pay the providers directly: $0.001 for each bookmark read from X, and about $0.005 for each new post (author and pictures from X, plus sorting). A refresh with nothing new is about $0.01. A first Fetch all of 800 bookmarks comes to roughly $5. Activity shows what every run cost.

## What's in the app

| Where | What |
|---|---|
| Library | The wall, folders, search by words and by meaning, filters, Refresh, and a menu with Fetch all, Dry run, Re-classify and Re-tag |
| A post | Move it, see *Why here?*, copy a share link, unbookmark it on X |
| Teach | Posts on the border between two folders. Your answers become examples and rules in the guide |
| Activity | Every run with its cost, plus the credit left with each provider |
| Accuracy | Replays the posts you filed by hand and shows how often the app agrees |
| Settings | Keys, classifier, folders, schedule and budget, MCP, login, checks, archive, export |

Times are in the zone set by `TZ` in `compose.yaml` (UTC if it isn't set), for everyone who opens the app.

## MCP for agents

`POST /mcp` lets agents search and read the library, never change it. It's off until you make a token in **Settings › MCP for agents**. Give each agent its own, so you can remove one without cutting off the others. A token is shown once and stored only as a hash.

- **Tools:** `search_bookmarks` (by meaning and words, with small pictures), `get_bookmark`, `get_bookmarks` (up to 25), `list_folders`, `list_tags`, `recent_bookmarks`. Lists page with `offset`/`next_offset`, and every answer says when X was last read.
- **Protocol:** 2026-07-28 (no handshake), and 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 for older clients. Plain JSON answers, no sessions. Requests with an `Origin` other than `PUBLIC_BASE_URL` are refused.

## Development

```bash
npm ci && npm --prefix web ci
npm run build                    # web/dist + server/dist
npm run mocks                    # stand-ins for X, OpenAI, Gemini and TypeSafe on :9990; prints the line that starts the app against them
npm --prefix web run dev         # Vite on :5173, passes /api /auth /media /eval to :8080
```

The tests and the mocks use a **made-up library**: 620 posts by invented people, written by `mocks/sample.ts` and always the same. `npm run sample -- some/folder` writes it out as a bundle.

```bash
npm run typecheck
npm test                         # about 3 minutes on a Pi, no network needed
npx vitest run --shard=1/3       # or in parts
./scripts/e2e-mock.sh            # the built server against the mocks, from first start to accuracy test; run it on its own
```

| Variable | What it does |
|---|---|
| `PORT`, `HOST` | 8080 on every address |
| `DATA_DIR` | `./data`, or `/data` in Docker |
| `PUBLIC_BASE_URL` | the https address you open the app on, for X's callback and for MCP |
| `APP_PASSWORD` | asks for this password (HTTP Basic) in front of everything |
| `DISABLE_LOGIN=1`, `DISABLE_SCHEDULER=1` | for tests |
| `SEED_DIR`, `CONFIG_DIR` | import a bundle on the first start; other starting folders, rules and guide |
| `X_API_BASE`, `OPENAI_BASE`, … | point a provider at the mocks |

To run your own build in Docker: `docker build -t x-cache-live:dev .`, and put that name in `compose.yaml`.

**Releasing:** add an entry for the new version to `CHANGELOG.md`, commit, then push a tag named like it (`vYYYY.MM.N`). GitHub Actions runs the tests, publishes the image and writes the release.

### Where things are

```
server/src/   app.ts (routes), db/ (migrations, first start), x/ (sign-in, bookmarks), enrich/ (X's answer → a stored post),
              classify/ (rules, neighbours, judge, grader, policy), jobs/ (refresh, accuracy test, schedule), labels/ (teach,
              learned rules, folder changes), tags/, mcp/, providers/http.ts (timeouts, retries, cost)
web/src/      the web app
config/       what a new install starts with: folders, rules, filing guide
mocks/        stand-in providers with faults on demand, and the made-up library
tests/        vitest, t01 to t25
```

A § in a comment points to the first build spec, which isn't in this repo.

## Good to know

- **Previews come from X's API.** X closed its embed service to apps in December 2026. A refresh reads the list first, then asks for authors, pictures and quoted posts only for the posts it will store. If X fails there, nothing is stored and the next refresh starts over.
- X sends no title or picture for a link in the cut-off part of a long post, so those posts show no link card.
- Videos are played from X, not stored.
- At most 25 folders.

## License

[MIT](LICENSE)
