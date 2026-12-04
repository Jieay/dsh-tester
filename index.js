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
import { artifactDir, auditPages, resolveUrl, runFlow } from './lib/run.js'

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
  const lines = [`# 页面审计：${value.ok ? '通过' : '发现问题'}`, '']
  lines.push(`浏览器 ${value.browser} · 页面 ${value.summary.pages} 个 · 失败 ${value.summary.failed} 个`)
  if (!value.setup.ok) lines.push(`\n前置步骤失败：${value.setup.detail}`)
  lines.push('', '| 页面 | 状态 | 结果 | 关键证据 |', '| --- | --- | --- | --- |')
  for (const page of value.pages) {
    const problems = []
    if (page.whiteScreen) problems.push('白屏')
    if (page.errorOverlay) problems.push(`错误覆盖层 ${page.errorOverlay}`)
    if (page.pageErrors.length) problems.push(`未捕获异常 ${page.pageErrors.length}`)
    if (page.httpErrors.length) problems.push(`HTTP 错误 ${page.httpErrors.length}`)
    if (page.navigationError) problems.push('导航失败')
    if (page.redirectedToLogin) problems.push('跳到登录页（会话未登录）')
    if (page.consoleErrors.length) problems.push(`console.error ${page.consoleErrors.length}`)
    lines.push(`| ${page.url} | ${page.status} | ${page.ok ? '通过' : '失败'} | ${problems.join('；') || '—'} |`)
  }
  const broken = value.pages.filter((page) => !page.ok)
  if (broken.length > 0) {
    lines.push('', '## 失败页面证据')
    for (const page of broken) {
      lines.push('', `### ${page.url}`, `- 标题：${page.title || '(空)'}；正文长度 ${page.textLength}`
        + (page.frameCount > 0 ? `（顶层 ${page.topTextLength} 字 + ${page.frameCount} 个 iframe 内 ${page.textLength - page.topTextLength} 字）` : ''))
      if (page.whiteScreen) lines.push('- 判定白屏：页面没有可见内容，通常是脚本报错或根组件未挂载')
      if (page.errorOverlay) lines.push(`- 框架错误覆盖层：${page.errorOverlay}`)
      if (page.navigationError) lines.push(`- 导航失败：${page.navigationError}`)
      if (page.redirectedToLogin) {
        lines.push(`- **落在登录页**：实际 URL 是 ${page.finalUrl}`)
        lines.push('  → 这页的检查结果不可信：审计会话没有登录态，测到的是登录页而不是业务页。请检查 setupSteps 是否真的等到了登录完成。')
      }
      for (const error of page.pageErrors) lines.push(`- 未捕获异常：${error}`)
      for (const error of page.httpErrors) lines.push(`- HTTP：${error}`)
      for (const error of page.failedRequests) lines.push(`- 请求失败：${error}`)
      for (const error of page.consoleErrors) lines.push(`- console.error：${error}`)
      if (page.screenshot) lines.push(`- 截图：${page.screenshot}`)
    }
  }
  const dropped = value.pages.reduce((total, page) => total + page.omitted, 0)
  if (dropped) lines.push('', `（另有 ${dropped} 条证据因长度上限未展示）`)
  lines.push('', `证据目录：${value.artifactsDir}`)
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * Render a journey report as compact markdown.
 * @param {object} value the tool result.
 * @returns {Array<{type: string, text: string}>} one text block.
 */
function renderFlow(value) {
  const lines = [`# 流程测试：${value.ok ? '通过' : '失败'}`, '']
  lines.push(`起点 ${value.url} · 浏览器 ${value.browser} · 通过 ${value.passed} 步 / 失败 ${value.failed} 步`)
  lines.push('', '| # | 动作 | 结果 | 说明 |', '| --- | --- | --- | --- |')
  for (const step of value.steps) {
    lines.push(`| ${step.index} | ${step.action} | ${step.ok ? '通过' : '失败'} | ${step.detail.replace(/\|/g, '\\|')} |`)
  }
  if (value.whiteScreen) lines.push('', '页面当前处于白屏状态。')
  const problems = [
    ...value.pageErrors.map((error) => `未捕获异常：${error}`),
    ...value.httpErrors.map((error) => `HTTP：${error}`),
    ...value.failedRequests.map((error) => `请求失败：${error}`),
    ...value.consoleErrors.map((error) => `console.error：${error}`),
  ]
  if (problems.length > 0) {
    lines.push('', '## 页面证据')
    for (const problem of problems) lines.push(`- ${problem}`)
  }
  if (value.screenshot) lines.push('', `截图：${value.screenshot}`)
  if (value.omitted) lines.push(`（另有 ${value.omitted} 条证据因长度上限未展示）`)
  lines.push('', `证据目录：${value.artifactsDir}`)
  return [{ type: 'text', text: lines.join('\n') }]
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
}