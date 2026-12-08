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
import { artifactDir, auditPages, knowledgeTarget, losslessJson, queryTarget, resolveUrl, runFlow } from './lib/run.js'
import { listSessions } from './lib/session.js'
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
 * 连续失败计数：按会话记录 `web_flow` 的连续失败次数。
 *
 * 为什么要有这个：模型在「再试一次」的循环里很容易忘记规则——实测真实任务里
 * 同一个页面验了 6 轮、33 次调用，每轮都是「换个参数再试」，没有人停下来分析原因。
 * 靠人设写规则不够，这里做硬保障：连续失败 2 次后，第 3 次调用直接拒绝。
 *
 * 成功一次就清零；会话闲置超过 STALE_MS 也清零，避免一次失败的会话永远被卡住。
 */
const FAILURE_STREAK_LIMIT = 2
const STALE_MS = 30 * 60 * 1000
/**
 * 一批并行调用视为「一次尝试」的时间窗。
 *
 * 模型经常一次并行发 3 个 web_flow（R01/R02/R03）。三个同时失败不代表「连续失败 3 次」，
 * 而是「一批失败」——实测就是这样被一下封死，模型之后做对了所有事也放不出来。
 * 落在 BATCH_WINDOW_MS 内的失败合并成一次。
 *
 * 窗口必须窄：同一轮并行调用在 1–2 秒内全部返回，而模型「想了想再重试」通常间隔
 * 30 秒以上。窗口太宽会把真正的连续重试也合并掉，熔断就永远触发不了（实测 20 秒就出过这事）。
 */
const BATCH_WINDOW_MS = 5 * 1000
/** @type {Map<string, {count: number, lastAt: number, lastError: string, blockedAt: number}>} */
const failureStreaks = new Map()

/**
 * 按「会话 + 失败目标」记录连续失败。
 *
 * 不能只按 flow 计数：同一个选择器连续失败两次，中间即使测通了别的页面，
 * 也不应把这条失败记录冲掉。成功发生在**同一个目标**上时才清零。
 * @type {Map<string, Map<string, {count: number, lastAt: number, lastError: string}>>}
 */
const targetFailures = new Map()

/**
 * 用目标而不是错误文案识别失败。script 用经验名，其他动作用选择器。
 * @param {object} step 失败或成功的步骤。
 * @returns {string} 去重键。
 */
function targetIdentity(step) {
  if (step.action === 'script') return `script:${step.script?.saveAs ?? step.selector ?? ''}`
  return `${step.action}:${step.selector ?? ''}`
}

/**
 * 记录一次目标失败，同一批次内重复失败只算一次。
 * @param {string} key 会话键。
 * @param {object} step 失败步骤。
 * @param {number} at 时间戳。
 */
function recordTargetFailure(key, step, at) {
  const identity = targetIdentity(step)
  let targets = targetFailures.get(key)
  if (!targets) {
    targets = new Map()
    targetFailures.set(key, targets)
  }
  const previous = targets.get(identity)
  const lastError = `${step.action}: ${step.detail}`
  // 同一 saveAs 的脚本重试永远不累计：脚本调试是正常活动，不是连续换思路失败。
  if (step.action === 'script' && previous) {
    targets.set(identity, { ...previous, lastAt: at, lastError })
    return
  }
  if (previous && at - previous.lastAt < BATCH_WINDOW_MS) {
    targets.set(identity, { ...previous, lastAt: at, lastError })
    return
  }
  targets.set(identity, { count: (previous?.count ?? 0) + 1, lastAt: at, lastError })
}

/**
 * 只有同一目标成功才清掉对应失败记录；空 steps 代表一次完整成功，全部清零。
 * @param {string} key 会话键。
 * @param {object} report 流程报告。
 */
function clearSucceededTargets(key, report) {
  const targets = targetFailures.get(key)
  if (!targets) return
  if (report.steps.length === 0) {
    targetFailures.delete(key)
    return
  }
  for (const step of report.steps) {
    if (step.ok) targets.delete(targetIdentity(step))
  }
  if (targets.size === 0) targetFailures.delete(key)
}

/**
 * 合并按 flow 和按目标的失败信息，取计数较高者；同计数取最近发生者。
 * @param {string} key 会话键。
 * @returns {{count: number, lastAt: number, lastError: string}} 失败摘要。
 */
function failureSummary(key) {
  const entry = failureStreaks.get(key)
  const summary = {
    count: entry?.count ?? 0,
    lastAt: entry?.lastAt ?? 0,
    lastError: entry?.lastError ?? '',
  }
  for (const target of targetFailures.get(key)?.values() ?? []) {
    if (target.count > summary.count || (target.count === summary.count && target.lastAt > summary.lastAt)) {
      Object.assign(summary, target)
    }
  }
  return summary
}

/**
 * 取会话的失败计数键。
 * @param {object} agent 执行工具的 agent。
 * @returns {string} 计数键。
 */
function streakKeyOf(agent) {
  const session = agent?.session
  return typeof session === 'string' ? session : String(session?.id ?? 'unknown')
}

/**
 * 记录一次 web_flow 结果。
 * @param {object} agent 执行工具的 agent。
 * @param {{ok: boolean, steps: Array<{ok: boolean, action: string, detail: string}>}} report 流程报告。
 */
function recordFlowOutcome(agent, report, at = Date.now()) {
  const key = streakKeyOf(agent)
  // 「script 被拒（原语没失败过）」不算失败——那是规则在起作用，不是测试失败。
  // 否则原语全通过时 script 永远不可用，还会因被拒累积触发熔断（实测死锁）。
  const failed = report.steps.find((step) => !step.ok && !(step.action === 'script' && /只能在原语/.test(step.detail)))
  if (report.ok) {
    // 全通过：只清掉真正成功的目标；没有步骤时视为完整成功，全部清零。
    clearSucceededTargets(key, report)
    failureStreaks.delete(key)
    return
  }
  if (!failed) return // 唯一失败是「script 被拒」，不是测试失败
  const now = at
  const previous = failureStreaks.get(key)
  const lastError = `${failed.action}: ${failed.detail}`
  // 无论是否命中后面的批次/script 去重，都先记录这个目标的失败。
  recordTargetFailure(key, failed, now)
  // 同一批次内的失败不累加，只更新错误信息
  if (previous && now - previous.lastAt < BATCH_WINDOW_MS) {
    failureStreaks.set(key, { ...previous, lastAt: now, lastError })
    return
  }
  // script 调试是正常的：同一个 saveAs 的重试不计入熔断（换脚本、改断言才算）。
  // 存上一次失败的 saveAs，下次同一个名字就不累加。
  const failedScript = failed.action === 'script' ? failed.script?.saveAs : null
  if (failedScript && previous?.lastScript === failedScript) {
    failureStreaks.set(key, { ...previous, lastAt: now, lastError, lastScript: failedScript })
    return
  }
  failureStreaks.set(key, { count: (previous?.count ?? 0) + 1, lastAt: now, lastError, blockedAt: 0, lastScript: failedScript })
}

/**
 * 连续失败达到上限时，返回拒绝理由；否则返回空串。
 *
 * 拒绝不是死路：模型按指引做了恢复动作（重新查 DOM），就应当放行。
 * 靠 recoveryCount 记录「查过 DOM」这件事，下一次调用允许通过并清零计数。
 * @param {object} agent 执行工具的 agent。
 * @returns {string} 拒绝理由，空串表示可以继续。
 */
function refusalFor(agent) {
  const key = streakKeyOf(agent)
  const now = Date.now()
  const entry = failureStreaks.get(key)
  if (entry && now - entry.lastAt > STALE_MS) failureStreaks.delete(key)
  const targets = targetFailures.get(key)
  if (targets) {
    for (const [identity, target] of targets) {
      if (now - target.lastAt > STALE_MS) targets.delete(identity)
    }
    if (targets.size === 0) targetFailures.delete(key)
  }
  const summary = failureSummary(key)
  if (summary.count < FAILURE_STREAK_LIMIT) return ''
  if (entry?.recovered) {
    // 模型已经按指引查过 DOM，放行这一次；成功会清零，再失败重新计数
    failureStreaks.set(key, { ...entry, count: 0, recovered: false })
    targetFailures.delete(key)
    return ''
  }
  return [
    `已连续失败 ${summary.count} 次，本次调用被拒绝。`,
    `上一次失败：${summary.lastError}`,
    '',
    '连续失败说明对页面的理解有误，换参数再试只是再猜一次。先做这件事再继续：',
    '调用 web_query 重新查 DOM（确认选择器真实存在、是否唯一、在哪个 frame）。查完之后本次调用会被放行。',
    '同时对照测试计划里的「预期」，判断是选择器写错（测试代码问题），还是页面行为确实与预期不符（后者是 bug，记下来）。',
    '',
    '如果是你自己传的参数有误（例如字符串里混进了多余字符），修正后重跑即可。',
  ].join('\n')
}

/**
 * 模型调用过 web_query 视为执行了恢复动作，解除当前的拒绝状态。
 * @param {object} agent 执行工具的 agent。
 */
function markRecovered(agent) {
  const key = streakKeyOf(agent)
  const entry = failureStreaks.get(key)
  const summary = failureSummary(key)
  if (summary.count >= FAILURE_STREAK_LIMIT) {
    failureStreaks.set(key, {
      ...(entry ?? { count: summary.count, lastAt: summary.lastAt, lastError: summary.lastError, blockedAt: 0 }),
      recovered: true,
    })
  }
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
        projectDir: args.projectDir,
        name: args.name,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        artifactsDir: args.artifactsDir ?? artifactDir(settings.artifactsDir, args.projectDir ?? workingDirectoryOf(ctx, exec.agent)),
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
      const refusal = refusalFor(exec.agent)
      if (refusal) throw new Error(refusal)
      const url = requireParam(args.url, 'url')
      if (!Array.isArray(args.steps)) throw new Error('steps must be an array')
      const report = await runFlow({
        url: resolveUrl(url),
        steps: args.steps,
        setupSteps: args.setupSteps,
        projectDir: args.projectDir,
        name: args.name,
        keepSession: args.keepSession,
        closeSession: args.closeSession,
        agent: exec.agent,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        stopOnFailure: args.stopOnFailure,
        artifactsDir: args.artifactsDir ?? artifactDir(settings.artifactsDir, args.projectDir ?? workingDirectoryOf(ctx, exec.agent)),
        signal: exec.signal,
      })
      // 失败计数在返回前记录：无论 runFlow 正常返回还是抛错，都算一次结果。
      const final = losslessJson(report)
      recordFlowOutcome(exec.agent, final)
      return final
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
      // 查 DOM 是失败熔断的恢复动作：查过就放行下一次 web_flow。
      markRecovered(exec.agent)
      const raw = requireParam(args.url, 'url')
      const resolved = args.baseUrl ? resolveUrl(raw, args.baseUrl) : resolveUrl(raw)
      return queryTarget({
        url: resolved,
        projectDir: args.projectDir,
        name: args.name,
        selector: args.selector,
        text: args.text,
        limit: args.limit,
        setupSteps: args.setupSteps,
        afterSteps: args.afterSteps,
        channel: args.channel ?? settings.channel,
        headless: args.headless ?? settings.headless,
        settleMs: args.settleMs ?? settings.settleMs,
        timeoutMs: args.timeoutMs,
        artifactsDir: args.artifactsDir ?? artifactDir(settings.artifactsDir, args.projectDir ?? workingDirectoryOf(ctx, exec.agent)),
        signal: exec.signal,
      })
    },
    isConcurrencySafe: () => true,
  }))

  const kSchema = SCHEMAS.web_knowledge
  ctx.effect(() => ctx.tools.register({
    name: 'web_knowledge',
    description: kSchema.description,
    parameters: kSchema.parameters,
    timeoutMs: kSchema.timeoutMs,
    output: { schema: kSchema.outputSchema, render: (_a, v) => [{ type: 'text', text: v.mode === 'write' ? v.message : renderKnowledge(v) }] },
    execute: async (args, exec) => {
      const wd = workingDirectoryOf(ctx, exec.agent)
      // 被测项目在子目录时，会话 cwd 下没有 knowledge/——必须让调用方能指定项目根
      const out = await knowledgeTarget({ ...args, workingDirectory: args.projectDir ?? wd })
      return losslessJson(out)
    },
    isConcurrencySafe: () => true,
  }))

  const sSchema = SCHEMAS.web_status
  ctx.effect(() => ctx.tools.register({
    name: 'web_status',
    description: sSchema.description,
    parameters: sSchema.parameters,
    timeoutMs: sSchema.timeoutMs,
    output: { schema: sSchema.outputSchema, render: (_a, v) => [{ type: 'text', text: renderStatus(v) }] },
    execute: async () => losslessJson({ ok: true, count: listSessions().length, sessions: listSessions() }),
    isConcurrencySafe: () => true,
  }))
}

/**
 * 把会话列表渲染成人能一眼看懂的文本。
 * @param {object} v web_status 的结果。
 * @returns {string} markdown。
 */
function renderStatus(v) {
  if (v.count === 0) return '浏览器会话：无缓存。所有 flow 都是用完即关，或已 closeSession。'
  const lines = [`浏览器会话：${v.count} 个`, '']
  for (const it of v.sessions) {
    const busy = it.busy ? `**正在跑 flow，已 ${Math.round(it.busyMs / 1000)}s**${it.busyMs > 5 * 60 * 1000 ? ' ⚠️ 超过 5 分钟，可能卡住' : ''}` : `闲置 ${Math.round(it.idleMs / 1000)}s`
    lines.push(`- \`${it.key}\` (${it.channel ?? '?'}) — ${busy}`)
  }
  return lines.join('\n')
}

/**
 * 把经验列表渲染成模型能快速扫的文本。
 * @param {object} v web_knowledge 的 read 结果。
 * @returns {string} markdown。
 */
function renderKnowledge(v) {
  if (v.count === 0) return `# 测试经验：无\n\n目录 ${v.dir} 里还没有和本次相关的经验。\n这是第一次测这个对象，或者之前的经验没写进来。`
  const lines = [`# 测试经验：${v.count} 条相关`, '']
  for (const it of v.items) {
    lines.push(`## ${it.slug}（${it.entries} 条）`, '', it.content.trim(), '', `文件：${it.path}`, '')
  }
  return lines.join('\n')
}
