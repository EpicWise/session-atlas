# Session Atlas

**See what your AI coding sessions actually produced.** Session Atlas reads your Claude Code transcripts, groups
hundreds of sessions into the ideas they were really about, shows which work returned the most for what it cost, and
lets you search, read and continue any session. Everything runs on your machine; nothing leaves it.

<p align="center">
  <img src="docs/session-atlas-demo.gif" width="560" alt="Animation: 412 Claude Code sessions scatter, gather into 7 idea clusters, then recolour by token yield to show how much spend never merged a PR.">
</p>
<p align="center"><sub>Demo data: 412 sessions grouped into 7 ideas, then coloured by token yield.</sub></p>

Requires Node 22.14+ and Claude Code. MIT licensed. Run the tests with `npm test`.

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
- **Edit & retry** (on hover over any earlier message of yours) rewrites that message and continues from there in a copy
  of the session; the original stays as it is.
- A session written to in the last 2 minutes may still be open in a terminal, so messages and Terminal resumes go to a
  copy (`--fork-session`). Two processes never write the same transcript.
- Each message re-sends the session's context, so it costs about what the same message would cost in the terminal.

A session with subagents also has **Watch on the floor**: the run drawn as an office, with the lead's room and one room
per subagent type or team around a hub. Each subagent gets a desk, shows its latest tool call while it works, and a dot
crosses the floor when the lead hires it and when it reports back. Beside the floor: spend, tool calls, who spent what,
and a log. A finished session replays with play, seek and 4×–32× speeds, and long quiet stretches are shortened and
marked on the seek bar. A session still being written plays live and updates as its transcripts change.

`serve` binds to 127.0.0.1 only. API calls need a token that changes on every start and is embedded in the page,
requests whose Host header isn't local are refused, and POSTs from another origin are refused.

Options: `--projects <dir>` (default `~/.claude/projects`), `--out <file>`, `--archive-dir <dir>`.

## How it works

- `src/scan.js` reads transcripts, rolls subagents into their parent session, and maps worktree file paths back to `<repo>:<path>`.
  It picks up `*decisions*.tsv` logs next to your projects.
- `src/graph.js` builds a [graphology](https://graphology.github.io/) graph of sessions ↔ tickets, branches, files, PRs and title words.
  It weights each shared entity by rarity, projects the graph onto sessions, and runs Louvain to find idea clusters.
  It also computes the resume queue, idea stages and token yield.
- **Token yield** (`src/pricing.js`, `src/github.js`): each response's tokens are counted once and priced per model at
  Anthropic API rates (override in `~/.session-atlas/pricing.json`). Useful work is files edited + commits + PRs, with
  merges checked through your `gh` login (cached an hour; skip with `--no-gh`). Yield = work ÷ cost, relative to your
  median, or a real break-even if you set what one unit of work is worth.
- **Speed:** parsed sessions are cached in `~/.session-atlas/cache/` and only changed transcripts are re-read, so a
  warm start takes well under a second (the first run reads everything). The cache holds conversation text for search,
  like the transcripts themselves, and never leaves your machine; delete the folder to rebuild it.
- **Links between sessions:** a ticket links sessions only when you typed it or it's in a branch name. Tickets Claude
  merely mentions are kept as mentions, used for matching decisions and for search.
- `src/render.js` + `src/client.js` write one self-contained HTML file styled with Tailwind (palette: Crail, Cloudy, Pampas, White).
- `src/transcript.js` + `src/server.js` read a conversation on demand (prompts, replies, tool calls with results,
  subagents linked to the call that spawned them) and stream a "changed" event while a session is still being written.
- `src/chat.js` runs a message through the Agent SDK (`resume`, `forkSession`, `resumeSessionAt`, `canUseTool`).
- `session-atlas.graph.json` is the full graph export, for reuse elsewhere.

## Versions, updates and refresh

- The page shows the running version next to the title (`*` means local changes); it links to that release's notes.
- **Refresh** (with `serve`) restarts Session Atlas in place, in the same terminal, so new code, UI and styles load and
  every session is re-scanned. It needs Node's `process.execve` (Node 23.11+); on older Node it re-scans without restarting.
- When GitHub has a newer release, an **Update** notice shows its notes. On a clean checkout of `main`, **Update & restart**
  runs `git pull --ff-only` (and `npm ci` if dependencies changed), then refreshes. The check only asks GitHub for this
  repository's latest release; turn it off with `--no-update-check`.

## Releases

Releases are automatic. Every merge to `main` runs [semantic-release](https://semantic-release.gitbook.io/) in GitHub
Actions (`.github/workflows/release.yml`). It reads the [Conventional Commit](https://www.conventionalcommits.org/)
messages since the last tag (pull requests are squash-merged, so that's each PR's title) and:

| PR title starts with | Release |
|---|---|
| `fix: …` | patch (0.3.0 → 0.3.1) |
| `feat: …` | minor (0.3.1 → 0.4.0) |
| `feat!: …` or a `BREAKING CHANGE:` footer | major |
| `docs:`, `chore:`, `refactor:`, `test:`, `ci:` … | no release |

It tags `vX.Y.Z` and publishes a GitHub Release with the notes. Nothing is pushed back to `main` and nothing is
published to npm; [the Releases page](https://github.com/EpicWise/session-atlas/releases) is the changelog. The app reads
its version from the latest tag. Preview the next release locally with `GITHUB_TOKEN=$(gh auth token) npm run release:dry`.

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/EpicWise/session-atlas/issues/new/choose).
`main` is protected: every change goes through a pull request, and the tests must pass before it can merge.
See [CONTRIBUTING.md](CONTRIBUTING.md).
