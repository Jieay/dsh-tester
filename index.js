/**
 * The tester plugin: two model-facing tools that answer "can a user actually
 * use this page?" with evidence from a real browser.
 *
 * `web_audit` opens a set of URLs in Chromium and reports render, console,
 * and network failures — the direct check for "the API is fine but the page is
 * blank". `web_flow` drives one declared user journey (login, create, submit)
 * and reports which step broke.
 *
 * Both tools write screenshots and a JSON sidecar to an artifact directory, so
 * a human can look at the same evidence the model saw.
 *
 * This module deliberately imports nothing outside Node builtins and its own
 * `lib/`. A workspace bundle installed with `link:` is resolved by Node through
 * its real path, so `@deepseek-ai/*` specifiers do not resolve from here; the
 * tool schemas are precompiled into `lib/schemas.json` instead and the browser
 * dependency is declared in `package.json`.
 * @module @jieay/dsh-tester
 */

import { readFileSync } from 'node:fs'
import { artifactDir, auditPages, queryTarget, resolveUrl, runFlow } from './lib/run.js'
import { auditReportMarkdown, flowReportMarkdown, queryReportMarkdown } from './lib/report.js'

export const name = 'tester-tools'

// `workingDirectory` must be declared: Cordis only exposes injected services on
// the context, so reading it undeclared throws and artifacts silently fall back
// to the host process directory instead of the session working directory.
export const inject = ['tools', 'workingDirectory']

/** Compiled parameter and output schemas, generated from the tool definitions. */
const SCHEMAS = JSON.parse(readFileSync(new URL('./lib/schemas.json', import.meta.url), 'utf8'))

/**
 * Resolve the session working directory for one call.
 * @param {object} ctx the plugin context.
 * @param {object | undefined} agent the calling agent.
 * @returns {string} the absolute working directory.
 */
function workingDirectoryOf(ctx, agent) {
  try {
    if (agent) return ctx.workingDirectory.get(agent.session)
  } catch {
    // Fall through to the process directory when the service is unavailable.
  }
  return process.cwd()
}

/**
 * Render a report as compact markdown for the model and the UI.
 * @param {object} value the tool result.
 * @returns {Array<{type: string, text: string}>} one text block.
 */
function renderAudit(value) {
  return [{ type: 'text', text: auditReportMarkdown(value) }]
}

/**
 * Render a DOM query report as compact markdown.
 * @param {object} value the tool result.
 * @returns {Array<{type: string, text: string}>} one text block.
 */
function renderQuery(value) {
  return [{ type: 'text', text: queryReportMarkdown(value) }]
}

/**
 * Render a journey report as compact markdown.
 * @param {object} value the tool result.
 * @returns {Array<{type: string, text: string}>} one text block.
 */
function renderFlow(value) {
  return [{ type: 'text', text: flowReportMarkdown(value) }]
}

/**
 * Read the plugin configuration without a schema library, applying defaults.
 * @param {object | undefined} config the raw row configuration.
 * @returns {{artifactsDir?: string, channel?: string, headless?: boolean, settleMs?: number}} settings.
 */
function readSettings(config) {
  const source = config && typeof config === 'object' ? config : {}
  const settings = {}
  if (typeof source.artifactsDir === 'string' && source.artifactsDir.trim()) settings.artifactsDir = source.artifactsDir
  if (typeof source.channel === 'string' && source.channel.trim()) settings.channel = source.channel
  if (typeof source.headless === 'boolean') settings.headless = source.headless
  if (Number.isFinite(source.settleMs)) settings.settleMs = source.settleMs
  return settings
}

/**
 * Require a declared parameter that the tool cannot work without.
 * @param {unknown} value the declared value.
 * @param {string} label the parameter name, for the error message.
 * @returns {unknown} the value.
 */
function requireParam(value, label) {
  if (value === undefined || value === null) throw new Error(`${label} is required`)
  return value
}

/**
 * Register the tester tools.
 * @param {object} ctx the plugin context.
 * @param {object} config raw plugin configuration.
 */
export function apply(ctx, config) {
  const settings = readSettings(config)

  const auditSchema = SCHEMAS.web_audit
  ctx.effect(() => ctx.tools.register({
    name: 'web_audit',
    description: auditSchema.description,
    parameters: auditSchema.parameters,
    timeoutMs: auditSchema.timeoutMs,
    output: {
      schema: auditSchema.outputSchema,
      render: (_args, value) => renderAudit(value),
    },
    execute: async (args, exec) => {
      const urls = requireParam(args.urls, 'urls')
      if (!Array.isArray(urls) || urls.length === 0) throw new Error('web_audit needs at least one URL')
      const baseUrl = typeof args.baseUrl === 'string' ? args.baseUrl : undefined
      const absoluteUrls = urls.map((entry) => resolveUrl(entry, baseUrl))
      const setupSteps = Array.isArray(args.setupSteps)
        ? args.setupSteps.map((step) => (
          step?.action === 'goto' && step.url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(step.url) && baseUrl
            ? { ...step, url: resolveUrl(step.url, baseUrl) }
            : step
        ))
        : []
      return auditPages({
        urls: absoluteUrls,
        setupSteps,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        artifactsDir: artifactDir(settings.artifactsDir, workingDirectoryOf(ctx, exec.agent)),
        signal: exec.signal,
      })
    },
    isConcurrencySafe: () => true,
  }))

  const flowSchema = SCHEMAS.web_flow
  ctx.effect(() => ctx.tools.register({
    name: 'web_flow',
    description: flowSchema.description,
    parameters: flowSchema.parameters,
    timeoutMs: flowSchema.timeoutMs,
    output: {
      schema: flowSchema.outputSchema,
      render: (_args, value) => renderFlow(value),
    },
    execute: async (args, exec) => {
      const url = requireParam(args.url, 'url')
      if (!Array.isArray(args.steps)) throw new Error('steps must be an array')
      return runFlow({
        url: resolveUrl(url),
        steps: args.steps,
        setupSteps: args.setupSteps,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        stopOnFailure: args.stopOnFailure,
        artifactsDir: artifactDir(settings.artifactsDir, workingDirectoryOf(ctx, exec.agent)),
        signal: exec.signal,
      })
    },
    isConcurrencySafe: () => true,
  }))

  const querySchema = SCHEMAS.web_query
  ctx.effect(() => ctx.tools.register({
    name: 'web_query',
    description: querySchema.description,
    parameters: querySchema.parameters,
    timeoutMs: querySchema.timeoutMs,
    output: {
      schema: querySchema.outputSchema,
      render: (_args, value) => renderQuery(value),
    },
    execute: async (args, exec) => {
      const raw = requireParam(args.url, 'url')
      const resolved = args.baseUrl ? resolveUrl(raw, args.baseUrl) : resolveUrl(raw)
      return queryTarget({
        url: resolved,
        selector: args.selector,
        text: args.text,
        limit: args.limit,
        setupSteps: args.setupSteps,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        artifactsDir: artifactDir(settings.artifactsDir, workingDirectoryOf(ctx, exec.agent)),
        signal: exec.signal,
      })
    },
    isConcurrencySafe: () => true,
  }))
}
