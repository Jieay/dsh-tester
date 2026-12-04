# Security Policy

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's [private vulnerability reporting](../../security/advisories/new) if it is available
for this repository, or contact the maintainer directly. Include:

1. what the issue is and where it lives,
2. the steps to reproduce it,
3. the impact you believe it has.

You can expect an initial reply within about a week. Once a fix is ready it ships in a patch
release, and the report is credited in the release notes unless you prefer otherwise.

## Scope

This plugin runs browser automation in the same process as DeepSeek Harness and writes files to
the session working directory, so these count as security-relevant:

- anything that lets a **page under test** read or write outside the artifacts directory,
- anything that lets a page escape the browser sandbox through how this plugin launches it,
- command or path injection through tool arguments,
- writing credentials, cookies, or storage state into evidence files.

## What this plugin does with your data

- It launches a browser and visits the URLs you or the agent give it. Those pages can see whatever
  a normal browser session for that URL would see.
- Screenshots and a JSON evidence sidecar are written to `.dsh-tester/` under the session working
  directory. **Screenshots contain whatever was on screen**, which can include personal data from
  the app under test. Review them before committing or sharing.
- It does not send evidence anywhere. There is no telemetry and no network call except to the
  pages being tested.
- It does not store credentials. Login is expressed as steps (`setupSteps`), and the resulting
  browser session lives only for that one call.

## Supported versions

Fixes go to the latest release line. Older minor versions are not patched separately.

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |