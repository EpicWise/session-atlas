<!--
The PR title becomes the commit message on main and decides the release:
  fix: …   → patch release      feat: …  → minor release
  docs: / chore: / refactor: / test: / ci: → no release
-->

## What and why

## How to check it

- [ ] `npm test` passes
- [ ] Tried it in the app (`node bin/atlas.js serve`), with a screenshot if the UI changed
- [ ] No real transcript content, private paths or secrets in code, tests or screenshots
