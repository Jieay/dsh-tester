# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-04

### Added

- `tester` agent preset: test-engineer persona, browser tools, evidence-first reporting rules.
- `tester_subagent` tool: delegate a test task from any session to the tester role.
- `web_audit` tool: audit a set of URLs for blank render, uncaught exceptions, console errors,
  failed requests, HTTP >= 400 responses, framework error overlays, and screenshots.
  `setupSteps` logs in once and reuses the same browser session for every audited page.
- `web_flow` tool: drive one declared user journey (`goto`, `click`, `fill`, `press`, `select`,
  `hover`, `wait`, `waitFor`, `expectVisible`, `expectHidden`, `expectText`, `expectValue`,
  `expectUrl`, `expectNoErrors`, `screenshot`) and report which step broke.
- Browser resolution prefers an installed Google Chrome or Microsoft Edge, so installing the
  plugin downloads no browser.
- Screenshots and a JSON evidence sidecar per run, under `.dsh-tester/`.

[Unreleased]: https://github.com/Jieay/dsh-tester/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.0