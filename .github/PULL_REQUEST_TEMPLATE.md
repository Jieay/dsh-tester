## What this changes

<!-- One or two sentences. Link the issue it closes: "Closes #12". -->

## Why

<!-- The failure mode or friction this addresses. -->

## How it was verified

<!-- Check what applies. A behaviour change needs a test that fails before it. -->

- [ ] `pnpm check` passes
- [ ] `pnpm test` passes locally
- [ ] Added or updated a test in `test/` covering the change
- [ ] Tried it in a live DSH session (say what you ran and what you saw)

## Notes for the reviewer

<!-- Tradeoffs, follow-up work, anything you deliberately left out. -->

## Checklist

- [ ] No new import from `@deepseek-ai/*` (it breaks `link:`-installed bundles)
- [ ] `CHANGELOG.md` updated under `## [Unreleased]` if user-visible
- [ ] Docs updated (`README.md` / `docs/DETAIL.md`) if behaviour or limits changed