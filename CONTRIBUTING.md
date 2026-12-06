# Contributing to Session Atlas

Thanks for helping. Issues and pull requests are both welcome.

## Reporting a bug or an idea

[Open an issue](https://github.com/EpicWise/session-atlas/issues/new/choose) and pick a template. Session Atlas reads
your own conversations, so please keep transcript text, private file paths and secrets out of issues; they're public.

## Making a change

`main` is protected. Nobody, maintainers included, can push to it directly. Every change goes through a pull request,
and the tests (Node 22 and 24) must pass before it can merge.

1. Fork the repo (or create a branch if you have write access).
2. `npm install`, then make your change.
3. Run `npm test`, and try it in the app with `node bin/atlas.js serve`.
4. Open a pull request. **Its title must be a [Conventional Commit](https://www.conventionalcommits.org/)**, because
   pull requests are squash-merged and the title becomes the commit message that decides the release:
   - `fix: …` releases a patch, `feat: …` a minor version, `feat!: …` a major one.
   - `docs:`, `chore:`, `refactor:`, `test:`, `ci:` don't release.

Merging to `main` publishes the release automatically (tag plus GitHub Release notes).

## Tests

Tests use Node's built-in runner (`npm test`). Sample transcripts are generated at test time in `test/fixtures.js`;
never commit real session data. The transcript format is internal to Claude Code and can change between releases, so a
parser change should come with a test that pins the new shape.
