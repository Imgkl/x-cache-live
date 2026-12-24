# Changelog

Versions are calendar-based (`vYYYY.MM.N`). Pushing a version tag tests the
code, publishes the image and writes the GitHub release from the entry here.

Images: `ghcr.io/imgkl/x-cache-live:<version>`, or `:latest`, for amd64 and arm64.

## v2026.12.2 — 2026-12-25

- **Times follow your time zone.** Set `TZ` in `compose.yaml` and every time in
  the app follows it, with the right label. Before, the pages always showed
  Indian time. If `TZ` is missing or isn't a time zone, times are in UTC and the
  log says so; a typo there can no longer make a refresh fail.
- Agent reads per day are counted by the days of that zone.
- "X rate limit, resumes at …" now says which time zone it means.

## v2026.12.1 — 2026-12-25

- **First-time setup.** A new install now walks you through it: connect X, add
  the three AI keys (tried out as you paste them), choose your folders, and
  bring in the latest 50, 200 or all of your bookmarks. You can leave it at any
  point and carry on later. Libraries that already have posts never see it.
- Folders you don't need can be switched off during setup, and your own added.
- While bookmarks come in, a card shows how far it is and how long is left. If
  it stops, it says why, and Continue picks up the missing ones.
- Fetch all puts every post in its place in X's order as it is saved. Before, a
  run that stopped halfway could leave older posts on top.
- The setup page says so when the address you're on is one X may not accept.
- Refresh no longer overlaps the search box on medium-width windows.

## v2026.12.0 — 2026-12-24

First public release.

- Pulls your X bookmarks, saves their text and pictures, and sorts each one
  into a folder. Search by words or by meaning, tag, and correct by hand.
- A new install starts empty, with 15 folders and a filing guide.
- Read-only MCP server for agents, with a token per agent.
- Ready-made images for amd64 and arm64, so nothing is built on your machine.
