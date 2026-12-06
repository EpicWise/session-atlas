# Session Atlas (prototype)

Requires Node 18+ and Claude Code. MIT licensed.

Local-only dashboard and idea graph over your Claude Code sessions. Nothing leaves your machine.

```bash
npm install
npm run build                     # Tailwind CSS + scan + graph → ./session-atlas.html
node bin/atlas.js --open          # rebuild and open
node bin/atlas.js --archive       # first copy transcripts to ~/.session-atlas/archive (kept past the 30-day cleanup)
node bin/atlas.js serve --open    # local server: full transcripts, subagent conversations, live updates
```

With `serve`, each session page can also continue the session:

- **Open in Terminal** runs `claude --resume <id>` in a new Terminal window (macOS; elsewhere it copies the command).
- **The message box** continues the session through the Claude Agent SDK. Replies stream in, and every permission prompt
  shows as an Allow once / Allow for this session / Deny card. Nothing skips the prompts.
- **Branch from here** on any earlier prompt forks the session at that point, so you can rewrite the prompt.
- A session written to in the last 2 minutes may still be open in a terminal, so messages and Terminal resumes go to a
  copy (`--fork-session`). Two processes never write the same transcript.
- Each message re-sends the session's context, so it costs about what the same message would cost in the terminal.

`serve` binds to 127.0.0.1 only. API calls need a token that changes on every start and is embedded in the page,
requests whose Host header isn't local are refused, and POSTs from another origin are refused.

Options: `--projects <dir>` (default `~/.claude/projects`), `--out <file>`, `--archive-dir <dir>`.

## How it works

- `src/scan.js` reads transcripts, rolls subagents into their parent session, and maps worktree file paths back to `<repo>:<path>`.
  It picks up `*decisions*.tsv` logs next to your projects.
- `src/graph.js` builds a [graphology](https://graphology.github.io/) graph of sessions ↔ tickets, branches, files, PRs and title words.
  It weights each shared entity by rarity, projects the graph onto sessions, and runs Louvain to find idea clusters.
  It also computes the resume queue, effort-vs-outcome chart and stages.
- `src/render.js` + `src/client.js` write one self-contained HTML file styled with Tailwind (palette: Crail, Cloudy, Pampas, White).
- `src/transcript.js` + `src/server.js` read a conversation on demand (prompts, replies, tool calls with results,
  subagents linked to the call that spawned them) and stream a "changed" event while a session is still being written.
- `src/chat.js` runs a message through the Agent SDK (`resume`, `forkSession`, `resumeSessionAt`, `canUseTool`).
- `session-atlas.graph.json` is the full graph export, for reuse elsewhere.

## Legacy

`legacy/generate.js` is the original zero-dependency script this grew from: it writes one static HTML page
with every session and its full transcript (`node legacy/generate.js [projectsDir] [out.html]`).
The output contains your conversations, so don't publish it.
