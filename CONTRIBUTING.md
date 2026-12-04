# Contributing

Thanks for considering a contribution. This is a small project, so the process is light.

## Reporting a bug

1. Search [existing issues](../../issues) first.
2. Open a new issue using the bug template.
3. Include: what you ran, what you expected, what happened, your DSH version
   (`dsh --version`), OS, and the browser it used (the tool result names it, for example `chrome`).

A tool result pasted verbatim is worth more than a description — it carries the evidence:
page status, console errors, and screenshot paths.

## Suggesting a feature

Open an issue describing the problem you want solved, not only the API you want. Test
coverage decisions here depend on what failure mode you are chasing.

## Submitting code

1. Fork the repository.
2. Create a branch: `git checkout -b feat/your-feature`.
3. Commit with [Conventional Commits](https://www.conventionalcommits.org/):
   `feat(audit): detect hydration mismatch overlay`, `fix(flow): wait for text instead of reading once`.
4. Open a pull request and describe the behaviour change.

### Development setup

```bash
git clone https://github.com/Jieay/dsh-tester.git
cd dsh-tester
pnpm install
pnpm check   # syntax check every module
pnpm test    # real-browser suite against the local fixture app
```

Tests start `test/fixture.mjs` — a deliberately broken mini app — and drive it through
`lib/run.js`. They need Google Chrome or Microsoft Edge installed, or run
`npx playwright install chromium` first.

### What CI runs

`pnpm check` and `pnpm test` on Node 20 and 22, Linux and macOS, on every push and pull request.
A pull request that changes behaviour should come with a test in `test/` that fails before the
change.

### Two constraints to respect

1. **Do not import from `@deepseek-ai/*`.** A bundle installed from a workspace directory with
   `link:` is resolved by Node through its real path, where those specifiers do not resolve;
   activation then fails with `tester-tools ...: never started`. Tool schemas live precompiled in
   `lib/schemas.json` for this reason.
2. **Changing `cordis.patch.yml` requires a reinstall** in a live profile: `plugin_manager`
   `remove_bundle` then `install_bundle`. A second `install_bundle` returns `already-installed`
   without re-applying the patch.

### Releases (maintainers)

```bash
# 1. update CHANGELOG.md and bump the version in package.json
pnpm check && pnpm test
git commit -am "chore(release): v0.x.0"
git tag -a v0.x.0 -m "Release v0.x.0"
git push origin main --tags          # tag push creates the GitHub Release
npm publish --registry=https://registry.npmjs.org   # scoped package publishes public
```

The npm registry must be the public one. A mirror such as `registry.npmmirror.com` can serve
reads but cannot accept a publish, so pass `--registry` explicitly.