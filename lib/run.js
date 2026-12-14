/**
 * The two operations behind the tester tools: audit a set of pages, or drive
 * one declared user journey.
 *
 * Both operations own their browser lifecycle and always close it, so a failing
 * page cannot leak a Chromium process into the next call.
 * @module @jieay/dsh-tester/run
 */

import { realpath, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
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
import { acquireContext, releaseSession, sessionAccount } from './session.js'
import { launchBrowser } from './browser.js'
import { auditReportMarkdown, flowReportMarkdown, queryReportMarkdown } from './report.js'
import { runSteps } from './flow.js'
import { queryPage } from './query.js'
import { appendKnowledge, ensureKnowledge, prioritizeKnowledge, proposeKnowledge, readInbox, relevantKnowledge, resolveInbox, searchKnowledge } from './knowledge.js'
import { hintKnowledgeUpdate } from './shared.js'
import { inspectProjectSetup } from './setup.js'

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
  // 工具层（index.js）已经解析过一次；这里再兜一次，避免直接把库当入口调用时
  // 收到相对地址、最后以 "Cannot navigate to invalid URL" 这种难懂的错失败。
  const urls = request.urls.slice(0, PAGE_CAP)
    .map((entry) => (request.baseUrl ? resolveUrl(entry, request.baseUrl) : entry))
  const settleMs = Number.isFinite(request.settleMs) ? request.settleMs : SETTLE_MS
  const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : NAV_TIMEOUT_MS
  // 调用方可以省略 artifactsDir；缺省时用插件默认根目录，避免直接崩在 path.join
  const artifactsParent = request.artifactsDir ?? artifactDir(undefined, process.cwd())
  await assertArtifactsInsideProject(request.projectDir, artifactsParent)
  const dir = await prepareArtifacts(artifactsParent, 'audit', request.name)
  const setupSteps = asSteps(request.setupSteps)

  const { browser, channel } = await launchBrowser({ channel: request.channel, headless: request.headless })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
  // 超时 abort：只设置中止标记；浏览器关闭统一在 finally 中执行。
  const aborted = { value: false }
  // 只标记，不在这里关浏览器：关闭动作会和进行中的导航/截图/断言互相等待。
  // runSteps 看到标记后按各自超时退出，finally 里再统一 teardown。
  const onAbort = () => { aborted.value = true }
  request.signal?.addEventListener('abort', onAbort, { once: true })
  // 中止可能在浏览器启动完成前就已发生：那时监听器还没挂上，必须补读一次状态。
  if (request.signal?.aborted) onAbort()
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
        isAborted: () => aborted.value,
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
      let docBytes
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs })
        status = response ? response.status() : UNKNOWN_STATUS
        // 记录响应体大小：服务端渲染的框架对「路由猜错 / 缺上下文参数」的常见回应
        // 就是一个 200 的极小空文档（实测禅道 BI 模块只有 39 字节）。
        // 不区分这个，就会把「服务端没给内容」误报成「前端脚本报错」。
        // 用序列化后的 DOM 长度而不是 response.body()：对「39 字节空文档」这种响应，
        // Playwright 的 body() 会给出 0 字节，而 DOM 长度才是能区分空壳与正常页的依据。
        if (response) {
          try {
            docBytes = (await page.content()).length
          } catch {
            docBytes = undefined
          }
        }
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
      // 「空文档」与「白屏」是两回事：前者服务端返回的 HTML 本身几乎为空，
      // 说明 URL 或上下文参数不对；后者 HTML 正常但前端渲染失败。
      // 两个条件同时成立才算空文档：响应体极小 **且** 确实没渲染出任何内容。
      // 只看字节数会把「很小但正常的页面」误判（夹具页就踩过）。
      const emptyDocument = typeof docBytes === 'number' && docBytes > 0 && docBytes < 512
        && !badStatus && render.whiteScreen
      const ok = !navigationError && !render.whiteScreen && !render.overlay && !emptyDocument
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
        docBytes,
        emptyDocument,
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
    // 带上项目里已有的测试经验：模型看到「有一条 picker 的经验」，就知道先读再动手。
    report.knowledge = await relevantKnowledge(request.projectDir ?? knowledgeRoot(dir), urls).catch(() => [])
    hintKnowledgeUpdate(report, report.knowledge)
    await writeSidecar(dir, 'audit', report)
    await writeFile(join(dir, 'report.md'),
      `${auditReportMarkdown(report, { inFolder: true })}\n`, 'utf8')
    return losslessJson(report)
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
/**
 * 把结果里的 `undefined` 与非有限数清掉。
 *
 * DSH 校验工具输出要求「无损 JSON」：`JSON.parse(JSON.stringify(v))` 必须与 v 结构一致。
 * 而 `{ id: undefined }` 往返后键就没了，结构不一致 → 报
 * `tool "web_query" returned invalid output: value is not lossless JSON`。
 * 实测踩过：模型侧完全拿不到结果，只看到一句英文报错。
 * @param {unknown} value 任意结果。
 * @returns {unknown} 可安全序列化的等价结构。
 */
export function losslessJson(value) {
  if (Array.isArray(value)) return value.map((entry) => (losslessJson(entry) ?? null))
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') {
      // DSH 的 isJsonValue 拒绝三类数字：NaN/Infinity、**-0**、以及 bigint。
      // -0 来自 getBoundingClientRect()：贴着视口顶部的元素 y 会返回 -0
      // （禅道「全部事项」标签就这样），只在特定页面触发，很难在夹具里复现。
      if (!Number.isFinite(value) || Object.is(value, -0)) return null
    }
    return value === undefined ? null : value
  }
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue
    out[key] = losslessJson(entry)
  }
  return out
}

/**
 * 等页面正文稳定下来，再截图。
 *
 * 固定延时在真实项目里不可靠：禅道点完导航后，主文档立刻是 load 状态，
 * 但正文在 iframe 里还要再加载一会儿。固定等 350ms 截到的仍是空白转场图
 * （实测就是这个问题：点 BI 后主区域空白、图只有 27KB）。
 *
 * 这里改成轮询「所有 frame 的正文总长度」：连续两次不再变化就认为稳定，
 * 最长等到 maxMs。对 SPA、iframe 外壳、服务端渲染都适用。
 * @param {import('playwright-core').Page} page the page to watch.
 * @param {number} [intervalMs] polling interval.
 * @param {number} [maxMs] upper bound.
 */
async function waitForStableText(page, intervalMs = 250, maxMs = 2500) {
  const measure = async () => {
    let total = 0
    for (const frame of page.frames()) {
      try {
        total += await frame.evaluate(() => (document.body ? document.body.innerText.length : 0))
      } catch {
        // 跨域或已分离的 frame 跳过。
      }
    }
    return total
  }
  const deadline = Date.now() + maxMs
  let previous = -1
  while (Date.now() < deadline) {
    const current = await measure().catch(() => -1)
    if (current === previous && current > 0) return
    previous = current
    await page.waitForTimeout(intervalMs).catch(() => {})
  }
}

export async function runFlow(request) {
  const steps = asSteps(request.steps)
  const setupSteps = asSteps(request.setupSteps)
  const settleMs = Number.isFinite(request.settleMs) ? request.settleMs : SETTLE_MS
  // 默认 8 秒而不是 15 秒：真实页面 8 秒内要么出现要么不会出现。
  // 实测一个任务里连续 7 次选择器超时，每次白等 15 秒；减半后同样的摸索时间少一半。
  // 单步可用 timeoutMs 覆盖，长加载页面不受影响。
  const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : 8000
  const artifactsParent = request.artifactsDir ?? artifactDir(undefined, process.cwd())
  await assertArtifactsInsideProject(request.projectDir, artifactsParent)
  const dir = await prepareArtifacts(artifactsParent, 'flow', request.name)

  const startedAt = Date.now()
  // keepSession：同一会话复用浏览器 context，登录态自然保留，后续 flow 跳过登录。
  // 不传时行为与以前完全一致（每次新建、用完关闭）。
  const acquired = await acquireContext({
    channel: request.channel, headless: request.headless,
    keepSession: request.keepSession === true, agent: request.agent, sessionKey: request.sessionKey,
  })
  const { browser, context, channel } = acquired
  // 超时 abort：只设置中止标记；浏览器关闭统一在 finally 中执行。
  const aborted = { value: false }
  // 只标记，不在这里关浏览器：关闭动作会和进行中的导航/截图/断言互相等待。
  // runSteps 看到标记后按各自超时退出，finally 里再统一 teardown。
  const onAbort = () => { aborted.value = true }
  request.signal?.addEventListener('abort', onAbort, { once: true })
  // 中止可能在浏览器启动完成前就已发生：那时监听器还没挂上，必须补读一次状态。
  if (request.signal?.aborted) onAbort()
  const page = await context.newPage()
  const collector = attachCollectors(page)
  try {
    // Load the declared start URL first so a flow can begin with an interaction
    // instead of an explicit `goto` step. A failed initial load is left to the
    // first step or the final page evidence to report, so it is not fatal here.
    // 前置步骤先跑（例如登录），**再**导航到流程的起始地址。
    // 顺序不能反：先 goto 起始地址会拿到「未登录」的页面（服务端可能只回一个空壳），
    // 登录之后页面停在登录后的落点，流程就在错误的页面上开始——实测踩过。
    // script 动作的前置条件：原语至少失败过一次（本次流程内）。
    // 用一个共享标记，runSteps 每跑完一步就更新；runStep 通过 context.scriptAllowed() 读。
    const primitiveFailed = { value: false }
    const markPrimitive = (outcome) => {
      if (outcome.steps.some((step) => !step.ok && step.action !== 'script')) primitiveFailed.value = true
    }

    // 复用会话时先看当前是否已登录：有登录态就跳过 setupSteps（通常就是登录），
    // 省掉每个 flow 重复登录的十几步。怎么判断：打开起始地址后没落到登录页。
    let alreadyLoggedIn = false
    const loggedInAs = acquired.shared ? sessionAccount(context) : ''
    if (acquired.shared && setupSteps.length > 0 && request.url) {
      try {
        await page.goto(request.url, { waitUntil: 'load', timeout: Math.min(timeoutMs, 15000) })
        await waitForStableText(page)
        alreadyLoggedIn = !looksLikeLoginUrl(page.url())
      } catch {
        alreadyLoggedIn = false
      }
    }
    // setupSteps 里声明了要登录的账号，但会话里已经是另一个人：拒绝。
    // 实测一个任务用 xiaoming 的身份打开了管理员后台页，拿到「无权访问」却不知道为什么。
    // 比对的是工具在登录成功时记下的账号名，不读页面——禅道首页不暴露账号，读了也是空。
    const wanted = declaredAccount(setupSteps)
    if (alreadyLoggedIn && wanted && loggedInAs && !sameAccount(wanted, loggedInAs)) {
      throw new RefusalError(
        `会话里登录的是「${loggedInAs}」，但本条 flow 要用「${wanted}」。`
        + 'keepSession 会沿用上一个账号的 cookie——切账号前先跑一次 closeSession: true，再带 keepSession 登录新账号。',
      )
    }
    const setup = { ok: true, detail: setupSteps.length === 0 ? 'no setup steps' : alreadyLoggedIn ? `skipped: session already logged in as ${loggedInAs}` : '' }
    if (setupSteps.length > 0 && !alreadyLoggedIn) {
      const setupOutcome = await runSteps(page, setupSteps, {
        timeoutMs,
        artifactsDir: dir,
        baseUrl: request.url,
        consoleErrors: () => collector.collect().consoleErrors,
        screenshot: capture,
        isAborted: () => aborted.value,
      }, true)
      setup.ok = setupOutcome.failed === 0
      setup.detail = setupOutcome.steps.map((step) => `#${step.index} ${step.action}: ${step.ok ? 'ok' : step.detail}`).join('; ')
      // 登录成功：把账号记在 context 上，下一个 keepSession 的 flow 靠它判断「是不是同一个人」。
      if (setup.ok && acquired.shared && wanted) sessionAccount(context, wanted)
    }

    if (request.url) {
      try {
        await page.goto(request.url, { waitUntil: 'load', timeout: timeoutMs })
        // 与 web_query / web_audit 一致：等正文稳定再开始跑步骤。
        // 只固定等 settleMs 不够——正文在 iframe 里的应用（禅道）会慢半拍，
        // 第一步就撞在半渲染的页面上，表现为「页面只显示导航栏」。
        await waitForStableText(page)
        await settle(page, settleMs)
      } catch {
        // 起始导航失败由第一步或最终证据体现，不在这里中断。
      }
    }

    const outcome = await runSteps(page, steps, {
      timeoutMs,
      artifactsDir: dir,
      baseUrl: request.url,
      consoleErrors: () => collector.collect().consoleErrors,
      // expectNoErrors 要同时看未捕获异常：页面抛 ReferenceError 时 console 里不一定有 error。
      pageErrors: () => collector.collect().pageErrors,
      screenshot: capture,
      captureStep: (stem) => capture(page, dir, stem),
      scriptAllowed: () => primitiveFailed.value,
      isAborted: () => aborted.value,
      afterStep: (step) => { if (!step.ok && step.action !== 'script') primitiveFailed.value = true },
      // 等页面真正稳定再截图：ZenTao 的正文在 iframe 里，点完导航菜单需要等 frame 加载。
      settle: async () => {
        await page.waitForLoadState('load', { timeout: 3000 }).catch(() => {})
        // 等正文长度稳定，而不是固定睡一小会儿；见 waitForStableText 的说明。
        await waitForStableText(page)
      },
    }, request.stopOnFailure !== false)
    await settle(page, settleMs)
    const render = await inspectRender(page)
    const evidence = collector.collect()
    const consoleErrors = clip(evidence.consoleErrors)
    const pageErrors = clip(evidence.pageErrors)
    const failedRequests = clip(evidence.failedRequests)
    const httpErrors = clip(evidence.httpErrors)
    const firstFailure = outcome.steps.find((step) => !step.ok)
    // 失败现场以「失败瞬间」的那张为准（runSteps 在失败步之后就截了），
    // 这里只在还没有失败现场图时补一张；文件名用 final，避免和 step-NN-failed 重复。
    // 之前无论成败都叫 failed-step-NN，跑完后才截，stopOnFailure:false 时画面早就变了。
    let finalShot = ''
    if (firstFailure?.screenshot) {
      finalShot = firstFailure.screenshot
    } else {
      finalShot = await capture(page, dir, 'final')
    }
    const report = {
      ok: outcome.failed === 0 && !render.whiteScreen && setup.ok,
      browser: channel,
      url: page.url(),
      setup,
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
      // 显式 screenshot 步骤的产物不在 step.screenshot 里（它走另一条路径），
      // 只数 step.screenshot 会漏掉。按「这一步有没有产生截图」来数。
      stepScreenshots: outcome.steps.filter((step) => step.screenshot || step.action === 'screenshot').length,
    }
    report.knowledge = await relevantKnowledge(request.projectDir ?? knowledgeRoot(dir), [request.url]).catch(() => [])
    hintKnowledgeUpdate(report, report.knowledge)
    // 本次 flow 的耗时：主 agent 看到「这条 flow 跑了 11 分钟」就知道该去查了
    report.durationMs = Date.now() - startedAt
    await writeSidecar(dir, 'flow', report)
    await writeFile(join(dir, 'report.md'),
      `${flowReportMarkdown(report, { inFolder: true })}\n`, 'utf8')
    return losslessJson(report)
  } catch (error) {
    // 抛异常时也要留证据：实测出现过「目录建好了但一个文件都没有」的运行，
    // 事后完全无法回放发生了什么。这里写一份最小报告再抛出去。
    const message = error instanceof Error ? error.message : String(error)
    const crash = {
      ok: false,
      browser: channel,
      url: page.url(),
      artifactsDir: dir,
      passed: 0,
      failed: 1,
      steps: [],
      error: message,
      screenshot: await capture(page, dir, 'crash').catch(() => ''),
      stepScreenshots: 0,
      consoleErrors: [],
      pageErrors: [],
      failedRequests: [],
      httpErrors: [],
      omitted: 0,
      whiteScreen: false,
    }
    await writeSidecar(dir, 'flow', crash).catch(() => {})
    await writeFile(join(dir, 'report.md'),
      `# 流程测试：异常中断\n\n- 时间：${new Date().toISOString()}\n- 起点：${request.url ?? '(未声明)'}\n- 错误：${message}\n\n`
      + `运行在执行过程中抛错，截断在下面的现场截图。这不是断言失败，是工具或页面异常。\n`,
      'utf8').catch(() => {})
    // 账号不一致这类「拒绝」：报告里已经把原因和修法写清楚了，作为正常失败结果返回，
    // 模型读到就知道该先 closeSession。抛出去只会变成一行 Error，丢掉上下文。
    if (error instanceof RefusalError) {
      crash.steps = [{ index: 0, action: 'setup', ok: false, detail: message }]
      return losslessJson(crash)
    }
    throw error
  } finally {
    request.signal?.removeEventListener('abort', onAbort)
    // 先解本 flow 持有的锁，再决定关不关。顺序不能反：
    // releaseSession 内部要等锁释放，而锁只有 release() 才解——之前先调 releaseSession，
    // 自己等自己，实测两个测试角色在最后一条 flow 上挂了 11 分钟。
    await acquired.release()
    // closeSession：切账号前显式关闭，否则 cookie 会串到下一个 flow。
    if (request.closeSession) await releaseSession(request.agent, request.sessionKey)
  }
}

/**
 * 打开一个页面并查询它的 DOM 结构。
 *
 * 这是给测试 Agent 的「眼睛」：截图能看到页面长什么样，但看不到 DOM 结构，
 * 而写对的选择器必须知道真实结构。没有这个工具时，模型只能猜
 * （实测 `[data-type="dtable"]` 猜错、每次白等 15 秒超时）。
 * @param {object} request 查询请求。
 * @param {string} request.url 要检查的页面地址。
 * @param {object[]} [request.setupSteps] 先执行的步骤（例如登录）。
 * @param {string} [request.selector] 试探的 CSS 选择器。
 * @param {string} [request.text] 要查找的文本。
 * @param {number} [request.limit] 最多返回条数。
 * @param {string} [request.artifactsDir] 证据目录。
 * @param {number} [request.settleMs] 导航后等待时间。
 * @param {number} [request.timeoutMs] 导航超时。
 * @param {string} [request.channel] 浏览器通道。
 * @param {boolean} [request.headless] 是否无头。
 * @param {AbortSignal} [request.signal] 取消信号。
 * @returns {Promise<object>} 查询报告。
 */
export async function queryTarget(request) {
  const url = resolveUrl(request.url)
  const settleMs = Number.isFinite(request.settleMs) ? request.settleMs : SETTLE_MS
  const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : NAV_TIMEOUT_MS
  const artifactsParent = request.artifactsDir ?? artifactDir(undefined, process.cwd())
  await assertArtifactsInsideProject(request.projectDir, artifactsParent)
  const dir = await prepareArtifacts(artifactsParent, 'query', request.name)
  const setupSteps = asSteps(request.setupSteps)

  const { browser, channel } = await launchBrowser({ channel: request.channel, headless: request.headless })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
  // 超时 abort：只设置中止标记；浏览器关闭统一在 finally 中执行。
  const aborted = { value: false }
  // 只标记，不在这里关浏览器：关闭动作会和进行中的导航/截图/断言互相等待。
  // runSteps 看到标记后按各自超时退出，finally 里再统一 teardown。
  const onAbort = () => { aborted.value = true }
  request.signal?.addEventListener('abort', onAbort, { once: true })
  // 中止可能在浏览器启动完成前就已发生：那时监听器还没挂上，必须补读一次状态。
  if (request.signal?.aborted) onAbort()
  const page = await context.newPage()
  const collector = attachCollectors(page)
  try {
    const setup = { ok: true, detail: setupSteps.length === 0 ? 'no setup steps' : '' }
    if (setupSteps.length > 0) {
      const outcome = await runSteps(page, setupSteps, {
        timeoutMs: 20000,
        artifactsDir: dir,
        consoleErrors: () => collector.collect().consoleErrors,
        screenshot: capture,
        isAborted: () => aborted.value,
      }, true)
      setup.ok = outcome.failed === 0
      setup.detail = outcome.steps.map((s) => `#${s.index} ${s.action}: ${s.ok ? 'ok' : s.detail}`).join('; ')
    }

    let navigationError = ''
    let status = UNKNOWN_STATUS
    let docBytes
    try {
      const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs })
      status = response ? response.status() : UNKNOWN_STATUS
      if (response) {
        try {
          docBytes = (await page.content()).length
        } catch {
          docBytes = undefined
        }
      }
      await waitForStableText(page)
      await settle(page, settleMs)
    } catch (error) {
      navigationError = line(error instanceof Error ? error.message : String(error))
    }

    // afterSteps：导航之后、查询之前执行。用来「先交互再读 DOM」——
    // 比如先翻到第 2 页、先展开一个面板，再查里面的元素。
    if (asSteps(request.afterSteps).length > 0) {
      await runSteps(page, asSteps(request.afterSteps), {
        timeoutMs: 20000,
        artifactsDir: dir,
        baseUrl: url,
        consoleErrors: () => collector.collect().consoleErrors,
        pageErrors: () => collector.collect().pageErrors,
        screenshot: capture,
        isAborted: () => aborted.value,
      }, true)
      await waitForStableText(page)
    }

    const result = await queryPage(page, {
      // 与 web_flow 一致：模型可能在任何字符串字段插入 \r，CSS 选择器里不可能有它。
      // 实测 T07 第一次因 selector 带了 4 个 \r 而 0 命中。
      selector: typeof request.selector === 'string' ? request.selector.replace(/\r/g, '').trim() : request.selector,
      text: typeof request.text === 'string' ? request.text.replace(/\r/g, '').trim() : request.text,
      limit: request.limit,
    })
    const screenshot = await capture(page, dir, 'page')
    const report = {
      ok: !navigationError && setup.ok,
      browser: channel,
      url,
      finalUrl: page.url(),
      status,
      docBytes,
      navigationError,
      setup,
      mode: request.selector ? 'selector' : request.text ? 'text' : 'interactive',
      ...result,
      artifactsDir: dir,
      screenshot,
    }
    report.knowledge = await relevantKnowledge(request.projectDir ?? knowledgeRoot(dir), [url]).catch(() => [])
    hintKnowledgeUpdate(report, report.knowledge)
    await writeSidecar(dir, 'query', report)
    await writeFile(join(dir, 'report.md'),
      `${queryReportMarkdown(report, { inFolder: true })}\n`, 'utf8')
    return losslessJson(report)
  } finally {
    request.signal?.removeEventListener('abort', onAbort)
    await shutdown(context, browser)
  }
}

/**
 * 「工具拒绝执行，但模型需要读到说明并自行修正」的情况。
 * 和真正的异常区分：异常要抛出去（是 bug），拒绝要作为报告返回（模型看了说明就知道怎么办）。
 */
class RefusalError extends Error {}

/**
 * 从 setupSteps 里找出「要登录哪个账号」。
 *
 * 先按 target 语义找：账号输入框通常叫 account / user / username / login（id、name、placeholder）。
 * 找不到再退化为「第一个 fill 的值，且像账号名」——但不能是密码框。
 * 实测真实 setupSteps 的 fill 只有 `[name=account]` 和 `[name=password]` 两个；
 * 之前只按「值像不像账号」猜，一个纯字母数字的密码就会被当成账号。
 * @param {object[]} steps 前置步骤。
 * @returns {string} 账号名，找不到为空串。
 */
function declaredAccount(steps) {
  const isPasswordField = (t) => /pass|pwd|secret/i.test(t)
  const isAccountField = (t) => /account|user(name)?|login|email/i.test(t) && !isPasswordField(t)
  for (const step of steps) {
    if (step?.action !== 'fill' || typeof step.value !== 'string') continue
    const t = String(step.target ?? '')
    if (isAccountField(t) && looksLikeAccount(step.value)) return step.value
  }
  for (const step of steps) {
    if (step?.action !== 'fill' || typeof step.value !== 'string') continue
    if (!isPasswordField(String(step.target ?? '')) && looksLikeAccount(step.value)) return step.value
  }
  return ''
}

/**
 * 像不像账号名：字母开头，字母数字下划线点横线，3–32 位，不含空白。
 * @param {string} v 候选值。
 * @returns {boolean} 像账号名。
 */
function looksLikeAccount(v) {
  return /^[a-z][a-z0-9_.-]{2,31}$/i.test(v) && !/\s/.test(v)
}

/**
 * 两个账号名是否是同一个人（忽略大小写）。
 * @param {string} a 期望账号。
 * @param {string} b 实际账号。
 * @returns {boolean} 一致。
 */
function sameAccount(a, b) {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase()
}

/**
 * 从产物目录反推项目根目录：`<root>/.dsh-tester/test-reports/<stamp>_x` → `<root>`。
 * @param {string} artifactsDir 产物目录。
 * @returns {string} 项目根目录。
 */
function knowledgeRoot(artifactsDir) {
  const i = artifactsDir.lastIndexOf(`${sep}.dsh-tester${sep}`)
  return i > 0 ? artifactsDir.slice(0, i) : dirname(artifactsDir)
}

/**
 * 读或写项目级测试经验（`.dsh-tester/knowledge/`）。
 *
 * 读：按 URL 找相关文件，返回路径 + 摘要 + 原文，让测试角色在理解阶段就能用上。
 * 写：**只在确认后调用**。写入的是项目文件，会进 git。
 * @param {object} request 请求。
 * @param {string} request.workingDirectory 项目根目录。
 * @param {'read'|'write'} [request.mode] 默认 read。
 * @param {string[]} [request.urls] read：要查的 URL。
 * @param {string} [request.slug] read：直接读某个文件。
 * @param {object} [request.entry] write：{ url, title, why, code, verifiedAt, source }。
 * @returns {Promise<object>} 结果。
 */
export async function knowledgeTarget(request) {
  const root = request.workingDirectory ?? process.cwd()
  await ensureKnowledge(root)
  if (request.mode === 'search') {
    const query = String(request.query ?? '').trim()
    if (!query) throw new Error('search 需要 query')
    const items = await searchKnowledge(root, query, { limit: request.limit, currentVersion: request.currentVersion })
    return { ok: true, mode: 'search', query, count: items.length, items }
  }
  if (request.mode === 'propose') {
    const e = request.entry ?? {}
    for (const k of ['title', 'why', 'code', 'verifiedAt']) {
      if (!String(e[k] ?? '').trim()) throw new Error(`propose 需要 entry.${k}`)
    }
    const path = await proposeKnowledge(root, { ...e, source: e.source ?? '(未填)', who: request.who ?? 'tester', level: request.level ?? e.level })
    return { ok: true, mode: 'propose', path, message: `已登记到待确认清单 ${path}。主 agent 会逐条处理，你不用等。` }
  }
  if (request.mode === 'inbox') {
    const items = await readInbox(root)
    return { ok: true, mode: 'inbox', count: items.length, items, dir: knowledgeDirOf(root) }
  }
  if (request.mode === 'resolve') {
    const okFlag = await resolveInbox(root, String(request.id ?? ''), String(request.note ?? ''))
    if (!okFlag) throw new Error(`inbox 里没找到 id=${request.id} 的提议`)
    return { ok: true, mode: 'resolve', message: `已勾掉 ${request.id}` }
  }
  if (request.mode === 'write') {
    const e = request.entry ?? {}
    for (const k of ['url', 'title', 'why', 'code', 'verifiedAt', 'source']) {
      if (!String(e[k] ?? '').trim()) throw new Error(`write 需要 entry.${k}`)
    }
    const path = await appendKnowledge(root, { ...e, level: request.level ?? e.level })
    return { ok: true, mode: 'write', path, message: `已写入 ${path}` }
  }
  const files = request.slug
    ? [{ slug: request.slug, path: join(knowledgeDirOf(root), `${request.slug}.md`) }]
    : await relevantKnowledge(root, request.urls ?? [])
  const items = []
  for (const f of files) {
    // 只吞「文件不存在」：其他读错误要抛出来。
    // 之前 try/catch 一把抓，把「readFile 未导入」的 ReferenceError 也吞成了空字符串，查了很久。
    let text = ''
    try { text = await readFile(f.path, 'utf8') } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (!text) continue
    items.push({ slug: f.slug, path: f.path, entries: f.entries ?? [...text.matchAll(/^## /gm)].length, summary: f.summary ?? '', content: prioritizeKnowledge(text, request.currentVersion) })
  }
  const projectSetup = await inspectProjectSetup(root)
  return { ok: true, mode: 'read', dir: knowledgeDirOf(root), count: items.length, items, projectSetup }
}

function knowledgeDirOf(root) {
  return join(root, '.dsh-tester', 'knowledge')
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

/**
 * 把路径解析成真实路径；目标还不存在时，逐级向上找最近存在的祖先再 realpath。
 * @param {string} target 目标路径。
 * @returns {Promise<string>} 真实绝对路径。
 */
async function realish(target) {
  let current = resolve(target)
  const tail = []
  for (;;) {
    try {
      return join(await realpath(current), ...tail)
    } catch {
      const parent = dirname(current)
      if (parent === current) return join(current, ...tail)
      tail.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * 拒绝把测试产物写到被测项目之外。
 *
 * 实测主 agent 在委派 prompt 里写「截图保存到 /tmp/...」，测试角色照传 artifactsDir，
 * 116 个证据文件（flow.json、逐步截图）落进随时会被清理的 /tmp，项目里只剩手挑的图。
 * 传了 projectDir 就说明产物归属这个项目；确实要写到项目外时不要传 projectDir。
 * 在启动浏览器和建目录之前检查：被拒绝时不产生任何项目外文件，也不计入失败熔断。
 * @param {string} [projectDir] 被测项目根。
 * @param {string} [artifactsDir] 产物根目录。
 * @returns {Promise<void>} 通过时 resolve，否则抛错。
 */
export async function assertArtifactsInsideProject(projectDir, artifactsDir) {
  if (!projectDir || !artifactsDir) return
  const [project, artifacts] = await Promise.all([realish(projectDir), realish(artifactsDir)])
  if (artifacts === project || artifacts.startsWith(project + sep)) return
  throw new Error(
    `artifactsDir 指向被测项目之外：${artifactsDir}（projectDir=${projectDir}）。`
    + `测试产物必须留在项目根：去掉 artifactsDir（默认落 ${projectDir}/.dsh-tester/test-reports/），或改用项目内的路径；`
    + `确实要写到项目外时不要传 projectDir。`,
  )
}
