/**
 * The evidence collector: everything the tester role needs to answer "the API
 * works, but can a user actually use the page?".
 *
 * A page audit records, per URL:
 *   - the main-document HTTP status and the rendered title,
 *   - `console.error` output and uncaught page errors,
 *   - failed requests and HTTP >= 400 responses,
 *   - framework error overlays (Vite / Next.js / Nuxt / Angular),
 *   - whether the app rendered anything (blank-page heuristic),
 *   - a screenshot on disk.
 *
 * Everything is bounded: long evidence lists are clipped with an explicit
 * omitted count, so one noisy page cannot flood the model context.
 * @module @jieay/dsh-tester/audit
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Maximum evidence lines kept per category. */
export const EVIDENCE_CAP = 20

/** Hard ceiling on pages audited in one call. */
export const PAGE_CAP = 25

/** Framework error overlays that mean "the app crashed while rendering". */
const OVERLAY_SELECTORS = [
  'vite-error-overlay',
  '#vite-error-overlay',
  'nextjs-portal',
  '#__next-build-watcher',
  'nuxt-error-boundary',
  '.nuxt-error-page',
  'angular-error-overlay',
  '[data-hydration-error]',
]

/**
 * Requests that are never evidence of a broken application: browser chrome
 * asks for a favicon on every navigation, and extensions inject their own URLs.
 * @param {string} url the request URL.
 * @returns {boolean} whether the URL should be ignored.
 */
export function isNoiseUrl(url) {
  const text = String(url ?? '')
  return /\/favicon\.ico(\?|$)/i.test(text)
    || /^chrome-extension:/i.test(text)
    || /^devtools:/i.test(text)
}

/**
 * Collapse whitespace and clip one evidence line.
 * @param {unknown} value raw evidence.
 * @returns {string} a single bounded line.
 */
export function line(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  // Playwright decorates locator call logs with ANSI styling; strip it so the
  // model reads plain text and terminal state cannot leak into the report.
  const flat = text.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()
  return flat.length > 400 ? `${flat.slice(0, 397)}...` : flat
}

/**
 * Deduplicate and clip an evidence list.
 * @param {string[]} items collected lines.
 * @param {number} [cap] maximum lines kept.
 * @returns {{items: string[], omitted: number}} kept lines and how many were dropped.
 */
export function clip(items, cap = EVIDENCE_CAP) {
  const unique = [...new Set(items.map(line).filter(Boolean))]
  if (unique.length <= cap) return { items: unique, omitted: 0 }
  return { items: unique.slice(0, cap), omitted: unique.length - cap }
}

/**
 * Make a filesystem-safe artifact name from a URL.
 * @param {string} url the page URL.
 * @returns {string} a short safe stem.
 */
export function artifactStem(url) {
  const stripped = url.replace(/^[a-z]+:\/\//i, '').replace(/[?#].*$/, '')
  const safe = stripped.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return (safe || 'page').slice(0, 80)
}

/**
 * Attach listeners that collect page failures for the current document.
 * @param {import('playwright-core').Page} page the page to observe.
 * @returns {{collect: () => object, reset: () => void}} the collector.
 */
export function attachCollectors(page) {
  const state = { consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], dialogs: [] }

  const onConsole = (message) => {
    if (message.type() !== 'error') return
    const source = message.location()?.url ?? ''
    if (isNoiseUrl(source)) return
    state.consoleErrors.push(line(message.text()))
  }
  const onPageError = (error) => {
    state.pageErrors.push(line(error?.message ?? error))
  }
  const onRequestFailed = (request) => {
    if (isNoiseUrl(request.url())) return
    state.failedRequests.push(line(`${request.method()} ${request.url()} — ${request.failure()?.errorText ?? 'failed'}`))
  }
  const onResponse = (response) => {
    const status = response.status()
    if (status < 400) return
    if (isNoiseUrl(response.url())) return
    state.httpErrors.push(line(`${status} ${response.request().method()} ${response.url()}`))
  }
  const onDialog = (dialog) => {
    state.dialogs.push(line(`${dialog.type()}: ${dialog.message()}`))
    dialog.dismiss().catch(() => {})
  }

  page.on('console', onConsole)
  page.on('pageerror', onPageError)
  page.on('requestfailed', onRequestFailed)
  page.on('response', onResponse)
  page.on('dialog', onDialog)

  return {
    collect: () => state,
    reset: () => {
      state.consoleErrors.length = 0
      state.pageErrors.length = 0
      state.failedRequests.length = 0
      state.httpErrors.length = 0
      state.dialogs.length = 0
    },
  }
}

/**
 * Inspect the rendered document for blank-page and error-overlay conditions.
 * @param {import('playwright-core').Page} page the page to inspect.
 * @returns {Promise<{title: string, textLength: number, rootChildren: number, overlay: string, whiteScreen: boolean}>} render facts.
 */
export async function inspectRender(page) {
  try {
    return await page.evaluate((selectors) => {
      const body = document.body
      const root = document.querySelector('#app, #root, [data-v-app], #__next, #__nuxt') ?? body
      const text = (body?.innerText ?? '').trim()
      let overlay = ''
      for (const selector of selectors) {
        const found = document.querySelector(selector)
        if (found) {
          overlay = selector
          break
        }
      }
      const textLength = text.length
      const rootChildren = root ? root.children.length : 0
      return {
        title: (document.title ?? '').trim(),
        textLength,
        rootChildren,
        overlay,
        whiteScreen: textLength < 20 && rootChildren === 0 && !overlay,
      }
    }, OVERLAY_SELECTORS)
  } catch (error) {
    return {
      title: '',
      textLength: 0,
      rootChildren: 0,
      overlay: '',
      whiteScreen: false,
      inspectError: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Create the artifact directory for one tool call.
 * @param {string} baseDir the parent directory.
 * @param {string} [prefix] a run label.
 * @returns {Promise<string>} the created directory.
 */
export async function prepareArtifacts(baseDir, prefix = 'run') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dir = join(baseDir, `${prefix}-${stamp}`)
  await mkdir(dir, { recursive: true })
  return dir
}

/**
 * Capture a screenshot, tolerating a page that is mid-navigation.
 * @param {import('playwright-core').Page} page the page to capture.
 * @param {string} dir artifact directory.
 * @param {string} stem filename stem.
 * @returns {Promise<string>} absolute screenshot path, or '' when capture failed.
 */
export async function capture(page, dir, stem) {
  const path = join(dir, `${stem}.png`)
  try {
    await page.screenshot({ path, fullPage: true, timeout: 15000 })
    return path
  } catch {
    try {
      await page.screenshot({ path, timeout: 15000 })
      return path
    } catch {
      return ''
    }
  }
}

/**
 * Write a small JSON sidecar so a human can inspect the raw evidence later.
 * @param {string} dir artifact directory.
 * @param {string} name file stem.
 * @param {unknown} value JSON-serializable payload.
 * @returns {Promise<string>} the written path.
 */
export async function writeSidecar(dir, name, value) {
  const path = join(dir, `${name}.json`)
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  return path
}

/** Status text used when the main document status is unknown. */
export const UNKNOWN_STATUS = 0