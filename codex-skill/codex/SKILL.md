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

Codex can work inside the open Studio place through Roblox Studio's built-in MCP server.

- One-time setup (the user does this): in Studio, open **Assistant**, click **⋯ → Manage MCP Servers**, and turn on **Enable Studio as MCP server**. Then use **quick connect** there for **Codex CLI** (and **Claude Code**). Studio must be open with the place loaded.
- Check it worked: `codex mcp list` should show a Roblox Studio server. If it doesn't, ask the user to run quick connect again. Don't guess a config.
- In the prompt, tell Codex to use its Roblox Studio MCP tools to read and change the place, that the code is Luau, and which services are involved (for example DataStoreService or RemoteEvents).
- Use `--sandbox workspace-write` only when the user asked for changes. MCP tools can edit the live place, so for a review, tell Codex in the prompt not to change anything.
- If the MCP server isn't available, fall back to files: export the scripts with Rojo, point `-C` at that folder, and sync them back into Studio afterward.

## After it answers

Summarize what Codex said or changed. Check its edits yourself before calling the work done, and point out anything you disagree with.
