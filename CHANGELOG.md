# Changelog

Versions are calendar-based (`vYYYY.MM.N`). Pushing a version tag tests the
code, publishes the image and writes the GitHub release from the entry here.

Images: `ghcr.io/imgkl/x-cache-live:<version>`, or `:latest`, for amd64 and arm64.

## v2026.12.0 — 2026-12-24

First public release.

- Pulls your X bookmarks, saves their text and pictures, and sorts each one
  into a folder. Search by words or by meaning, tag, and correct by hand.
- A new install starts empty, with 15 folders and a filing guide.
- Read-only MCP server for agents, with a token per agent.
- Ready-made images for amd64 and arm64, so nothing is built on your machine.
