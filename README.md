# dsh-tester

> A test-engineer agent role for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): a preset, a delegable test subagent, and two real-browser tools that catch the frontend breakage passing API tests miss.

[![CI](https://github.com/Jieay/dsh-tester/actions/workflows/ci.yml/badge.svg)](https://github.com/Jieay/dsh-tester/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@jieay/dsh-tester)](https://www.npmjs.com/package/@jieay/dsh-tester)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## The problem it solves

Your API tests pass, your unit tests are green, and the page is still unusable: it renders blank, the button does nothing, the list shows nothing.

None of that shows up in a backend test. It only shows up when a **real browser** loads the page, runs the JavaScript, and you look at what happened — console errors, uncaught exceptions, failed requests, HTTP 4xx/5xx, and whether anything rendered at all.

This bundle gives a DeepSeek Harness session exactly that, plus a role that knows what to do with it.

## What you get

| Piece | What it does |
| --- | --- |
| `tester` agent preset | A session role: test doctrine, browser tools, evidence-first reporting |
| `tester_subagent` tool | Any session can hand a test task to the tester role and get the result back |
| `web_audit` tool | Audits a set of URLs: render verdict, console, page errors, network, HTTP status, screenshots |
| `web_flow` tool | Drives one declared user journey (fill, click, assert) and reports which step broke |

## Install

Open **Plugins** in the DeepSeek Harness Web sidebar, choose **Add plugin**, and install `@jieay/dsh-tester`. Adding a bundle through the plugin manager both installs the package and selects the bundle; installation enables it by default.

You can do the same through the agent: ask it to install the bundle `@jieay/dsh-tester` (it calls `plugin_manager` `install_bundle`).

> `dsh plugin --profile web add @jieay/dsh-tester` installs the *package* through pnpm, but it does **not** select the bundle. Use it only if you then enable the bundle yourself under **Plugins**.

Then start a new session and pick **测试工程师 / Tester** as the agent preset, or delegate to it with `tester_subagent` from any session.

### Updating

Because this is published to npm with semver, DeepSeek Harness can list and apply updates: the Plugins page shows newer versions and upgrades in place, checking `engines.dsh` compatibility first. A git-pinned install has no version list, so prefer the npm package if you want one-click upgrades.

## Quick start

Ask the tester to audit a page:

```text
用 web_audit 审计 http://127.0.0.1:5173 的 / /orders /orders/new 三个页面
```

Or drive a journey:

```js
web_flow({
  url: 'http://127.0.0.1:5173/login',
  steps: [
    { action: 'fill', target: '#username', value: 'alice' },
    { action: 'fill', target: '#password', value: 'secret' },
    { action: 'click', target: 'role=button[name="登录"]' },
    { action: 'expectUrl', contains: '/dashboard' },
    { action: 'expectText', text: '订单列表' },
  ],
})
```

`web_audit` returns, per page: main-document status, title, `ok`, `whiteScreen`, matched framework error overlay, console errors, page errors, failed requests, HTTP >= 400 responses, a screenshot path, and a truncated-evidence count. `web_flow` returns per-step pass/fail plus the same page evidence and a failure screenshot.

Screenshots and a JSON sidecar land in `.dsh-tester/<audit|flow>-<timestamp>/` under the session working directory.

## Browsers

Only `playwright-core` is a dependency, so installing this plugin **downloads no browser**. The browser is resolved at call time, in order:

1. the `channel` from plugin config or the tool argument,
2. your installed **Google Chrome**,
3. **Microsoft Edge**,
4. whatever Chromium `playwright` already has on disk.

If you have Chrome or Edge installed, it works with no extra setup. If none of those exist, run `npx playwright install chromium`.

## Configuration

Edit the `tester-tools` row inside `preset-tester` in `cordis.patch.yml`, or pass the per-call arguments:

| Setting | Default | Meaning |
| --- | --- | --- |
| `artifactsDir` | `.dsh-tester` | Evidence directory, relative to the session working directory |
| `channel` | auto | Preferred browser channel: `chrome`, `chrome-beta`, `msedge`, `chromium` |
| `headless` | `true` | Run headless; set `false` to watch it click |
| `settleMs` | `1200` | Quiet period after each navigation, for client-rendered apps |

Per call you can override `channel`, `headless`, `settleMs`, and `timeoutMs`.

## Selector notes

`target` is a Playwright selector: `#id`, `.class`, `role=button[name="登录"]`, `button:has-text("登录")`. Prefer `role=` for clicks — a bare `text=登录` may match a heading instead of the button.

## Development

```bash
git clone https://github.com/Jieay/dsh-tester.git
cd dsh-tester
pnpm install
pnpm test     # starts a local fixture server and exercises both tools in a real browser
```

Tests run against `test/fixture.mjs`, a deliberately broken mini app (a working page, a blank page that throws, a page whose API returns 500, and a login form). CI runs the same suite on every push.

### Two constraints worth knowing

1. **The plugin imports nothing from `@deepseek-ai/*`.** A workspace bundle installed with `link:` is resolved by Node through its real path, so `@deepseek-ai/*` specifiers do not resolve and activation fails with `tester-tools ...: never started`. Tool schemas are therefore precompiled into `lib/schemas.json`; regenerate them with `lib/` changes in mind rather than hand-editing.
2. **Patch changes need a reinstall.** After editing `cordis.patch.yml`, run `plugin_manager` `remove_bundle` then `install_bundle` — a second `install_bundle` returns `already-installed` without re-applying the patch.

See [docs/DETAIL.md](docs/DETAIL.md) for the full behaviour and limits.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE) © 2026 Jieay