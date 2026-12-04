/**
 * The two operations behind the tester tools: audit a set of pages, or drive
 * one declared user journey.
 *
 * Both operations own their browser lifecycle and always close it, so a failing
 * page cannot leak a Chromium process into the next call.
 * @module @jieay/dsh-tester/run
 */

import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  PAGE_CAP,
  UNKNOWN_STATUS,
  artifactStem,
  attachCollectors,
  capture,
  clip,
  inspectRender,
  looksLikeLoginUrl,
  line,
  prepareArtifacts,
  writeSidecar,
} from './audit.js'
import { launchBrowser } from './browser.js'
import { auditReportMarkdown, flowReportMarkdown } from './report.js'
import { runSteps } from './flow.js'

/** Default evidence root, relative to the session working directory. */
export const DEFAULT_ARTIFACTS_DIR = '.dsh-tester/test-reports'

/** Default settle delay after a navigation, for client-rendered apps. */
export const SETTLE_MS = 1200

/** Default per-navigation timeout. */
export const NAV_TIMEOUT_MS = 30000

/**
 * Resolve one declared URL against an optional base URL.
 * @param {string} value the declared url or path.
 * @param {string} [baseUrl] the base URL.
 * @returns {string} an absolute URL.
 */
export function resolveUrl(value, baseUrl) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error('empty URL')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
  if (!baseUrl) throw new Error(`relative URL ${JSON.stringify(text)} needs baseUrl`)
  return new URL(text, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString()
}

/**
 * Coerce a declared step list into an array.
 * @param {unknown} value the declared value.
 * @returns {object[]} declared steps.
 */
export function asSteps(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('steps must be an array')
  return value.map((step) => (step && typeof step === 'object' ? step : {}))
}

/**
 * Wait for a page to settle after navigation without hanging on a live socket.
 * @param {import('playwright-core').Page} page the page to settle.
 * @param {number} settleMs extra quiet period.
 * @returns {Promise<void>} resolves when settled or when the budget expires.
 */
async function settle(page, settleMs) {
  try {
    await page.waitForLoadState('load', { timeout: 10000 })
  } catch {
    // A page that never fires `load` is still audited below.
  }
  if (settleMs > 0) await page.waitForTimeout(settleMs)
}

/**
 * Close a browser context and browser, ignoring teardown races.
 * @param {import('playwright-core').BrowserContext | undefined} context the context.
 * @param {import('playwright-core').Browser | undefined} browser the browser.
 * @returns {Promise<void>} resolves once both are closed.
 */
async function shutdown(context, browser) {
  await context?.close().catch(() => {})
  await browser?.close().catch(() => {})
}

/**
 * Audit one or more pages for render, console, and network failures.
 * @param {object} request declared request.
 * @param {string[]} request.urls absolute URLs to audit.
 * @param {object[]} [request.setupSteps] steps run once, before auditing (for example a login).
 * @param {string} [request.channel] browser channel to try first.
 * @param {boolean} [request.headless] run headless.
 * @param {string} request.artifactsDir parent directory for screenshots.
 * @param {number} [request.settleMs] navigation settle delay.
 * @param {number} [request.timeoutMs] per-navigation timeout.
 * @param {AbortSignal} [request.signal] caller cancellation.
 * @returns {Promise<object>} the audit report.
 */
export async function auditPages(request) {
  const urls = request.urls.slice(0, PAGE_CAP)
  const settleMs = Number.isFinite(request.settleMs) ? request.settleMs : SETTLE_MS
  const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : NAV_TIMEOUT_MS
  // 调用方可以省略 artifactsDir；缺省时用插件默认根目录，避免直接崩在 path.join
  const dir = await prepareArtifacts(request.artifactsDir ?? artifactDir(undefined, process.cwd()), 'audit')
  const setupSteps = asSteps(request.setupSteps)

  const { browser, channel } = await launchBrowser({ channel: request.channel, headless: request.headless })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
  const onAbort = () => { shutdown(context, browser).catch(() => {}) }
  request.signal?.addEventListener('abort', onAbort, { once: true })
  const page = await context.newPage()
  const collector = attachCollectors(page)

  /** @type {{ok: boolean, detail: string}} */
  const setup = { ok: true, detail: setupSteps.length === 0 ? 'no setup steps' : '' }
  try {
    if (setupSteps.length > 0) {
      const outcome = await runSteps(page, setupSteps, {
        timeoutMs: 20000,
        artifactsDir: dir,
        consoleErrors: () => collector.collect().consoleErrors,
        screenshot: capture,
      }, true)
      setup.ok = outcome.failed === 0
      setup.detail = outcome.steps.map((s) => `#${s.index} ${s.action}: ${s.ok ? 'ok' : s.detail}`).join('; ')
      if (!setup.ok) {
        const failure = outcome.steps.find((s) => !s.ok)
        const shot = await capture(page, dir, 'setup-failed')
        setup.detail += shot ? ` (screenshot ${shot})` : ''
        if (failure) setup.detail = `${setup.detail} | ${failure.detail}`
      }
    }

    const pages = []
    for (const url of urls) {
      collector.reset()
      const stem = artifactStem(url)
      let status = UNKNOWN_STATUS
      let navigationError = ''
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs })
        status = response ? response.status() : UNKNOWN_STATUS
        await settle(page, settleMs)
      } catch (error) {
        navigationError = line(error instanceof Error ? error.message : String(error))
      }
      const finalUrl = page.url()
      const redirectedToLogin = looksLikeLoginUrl(finalUrl)
      const render = await inspectRender(page)
      const evidence = collector.collect()
      const consoleErrors = clip(evidence.consoleErrors)
      const pageErrors = clip(evidence.pageErrors)
      const failedRequests = clip(evidence.failedRequests)
      const httpErrors = clip(evidence.httpErrors)
      const screenshot = await capture(page, dir, stem)
      const has5xx = evidence.httpErrors.some((entry) => /^5\d\d /.test(entry))
      const badStatus = status >= 400
      const ok = !navigationError && !render.whiteScreen && !render.overlay
        && pageErrors.items.length === 0 && !has5xx && !badStatus && !redirectedToLogin
      pages.push({
        url,
        status,
        title: line(render.title),
        ok,
        whiteScreen: Boolean(render.whiteScreen),
        errorOverlay: line(render.overlay ?? ''),
        textLength: Number.isFinite(render.textLength) ? render.textLength : 0,
        topTextLength: Number.isFinite(render.topTextLength) ? render.topTextLength : 0,
        frameCount: Number.isFinite(render.frameCount) ? render.frameCount : 0,
        consoleErrors: consoleErrors.items,
        pageErrors: pageErrors.items,
        failedRequests: failedRequests.items,
        httpErrors: httpErrors.items,
        omitted: consoleErrors.omitted + pageErrors.omitted + failedRequests.omitted + httpErrors.omitted,
        screenshot,
        navigationError,
        finalUrl,
        redirectedToLogin,
      })
    }

    const report = {
      ok: setup.ok && pages.every((entry) => entry.ok),
      browser: channel,
      artifactsDir: dir,
      setup,
      pages,
      summary: { pages: pages.length, failed: pages.filter((entry) => !entry.ok).length },
    }
    await writeSidecar(dir, 'audit', report)
    await writeFile(join(dir, 'report.md'),
      `${auditReportMarkdown(report, { inFolder: true })}\n`, 'utf8')
    return report
  } finally {
    request.signal?.removeEventListener('abort', onAbort)
    await shutdown(context, browser)
  }
}

/**
 * Drive one declared user journey and report per-step outcomes.
 * @param {object} request declared request.
 * @param {string} request.url the starting URL.
 * @param {object[]} request.steps the journey.
 * @param {string} [request.channel] browser channel to try first.
 * @param {boolean} [request.headless] run headless.
 * @param {string} request.artifactsDir parent directory for screenshots.
 * @param {number} [request.settleMs] settle delay after the journey ends.
 * @param {number} [request.timeoutMs] per-step timeout.
 * @param {boolean} [request.stopOnFailure] stop at the first failed step.
 * @param {AbortSignal} [request.signal] caller cancellation.
 * @returns {Promise<object>} the journey report.
 */
export async function runFlow(request) {
  const steps = asSteps(request.steps)
  const settleMs = Number.isFinite(request.settleMs) ? request.settleMs : SETTLE_MS
  const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : 15000
  const dir = await prepareArtifacts(request.artifactsDir ?? artifactDir(undefined, process.cwd()), 'flow')

  const { browser, channel } = await launchBrowser({ channel: request.channel, headless: request.headless })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
  const onAbort = () => { shutdown(context, browser).catch(() => {}) }
  request.signal?.addEventListener('abort', onAbort, { once: true })
  const page = await context.newPage()
  const collector = attachCollectors(page)
  try {
    // Load the declared start URL first so a flow can begin with an interaction
    // instead of an explicit `goto` step. A failed initial load is left to the
    // first step or the final page evidence to report, so it is not fatal here.
    if (request.url) {
      try {
        await page.goto(request.url, { waitUntil: 'load', timeout: timeoutMs })
      } catch {
        // The declared steps and the final report carry the outcome.
      }
    }
    const outcome = await runSteps(page, steps, {
      timeoutMs,
      artifactsDir: dir,
      consoleErrors: () => collector.collect().consoleErrors,
      screenshot: capture,
    }, request.stopOnFailure !== false)
    await settle(page, settleMs)
    const render = await inspectRender(page)
    const evidence = collector.collect()
    const consoleErrors = clip(evidence.consoleErrors)
    const pageErrors = clip(evidence.pageErrors)
    const failedRequests = clip(evidence.failedRequests)
    const httpErrors = clip(evidence.httpErrors)
    const firstFailure = outcome.steps.find((step) => !step.ok)
    const finalShot = await capture(page, dir, firstFailure ? `failed-step-${firstFailure.index}` : 'final')
    const report = {
      ok: outcome.failed === 0 && !render.whiteScreen,
      browser: channel,
      url: page.url(),
      artifactsDir: dir,
      passed: outcome.passed,
      failed: outcome.failed,
      steps: outcome.steps,
      consoleErrors: consoleErrors.items,
      pageErrors: pageErrors.items,
      failedRequests: failedRequests.items,
      httpErrors: httpErrors.items,
      omitted: consoleErrors.omitted + pageErrors.omitted + failedRequests.omitted + httpErrors.omitted,
      whiteScreen: Boolean(render.whiteScreen),
      screenshot: finalShot,
    }
    await writeSidecar(dir, 'flow', report)
    await writeFile(join(dir, 'report.md'),
      `${flowReportMarkdown(report, { inFolder: true })}\n`, 'utf8')
    return report
  } finally {
    request.signal?.removeEventListener('abort', onAbort)
    await shutdown(context, browser)
  }
}

/**
 * Resolve the artifact parent directory for a tool call.
 * @param {string | undefined} configured plugin-configured directory.
 * @param {string} workingDirectory the session working directory.
 * @returns {string} an absolute artifact parent directory.
 */
export function artifactDir(configured, workingDirectory) {
  const base = configured && configured.trim() ? configured.trim() : DEFAULT_ARTIFACTS_DIR
  return resolve(workingDirectory, base)
}