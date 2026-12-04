/**
 * Browser acquisition for the tester tools.
 *
 * The tools drive a real Chromium-family browser. `playwright-core` is the only
 * package dependency (it downloads no browsers), and the launched browser is
 * resolved in this order so an installation almost never needs a 150 MB
 * download:
 *
 *   1. an explicit `channel` from plugin Config / tool argument,
 *   2. `chrome` (the user's installed Google Chrome),
 *   3. `msedge`,
 *   4. whatever Chromium `playwright` itself has on disk.
 *
 * If `playwright-core` cannot be imported from the install location, a
 * previously npx-cached copy is used as a last resort.
 * @module @jieay/dsh-tester/browser
 */

import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MODULE_NAMES = ['playwright-core', 'playwright']

/** Candidate directories that may hold a npx-cached Playwright. */
function npxRoots() {
  const roots = []
  const npx = join(homedir(), '.npm', '_npx')
  if (existsSync(npx)) {
    for (const entry of readdirSync(npx)) {
      const candidate = join(npx, entry, 'node_modules')
      if (existsSync(candidate)) roots.push(candidate)
    }
  }
  return roots
}

let cachedModule

/**
 * Import Playwright, preferring normal resolution and falling back to a
 * npx-cached copy. The module is memoized for the life of the process.
 * @returns {Promise<typeof import('playwright-core')>} the Playwright module.
 */
export async function loadPlaywright() {
  if (cachedModule) return cachedModule
  const failures = []
  for (const name of MODULE_NAMES) {
    try {
      cachedModule = await import(name)
      return cachedModule
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const require = createRequire(import.meta.url)
  for (const root of npxRoots()) {
    for (const name of MODULE_NAMES) {
      const entry = join(root, name)
      if (!existsSync(entry)) continue
      try {
        cachedModule = require(entry)
        return cachedModule
      } catch (error) {
        failures.push(`${entry}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  throw new Error(
    'The tester tools need the `playwright-core` package. Run `pnpm add playwright-core` in the '
      + 'plugin directory and reinstall the bundle. Attempts:\n' + failures.join('\n'),
  )
}

/** Launch strategies, most specific first; each is `playwright.chromium.launch` options. */
function launchCandidates(preferred) {
  const base = { headless: true }
  const list = []
  if (preferred) list.push({ ...base, channel: preferred })
  list.push({ ...base, channel: 'chrome' }, { ...base, channel: 'msedge' }, base)
  return list
}

/**
 * Launch a browser, trying each installed channel in turn.
 * @param {object} [options] launch options.
 * @param {string} [options.channel] an explicit Playwright channel to try first.
 * @param {boolean} [options.headless] defaults to true.
 * @returns {Promise<{ browser: import('playwright-core').Browser, channel: string }>} the browser and the channel that worked.
 */
export async function launchBrowser(options = {}) {
  const playwright = await loadPlaywright()
  const headless = options.headless !== false
  const failures = []
  for (const candidate of launchCandidates(options.channel)) {
    const { headless: _ignored, ...rest } = candidate
    const attempt = { ...rest, headless }
    try {
      const browser = await playwright.chromium.launch(attempt)
      return { browser, channel: attempt.channel ?? 'bundled-chromium' }
    } catch (error) {
      failures.push(`${attempt.channel ?? 'bundled-chromium'}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new Error(
    'No usable browser for the tester tools. Install Google Chrome or Microsoft Edge, or run '
      + '`npx playwright install chromium`. Attempts:\n' + failures.join('\n'),
  )
}