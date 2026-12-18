---
name: codex
description: Hand a task to OpenAI Codex (the user also calls it "Astra") through the local Codex CLI, using the user's ChatGPT plan. Use when the user says "ask Codex", "ask Astra", "have Codex/Astra review/write/fix this", or wants a second opinion from Codex on code, including Roblox/Luau scripts.
---

# Codex (Astra)

Codex is OpenAI's coding agent. The user calls it **Astra**. It runs here as the `codex` CLI, signed in with the user's ChatGPT plan, so it needs no API key.

## Before the first call

1. Run `codex login status`. If it shows not logged in, tell the user to run `codex login` themselves in a terminal (it opens a browser), then stop.
2. If `codex` is not found, tell the user to run `npm i -g @openai/codex` (needs Node.js), then `codex login`.

## How to call it

Write a self-contained prompt. Codex can't see this conversation, so include the goal, the file paths and any constraints.

Review or questions (can't change files):

```bash
codex exec --sandbox read-only -C "<project folder>" -o /tmp/codex-out.txt "<prompt>"
```

Let it edit files (only when the user asked Codex to make changes):

```bash
codex exec --sandbox workspace-write -C "<project folder>" -o /tmp/codex-out.txt "<prompt>"
```

- Add `--skip-git-repo-check` if the folder isn't a git repo.
- Read the reply from `/tmp/codex-out.txt`. On Windows, use a path under `%TEMP%`.
- Give runs up to 10 minutes; Codex can be slow.

## Roblox Studio projects

- Codex only sees files on disk. If the game's scripts live only inside Studio, export them first: sync them with Rojo, or have the Roblox Studio MCP tools read the scripts and save them to a folder. Then point `-C` at that folder.
- Tell Codex the code is Luau for Roblox, and name the services involved (for example DataStoreService or RemoteEvents).
- After Codex edits files, push the changes back into Studio the same way they came out (Rojo sync or the Studio MCP tools).

## After it answers

Summarize what Codex said or changed. Check its edits yourself before calling the work done, and point out anything you disagree with.
