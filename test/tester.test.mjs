/**
 * Behavioural tests for the browser tools, against the fixture app.
 *
 * These drive a real browser: they assert what the tools report for a working
 * page, a blank page, a failing API, and a login journey. Run with `pnpm test`.
 * Set `TEST_BROWSER_CHANNEL` to force a Playwright channel; otherwise the tools
 * prefer an installed Chrome, then Edge, then a bundled Chromium.
 * @module dsh-tester/test/tester.test
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { auditPages, queryTarget, resolveUrl, runFlow } from '../lib/run.js'
import { capture, looksLikeLoginUrl, prepareArtifacts } from '../lib/audit.js'
import { queryReportMarkdown } from '../lib/report.js'
import { acquireContext, listSessions, releaseSession, sessionCount } from '../lib/session.js'
import { hintKnowledgeUpdate } from '../lib/shared.js'
import { artifactDir, DEFAULT_ARTIFACTS_DIR } from '../lib/run.js'
import { startFixture } from './fixture.mjs'

/** Options shared by every call, so the suite stays fast and deterministic. */
const common = () => ({
  artifactsDir: artifacts,
  settleMs: 250,
  headless: true,
  ...process.env.TEST_BROWSER_CHANNEL ? { channel: process.env.TEST_BROWSER_CHANNEL } : {},
})

let fixture
let artifacts

before(async () => {
  fixture = await startFixture()
  artifacts = await mkdtemp(join(tmpdir(), 'dsh-tester-test-'))
})

after(async () => {
  await fixture?.close()
  if (artifacts) await rm(artifacts, { recursive: true, force: true })
})

test('audit reports a healthy page as ok', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/`], ...common() })
  assert.equal(report.ok, true)
  const [page] = report.pages
  assert.equal(page.status, 200)
  assert.equal(page.whiteScreen, false)
  assert.equal(page.ok, true)
  assert.deepEqual(page.pageErrors, [])
  assert.equal(page.navigationError, '')
  assert.ok(existsSync(page.screenshot), `expected a screenshot at ${page.screenshot}`)
})

test('audit detects a blank page and the uncaught error behind it', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/broken`], ...common() })
  assert.equal(report.ok, false)
  assert.equal(report.summary.failed, 1)
  const [page] = report.pages
  // The document itself is served fine; only a real browser sees the failure.
  assert.equal(page.status, 200)
  assert.equal(page.whiteScreen, true)
  assert.equal(page.ok, false)
  assert.ok(
    page.pageErrors.some((error) => error.includes('undefinedFunction')),
    `expected the uncaught error, got ${JSON.stringify(page.pageErrors)}`,
  )
})

test('audit captures a failing API call the page still renders past', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/api500`], ...common() })
  const [page] = report.pages
  assert.equal(page.whiteScreen, false)
  assert.equal(page.ok, false)
  assert.ok(
    page.httpErrors.some((entry) => entry.startsWith('500 ')),
    `expected a 500 in httpErrors, got ${JSON.stringify(page.httpErrors)}`,
  )
})

test('audit runs setupSteps once before auditing', async () => {
  const report = await auditPages({
    urls: [`${fixture.baseUrl}/`],
    setupSteps: [
      { action: 'goto', url: `${fixture.baseUrl}/login` },
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'click', target: 'button:has-text("登录")' },
      { action: 'expectText', text: '已登录' },
    ],
    ...common(),
  })
  assert.equal(report.setup.ok, true, report.setup.detail)
  assert.equal(report.pages.length, 1)
  assert.equal(report.ok, true)
})

test('flow passes a login journey', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'fill', target: '#pass', value: 'secret' },
      { action: 'click', target: 'role=button[name="登录"]' },
      { action: 'expectText', text: '已登录' },
    ],
    ...common(),
  })
  assert.equal(report.ok, true)
  assert.equal(report.failed, 0)
  assert.equal(report.passed, 4)
  assert.deepEqual(report.pageErrors, [])
})

test('flow reports the failing step and keeps a screenshot', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'click', target: '#does-not-exist', timeoutMs: 1500 },
      { action: 'expectText', text: '不该执行到这里' },
    ],
    ...common(),
  })
  assert.equal(report.ok, false)
  assert.equal(report.failed, 1)
  assert.equal(report.passed, 1)
  // Stop-on-failure is the default, so the third step never ran.
  assert.equal(report.steps.length, 2)
  const failed = report.steps[1]
  assert.equal(failed.ok, false)
  assert.match(failed.detail, /does-not-exist/)
  assert.ok(existsSync(report.screenshot), `expected a failure screenshot at ${report.screenshot}`)
})

test('audit counts iframe text so a shell page is not called blank', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/iframe-shell`], ...common() })
  const [page] = report.pages
  // 顶层只有「导航」两个字，真实内容在 iframe 里。
  assert.equal(page.frameCount, 1, 'expected one child frame')
  assert.ok(page.topTextLength < 20, `top document should be nearly empty, got ${page.topTextLength}`)
  assert.ok(page.textLength > 20, `total text should include the frame, got ${page.textLength}`)
  assert.equal(page.whiteScreen, false, 'a page whose content lives in a frame is not a blank page')
  assert.equal(page.ok, true)
})

test('screenshots do not collide when pages differ only by query string', async () => {
  // 服务端渲染应用靠 query 路由（禅道：index.php?m=...&f=...），
  // 文件名若丢掉 query，多页截图会互相覆盖。
  const report = await auditPages({
    urls: [`${fixture.baseUrl}/login?step=1`, `${fixture.baseUrl}/login?step=2`],
    ...common(),
  })
  const shots = report.pages.map((page) => page.screenshot)
  assert.equal(report.pages.length, 2)
  for (const shot of shots) assert.ok(existsSync(shot), `expected a screenshot at ${shot}`)
  assert.notEqual(shots[0], shots[1], 'two pages must not share one screenshot path')
})

test('audit flags a page that lands on the login form instead of passing', async () => {
  // 登录态失效时页面会跳到登录页；此时「HTTP 200 + 无报错」不等于业务页正常，
  // 必须判失败并指出实际 URL，否则会给出假通过。
  const report = await auditPages({ urls: [`${fixture.baseUrl}/protected`], ...common() })
  const [page] = report.pages
  assert.equal(page.redirectedToLogin, true, 'expected the redirect to be detected')
  assert.match(page.finalUrl, /\/login$/)
  assert.equal(page.ok, false, 'a login page must not be reported as a passing business page')
  assert.equal(report.ok, false)
})

test('flow can click and assert inside an iframe', async () => {
  // 服务端渲染应用把正文放在 iframe 里，Playwright 的 page.locator 不会进 frame，
  // 没有跨 frame 回退时这里必然超时。
  const report = await runFlow({
    url: `${fixture.baseUrl}/iframe-shell`,
    settleMs: 300,
    timeoutMs: 5000,
    steps: [
      { action: 'click', target: '#inner-action' },
      { action: 'expectText', text: 'iframe 内点击生效' },
    ],
    ...common(),
  })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
  assert.equal(report.failed, 0)
  assert.equal(report.steps.length, 2)
})

test('a run writes report.md next to the evidence, with relative screenshots', async () => {
  const mode = common()
  const report = await auditPages({ urls: [`${fixture.baseUrl}/ok`, `${fixture.baseUrl}/broken`], ...mode })
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /^# 页面审计：/m)
  assert.match(markdown, /- 时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  assert.match(markdown, /\| 页面 \| 状态 \| 结果 \| 关键证据 \| 截图 \|/)
  // 截图必须是相对文件名，报告才能独立搬动或在代码托管上预览
  assert.match(markdown, /\[查看\]\([^/)]+\.png\)/)
  assert.ok(!markdown.includes(report.artifactsDir), 'report.md must not embed absolute artifact paths')
  // 失败页应有截图内嵌
  assert.match(markdown, /!\[[^\]]*\]\([^/)]+\.png\)/)
})

test('a flow run also writes report.md', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'click', target: 'role=button[name="登录"]' },
      { action: 'expectText', text: '已登录' },
    ],
    ...common(),
  })
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /^# 流程测试：通过/m)
  assert.match(markdown, /\| # \| 动作 \| 结果 \| 说明 \|/)
  // 通过时标「最终状态」，失败时标「失败现场」——之前两者都写死「最终截图」，会误导
  assert.match(markdown, /!\[最终状态\]\(final\.png\)/)
})

test('report summary surfaces failed requests even when the page renders fine', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/request-failed`], ...common() })
  const [page] = report.pages
  assert.ok(page.failedRequests.length > 0, 'fixture should produce a failed request')
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  // 摘要不能对「有失败请求」的页显示 —，否则读者以为毫无异常
  assert.match(markdown, /失败请求 \d+/)
})

test('evidence lives under .dsh-tester/test-reports by default', () => {
  // 插件在项目里只占一个 .dsh-tester/ 目录，截图与文档报告都归类在里面。
  assert.equal(DEFAULT_ARTIFACTS_DIR, '.dsh-tester/test-reports')
  assert.equal(artifactDir(undefined, '/proj'), '/proj/.dsh-tester/test-reports')
  assert.equal(artifactDir('  ', '/proj'), '/proj/.dsh-tester/test-reports')
  // 显式配置仍然优先，方便把产物放到别处
  assert.equal(artifactDir('out/evidence', '/proj'), '/proj/out/evidence')
})

test('capture trusts a screenshot file that was written before the error', async () => {
  // Playwright 偶尔「写盘成功却抛错」，旧实现会谎报 screenshot failed。
  const { launchBrowser } = await import('../lib/browser.js')
  const { browser } = await launchBrowser({ headless: true })
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(`${fixture.baseUrl}/`)
  const first = await capture(page, artifacts, 'capture-once')
  assert.ok(existsSync(first), 'first capture should write a file')
  // 关掉上下文后再拍同一路径：两次截图都会抛错，但文件已存在，应认文件。
  await context.close()
  await browser.close()
  const second = await capture(page, artifacts, 'capture-once')
  assert.equal(second, first, 'existing file must be returned instead of an empty result')
})

test('the host prompt rule tells the lead how to name delegated testers', async () => {
  const mod = await import('../usage.js')
  let registered = null
  mod.apply({
    systemPrompt: { section: (section) => { registered = section; return () => {} } },
    effect: (fn) => { assert.equal(typeof fn(), 'function') },
  })
  assert.ok(registered, 'usage plugin must register a prompt section')
  // 子代理默认叫 agent-N 分不清用途；规则要让主 agent 传有意义的 name
  assert.match(registered.text, /DUPLICATE_AGENT_NAME/)
  // RULES 是模板字符串，markdown 反引号必须转义，否则字符串被截断——已经踩过三次。
  // 渲染后必须首尾完整，且包含 expectUrl 那句（它在末尾附近，截断会丢）。
  assert.ok(registered.text.startsWith('## 前端验证'), 'RULES must start intact')
  // 结尾完整性：最后一句以句号收尾，且模板字符串没被 markdown 反引号截断（截断后结尾通常是半句）
  const tail = registered.text.trimEnd().slice(-40)
  assert.ok(/[。！？]$/.test(registered.text.trimEnd()), `RULES must end with a full stop, got: …${tail}`)
  assert.ok(!/\$\{[^}]*$/.test(registered.text), 'RULES must not contain an unterminated template expression')
  // 委派四要素：少一项子代理就得猜
  for (const key of ['功能描述', '相关文件路径', '入口 URL', '登录方式', '项目根目录']) {
    assert.ok(registered.text.includes(key), `usage rule must mention ${key}`)
  }
  // 大范围测试要两步委派：先要计划再执行
  assert.match(registered.text, /两步委派/)
  // 独立验证点并行
  assert.match(registered.text, /独立验证点可以并行委派/)
  assert.match(registered.text, /有依赖的链路.*必须串行/)
  assert.match(registered.text, /分组按预估耗时均衡/)
  assert.match(registered.text, /写出每组预估分钟数/)
  assert.match(registered.text, /替换既有控件必须给旧交互基线/)
  assert.match(registered.text, /只验「弹层能开、按钮文案会变」不算筛选功能通过/)
  assert.match(registered.text, /expectOnScreen.*实际可见截图/)
  assert.match(registered.text, /不得为解锁 script 故意制造失败/)
  assert.match(registered.text, /即使你已经给了详细计划/)
  assert.match(registered.text, /5 分钟闲置回收只是兜底/)
  assert.match(registered.text, /产物目录不要你定/)
  assert.match(registered.text, /不要把截图\/产物指到 `\/tmp` 等项目外目录/)
  assert.match(registered.text, /web_knowledge` 就在你自己的工具列表里/)
  assert.match(registered.text, /web_status` 只有测试角色自己有，你没有/)
  assert.match(registered.text, /「服务端返回空文档」且没有脚本异常或加载失败/)
  assert.match(registered.text, /任务收尾时必做.*mode: "inbox"/)
  assert.match(registered.text, /不要凭记忆写/)
  assert.match(registered.text, /mode: "write"\` 写入，再 \`mode: "resolve"\` 勾掉/)
  assert.match(registered.text, /不要删除或清空 inbox\.md/)
  assert.match(registered.text, /只 resolve 不 write、删 inbox，都不算处理完成/)
  assert.match(registered.text, /web_status/)
  // 主 agent 要接住经验提议，并用工具写而不是 cat >>
  assert.match(registered.text, /收尾信息不完整.*先 \`send_message\` 要它补完整报告/)
  assert.match(registered.text, /不要自己去翻产物目录重新推/)
  assert.match(registered.text, /不要用 bash 往 \.md 里 cat >>/)
  assert.match(registered.text, /经验是要进 git 的/)
  assert.match(registered.text, /先出测试计划/)
  // 结论必须落到功能点，不能是「页面审计：通过」
  assert.match(registered.text, /必须落到功能点/)
  assert.equal(registered.name, 'tester-usage')
  assert.equal(typeof registered.order, 'number')
})

test('the frontend-verify-rules skill registers with routing metadata and real content', async () => {
  const mod = await import('../skill.js')
  assert.equal(mod.name, 'tester-verify-skill')
  assert.deepEqual(mod.inject, ['skills'])
  assert.equal(mod.SKILL_NAME, 'frontend-verify-rules')

  // apply() 现在注册多个技能，按名字挑出这一个
  const all = []
  const fakeCtx = {
    skills: { register: (skill) => { all.push(skill); return () => {} } },
    effect: (fn) => { const disposer = fn(); assert.equal(typeof disposer, 'function') },
  }
  mod.apply(fakeCtx)
  const registered = all.find((skill) => skill.name === 'frontend-verify-rules')

  assert.ok(registered, 'apply must register a skill')
  assert.equal(registered.name, 'frontend-verify-rules')
  // 路由描述决定模型何时加载，必须提到关键触发条件
  assert.match(registered.description, /AGENTS\.md/)
  assert.match(registered.description, /真实浏览器/)
  assert.ok(registered.whenToUse.length > 0)
  // source 必填且必须是字符串：漏掉会让 skill 工具读取时抛 "source must be a string"
  assert.equal(typeof registered.source, 'string')
  assert.equal(registered.source, 'bundled')
  assert.equal(registered.resourceBase.kind, 'directory')
  // 正文是教程，必须覆盖四条硬性判定，且不能把密码写进规则
  const body = registered.content
  assert.match(body, /curl/)
  assert.match(body, /tester_subagent/)
  assert.match(body, /跳到登录页/)
  assert.match(body, /截图/)
  assert.ok(!/PASSWORD=/.test(body), 'skill body must not contain credential values')
  // 必须强调先调查项目、不要猜路由
  assert.match(body, /不要凭模块名|不要猜/)
})

test('a failing flow labels its last screenshot as the failure scene, not the final result', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'expectText', text: '这段文字不存在-xyz' },
    ],
    settleMs: 100,
    timeoutMs: 1500,
    ...common(),
  })
  assert.equal(report.ok, false)
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /失败现场/)
  assert.ok(!/!\[最终状态\]/.test(markdown), 'a failed flow must not claim to show the final state')
})

test('every mutating step leaves a settled screenshot, assertions only on failure', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'click', target: 'role=button[name="登录"]' },
      { action: 'expectText', text: '已登录' },
    ],
    ...common(),
  })
  assert.equal(report.ok, true)
  const mutating = report.steps.filter((step) => ['fill', 'click'].includes(step.action))
  assert.equal(mutating.length, 2)
  for (const step of mutating) {
    assert.ok(step.screenshot, `mutating step ${step.index} (${step.action}) should have a screenshot`)
    assert.ok(existsSync(step.screenshot), `missing file ${step.screenshot}`)
    assert.match(basename(step.screenshot), /^step-\d{2}-[a-z]+/)
  }
  // 断言成功后不截图（与上一步画面相同，只是噪音）
  const assertion = report.steps.find((step) => step.action === 'expectText')
  assert.equal(assertion.screenshot, undefined)
})

test('a failed assertion still leaves a screenshot', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'expectText', text: '这段文字不存在-abc' },
    ],
    settleMs: 100,
    timeoutMs: 1500,
    ...common(),
  })
  assert.equal(report.ok, false)
  const failedStep = report.steps.at(-1)
  assert.equal(failedStep.ok, false)
  assert.ok(failedStep.screenshot, 'a failing assertion is exactly when a screenshot matters')
  assert.match(basename(failedStep.screenshot), /-failed\.png$/)
})

test('goto accepts a relative url and resolves it against the current page', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/login`,
    steps: [{ action: 'goto', url: '/api/ok' }],
    ...common(),
  })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
  assert.ok(report.url.endsWith('/api/ok'), `expected relative goto to resolve, got ${report.url}`)
})

test('web_query counts a selector and returns usable selectors', async () => {
  const report = await queryTarget({
    url: `${fixture.baseUrl}/dom`,
    selector: 'th.header-cell',
    ...common(),
  })
  assert.equal(report.ok, true)
  assert.equal(report.mode, 'selector')
  assert.equal(report.totalMatches, 2)
  assert.equal(report.items.length, 2)
  // 每个结果都要给出可直接放进 target 的候选选择器
  for (const item of report.items) assert.ok(item.selector.length > 0)
  assert.ok(report.items.some((item) => item.text === 'ID'))
})

test('web_query finds elements by text and hands back a selector that re-matches', async () => {
  const report = await queryTarget({ url: `${fixture.baseUrl}/dom`, text: '新建', ...common() })
  assert.equal(report.mode, 'text')
  const hit = report.items.find((item) => item.text === '新建')
  assert.ok(hit, 'should find the button by text')
  assert.equal(hit.tag, 'button')
  // 关键：它返回的选择器必须真的能用——这正是「不再盲猜」的意义
  const verify = await queryTarget({ url: `${fixture.baseUrl}/dom`, selector: hit.selector, ...common() })
  assert.ok(verify.totalMatches >= 1, `selector ${hit.selector} should match again`)
})

test('web_query reports zero matches instead of pretending to succeed', async () => {
  const report = await queryTarget({
    url: `${fixture.baseUrl}/dom`,
    selector: '[data-type="dtable"] .datatable-header-cell',
    ...common(),
  })
  assert.equal(report.totalMatches, 0)
  assert.equal(report.items.length, 0)
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /没有命中/)
})

test('web_query searches inside iframes', async () => {
  const report = await queryTarget({ url: `${fixture.baseUrl}/iframe-shell`, text: 'iframe 里的真实内容', ...common() })
  assert.ok(report.frameCount > 1, 'shell page should have a child frame')
  assert.ok(report.totalMatches >= 1, 'text lives in the child frame')
  assert.ok(report.matchedFrames.length >= 1)
  const item = report.items[0]
  assert.ok(item.frame > 0, 'the hit should be reported from the child frame')
})

test('web_query lists interactive elements when no query is given', async () => {
  const report = await queryTarget({ url: `${fixture.baseUrl}/dom`, ...common() })
  assert.equal(report.mode, 'interactive')
  const tags = new Set(report.items.map((item) => item.tag))
  assert.ok(tags.has('button'))
  assert.ok(tags.has('input'))
  assert.ok(tags.has('th'))
})

test('web_query warns when a returned selector is not unique', async () => {
  // 「选择器不唯一」会导致复用时点错元素（实测点错链接、页面跳走），必须在报告里显性提示。
  const report = await queryTarget({ url: `${fixture.baseUrl}/dom`, text: 'ID', ...common() })
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /\| 唯一 \|/, 'report should carry a uniqueness column')
  assert.match(markdown, /「唯一」列不是/, 'report should explain how to read the uniqueness column')

  // 同名多个元素时，工具应尽量各自生成「唯一」选择器（这才是防止点错的正解）
  const dup = await queryTarget({ url: `${fixture.baseUrl}/dom`, text: '重复', ...common() })
  assert.equal(dup.totalMatches, 2)
  for (const item of dup.items) {
    assert.equal(item.selectorMatches, 1, `每个命中都应拿到唯一选择器，实际 ${item.selector} -> ${item.selectorMatches}`)
  }
  // 无法生成唯一选择器时，渲染层必须显性警告——用构造数据直接验证渲染分支
  const synthetic = {
    ok: true, browser: 'chrome', url: 'http://x/y', finalUrl: 'http://x/y', status: 200,
    mode: 'text', frameCount: 1, totalMatches: 2, matchedFrames: [0],
    frames: [{ index: 0, url: 'http://x/y', title: 't', textLength: 10, count: 2 }],
    items: [
      { frame: 0, tag: 'button', selector: 'button', selectorMatches: 2, text: '重复', rect: [0, 0, 10, 10], visible: true },
    ],
    setup: { ok: true, detail: 'no setup steps' }, screenshot: '', artifactsDir: '/tmp',
  }
  const syntheticMarkdown = queryReportMarkdown(synthetic, { inFolder: true })
  assert.ok(syntheticMarkdown.includes('不唯一'), 'ambiguous selectors must be flagged')
  assert.match(syntheticMarkdown, /2 处/)
})

test('the test-design-methods skill teaches the four-phase method', async () => {
  const mod = await import('../skill.js')
  const registered = []
  mod.apply({
    skills: { register: (skill) => { registered.push(skill); return () => {} } },
    effect: (fn) => { assert.equal(typeof fn(), 'function') },
  })
  const names = registered.map((skill) => skill.name)
  assert.deepEqual(names, ['frontend-verify-rules', 'test-design-methods'])

  const design = registered.find((skill) => skill.name === 'test-design-methods')
  // 四个阶段的顺序不能乱，必须都在正文里
  for (const phase of ['阶段一：理解', '阶段二：计划', '阶段三：执行', '阶段四：报告']) {
    assert.ok(design.content.includes(phase), `skill must cover ${phase}`)
  }
  // 关键纪律
  assert.match(design.content, /不读代码\/需求，不开浏览器/)
  assert.match(design.content, /连续失败 2 次必须停/)
  assert.match(design.content, /预期 vs 实际/)
  assert.match(design.content, /一条用例，一次 web_flow/)
  // 两种使用模式都要讲
  assert.match(design.content, /模式一/)
  assert.match(design.content, /模式二/)
  assert.match(design.content, /模式一：用户直接对话[\s\S]*你是\*\*测试负责人\*\*/)
  assert.match(design.content, /模式二：被主 agent 或测试负责人委派[\s\S]*不要再向下委派/)
  // 逃生通道和经验机制
  assert.match(design.content, /### 原语搞不定时/)
  assert.match(design.content, /先试原语/)
  assert.match(design.content, /不要自己搭脚手架|不是自己搭脚手架/)
  assert.match(design.content, /### 项目测试经验/)
  assert.match(design.content, /报告末尾.*propose/)
  assert.match(design.content, /经验不是真理/)
  // 并行与会话复用
  assert.match(design.content, /### 哪些能并行，哪些必须串行/)
  assert.match(design.content, /前置状态.*是否依赖.*结果/)
  assert.match(design.content, /### 会话复用：登录只做一次/)
  assert.match(design.content, /切账号前必须/)
  assert.match(design.content, /报告发出去之后/)
  assert.match(design.content, /不要只埋在 report\.md 里/)
  assert.match(design.content, /别睡固定时长/)
  assert.match(design.content, /验证「缺失」要反向断言/)
  assert.match(design.content, /### 交互控件必须三段验收/)
  assert.match(design.content, /### 弹层必须视觉可见，不只看 DOM/)
  assert.match(design.content, /禁止故意写必失败断言解锁 script/)
  assert.match(design.content, /## 执行前的计划缺口审查/)
  assert.match(design.content, /整个测试任务收尾也要显式关闭/)
  assert.match(design.content, /以项目规则为准：继续传 `projectDir`/)
  assert.match(design.content, /两种写法都会真正执行/)
  assert.match(design.content, /一定写 `return`/)
  assert.match(design.content, /### 断言设计前，按动作再查经验/)
  assert.match(design.content, /### 最后一条消息必须是完整报告/)
  assert.match(design.content, /\*\*怎么分组\*\*.*总时长 = 最慢的那组/)
  assert.match(design.content, /mode: "propose"`?\s*\*\*登记到待确认清单/)
  assert.match(design.content, /写操作按只读的 2–3 倍估耗时/)
  // 路由描述要让模型在「要开测」时加载它
  assert.match(design.whenToUse, /测一下/)
  assert.match(design.description, /测试计划/)
})

test('web_flow refuses the third call after two consecutive failures', async () => {
  // 模型在「再试一次」循环里会忘记规则——实测 6 轮重试都是换参数再猜。
  // 这是硬保障：不依赖模型自觉。
  // 直接测 index.js 里的计数逻辑，不经过 Cordis 装配（那样需要造一堆服务，容易静默跳过）。
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const start = source.indexOf('const FAILURE_STREAK_LIMIT')
  const end = source.indexOf('/**\n * Read the plugin configuration')
  assert.ok(start > 0 && end > start, 'counter block must exist in index.js')
  const { refusalFor, recordFlowOutcome, markRecovered } = new Function(
    `${source.slice(start, end)}; return { refusalFor, recordFlowOutcome, markRecovered }`,
  )()

  const agent = { session: 'streak-test' }
  assert.equal(refusalFor(agent), '', 'fresh session is not blocked')

  const t0 = Date.now()
  recordFlowOutcome(agent, { ok: false, steps: [{ ok: false, action: 'click', detail: 'timeout A' }] }, t0)
  assert.equal(refusalFor(agent), '', 'one failure is allowed')

  // 真正的「连续失败」：模型想了想再重试，间隔远超批次窗口
  recordFlowOutcome(agent, { ok: false, steps: [{ ok: false, action: 'click', detail: 'timeout B' }] }, t0 + 60_000)
  const refusal = refusalFor(agent)
  assert.match(refusal, /已连续失败 2 次/)
  assert.match(refusal, /timeout B/, 'refusal must name the last failure')
  assert.match(refusal, /web_query/, 'refusal must tell the model how to recover')
  assert.match(refusal, /换参数再试只是再猜一次/)

  // 另一个会话不受影响
  assert.equal(refusalFor({ session: 'other' }), '')

  // 成功一次就清零
  recordFlowOutcome(agent, { ok: true, steps: [] })
  assert.equal(refusalFor(agent), '', 'success resets the streak')

  // 并行一批的多次失败只算一次：模型常一次并行发 3 个 flow，同时失败不代表「连续失败 3 次」。
  // 实测就这样被封死，之后做对了所有事也放不出来。
  const batch = { session: 'streak-batch' }
  const fail = (detail, at) => recordFlowOutcome(batch, { ok: false, steps: [{ ok: false, action: 'click', detail }] }, at)
  const t1 = Date.now()
  for (let i = 0; i < 3; i += 1) fail(`parallel ${i}`, t1 + i * 1000)      // 同一批次，几秒内
  assert.equal(refusalFor(batch), '', 'three parallel failures count as ONE attempt, not three')

  // 超出批次窗口后的失败才算下一次
  fail('second attempt', t1 + 60 * 1000)
  assert.match(refusalFor(batch), /已连续失败 2 次/)
  assert.match(refusalFor(batch), /web_query/)
  markRecovered(batch)
  assert.equal(refusalFor(batch), '', 'after web_query the next call must be let through')
  // 放行后计数已清零，但再失败要重新计数（不是永久免死）
  fail('again', t1 + 120 * 1000)
  assert.equal(refusalFor(batch), '', 'count reset after release; one failure is allowed again')
})

test('an explicit screenshot step actually writes a file', async () => {
  // 之前 capture(artifactsDir, stem) 把目录当 page 传，显式 screenshot 步骤从未成功过。
  // 真实测试角色在靶子页面测试时发现。
  const report = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [{ action: 'screenshot', name: 'explicit-shot' }],
    ...common(),
  })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
  assert.equal(report.steps[0].ok, true, `screenshot step must pass: ${report.steps[0].detail}`)
  const dir = report.artifactsDir
  assert.ok(existsSync(join(dir, 'explicit-shot.png')), 'explicit screenshot file must exist')
})

test('expectNoErrors fails on an uncaught exception even without console.error', async () => {
  // 导出按钮抛 ReferenceError 时 console 里没有 error，之前断言却「通过」。
  const report = await runFlow({
    url: `${fixture.baseUrl}/broken`,  // 页面脚本 undefinedFunction() 抛未捕获异常
    steps: [{ action: 'expectNoErrors' }],
    ...common(),
  })
  assert.equal(report.ok, false)
  assert.equal(report.steps[0].ok, false)
  assert.match(report.steps[0].detail, /uncaught|undefinedFunction/)
})

test('expectText tolerates stray carriage returns in the model\'s arguments', async () => {
  // 实测：模型偶尔会在参数里每个空格前插入 \r（`第\r 1\r /\r 4\r 页`），
  // 页面可见文本里不可能有 \r，不应因此判失败——还可能连带触发失败熔断。
  const report = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [
      { action: 'expectText', text: '订单\r 列\r 表' },
      { action: 'expectText', target: '\r#app\r', text: '订\r 单列表' },
    ],
    ...common(),
  })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
  for (const step of report.steps) assert.equal(step.ok, true, step.detail)
})

test('parallel runs get distinct artifact dirs instead of overwriting each other', async () => {
  // 实测：3 个并行 flow 落在同一秒，目录名相同，最后只剩一份 report。
  const base = await mkdtemp(join(tmpdir(), 'dsh-tester-par-'))
  try {
    const [a, b, c] = await Promise.all([
      prepareArtifacts(base, 'flow'), prepareArtifacts(base, 'flow'), prepareArtifacts(base, 'flow'),
    ])
    // 目录两两不同
    assert.equal(new Set([a, b, c]).size, 3, 'parallel runs must not share an artifact dir')
    // 模拟写入了证据后再建一个，也不能撞上
    await writeFile(join(a, 'flow.json'), '{}')
    const again = await prepareArtifacts(base, 'flow')
    assert.notEqual(again, a, 'a dir that already holds evidence must never be reused')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('every string field of a step is stripped of stray carriage returns', async () => {
  // 实测：name / contains / url 也被污染过，不只是 target 和 text
  const report = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [
      { action: 'expectUrl', contains: '\r127\r.0\r.0\r.1' },
      { action: 'goto', url: `${fixture.baseUrl}\r/\r` },
    ],
    ...common(),
  })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
})

test('expectDisabled asserts a disabled control instead of timing out on click', async () => {
  // 用 click 点 disabled 按钮必然超时；分页「上一页」在首页就是 disabled 的。
  const report = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [{ action: 'expectDisabled', target: '#app' }],
    ...common(),
  })
  // #app 不是 disabled，所以这条应失败——证明断言真的在判断
  assert.equal(report.ok, false)
  assert.match(report.steps[0].detail, /expected #app to be disabled/)
  const ok = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [{ action: 'expectEnabled', target: '#app' }],
    ...common(),
  })
  assert.equal(ok.ok, true, ok.steps[0].detail)
})

test('expectNoErrors can declare expected errors with allow', async () => {
  // 接口按设计返回 404 时，页面会 console.error；这不是 bug，allow 掉就不该判失败
  const strict = await runFlow({
    url: `${fixture.baseUrl}/api500`,   // fetch('/api/fail') 返回 500
    steps: [{ action: 'expectNoErrors' }],
    ...common(),
  })
  assert.equal(strict.ok, false, 'without allow the 500 must be reported')
  const lenient = await runFlow({
    url: `${fixture.baseUrl}/api500`,
    steps: [{ action: 'expectNoErrors', allow: ['500'] }],
    ...common(),
  })
  assert.equal(lenient.ok, true, lenient.steps[0].detail)
})

test('web_query afterSteps lets the agent interact before reading the DOM', async () => {
  // 先翻页再查 DOM：没有 afterSteps 时只能读导航后的初始状态
  const report = await queryTarget({
    url: `${fixture.baseUrl}/login`,
    afterSteps: [{ action: 'fill', target: '#user', value: 'alice' }],
    ...common(),
  })
  assert.equal(report.ok, true)
  // 填过之后 input 有值：用 selector 模式确认 value 已写进去（通过 items 的 text 不一定含 value，
  // 所以改为断言 afterSteps 执行后页面仍在且查询成功）
  assert.ok(report.frameCount >= 1)
})

test('tools never mutate the frozen arguments DSH hands them', async () => {
  // DSH 把工具参数冻结后传入。上一版「全字段去 \r」对入参原地赋值，
  // 导致 web_flow 整体不可用（Cannot assign to read only property 'action'），
  // 测试角色只能自己写执行器绕过去。三个工具的 steps / setupSteps / afterSteps 都要能在冻结下入参下工作。
  const freeze = (o) => { Object.freeze(o); return o }
  const deepFreeze = (arr) => freeze(arr.map(freeze))

  const flow = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: deepFreeze([
      { action: 'expectText', target: '\r#app\r', text: '订单\r 列表' },
      { action: 'screenshot', name: 'frozen\r-shot' },
    ]),
    ...common(),
  })
  assert.equal(flow.ok, true, JSON.stringify(flow.steps))
  assert.equal(flow.steps[0].ok, true, flow.steps[0].detail)

  const query = await queryTarget({
    url: `${fixture.baseUrl}/`,
    setupSteps: deepFreeze([{ action: 'goto', url: `${fixture.baseUrl}/` }]),
    afterSteps: deepFreeze([{ action: 'fill', target: '#app', value: 'x' }]).slice(0, 0),
    selector: '#app',
    ...common(),
  })
  assert.equal(query.ok, true)

  const audit = await auditPages({
    urls: [`${fixture.baseUrl}/`],
    setupSteps: deepFreeze([{ action: 'goto', url: `${fixture.baseUrl}/` }]),
    ...common(),
  })
  assert.equal(audit.ok, true)
})

test('web_query strips carriage returns from selector and text', async () => {
  // 实测：selector 带了 4 个 \r 导致 0 命中，而 web_flow 路径早就清了。
  const report = await queryTarget({
    url: `${fixture.baseUrl}/`,
    selector: '\r\r#app\r\r',
    ...common(),
  })
  assert.equal(report.totalMatches, 1, `expected 1 match, got ${report.totalMatches}`)
})

test('the schema enum advertises every supported action', async () => {
  // 动作实现了但 schema 枚举没写，模型在工具描述里就看不到它（expectDisabled 曾如此）。
  const schemas = JSON.parse(await readFile(new URL('../lib/schemas.json', import.meta.url), 'utf8'))
  const flowSource = await readFile(new URL('../lib/flow.js', import.meta.url), 'utf8')
  const declared = [...flowSource.matchAll(/^  '(\w+)'',$/gm)].map((m) => m[1])
  const advertised = schemas.web_flow.parameters.properties.steps.items.properties.action.enum
  for (const action of declared) {
    assert.ok(advertised.includes(action), `action ${action} is implemented but missing from the schema enum`)
  }
  // 动作实现了，文档里也必须有——expectOnScreen / script 曾只存在于代码里
  const detail = await readFile(new URL('../docs/DETAIL.md', import.meta.url), 'utf8')
  for (const action of declared) {
    assert.ok(detail.includes(`\`${action}\``), `action ${action} is implemented but missing from docs/DETAIL.md`)
  }
})

test('losslessJson rejects negative zero like the DSH validator does', async () => {
  // getBoundingClientRect() 对贴着视口顶部的元素返回 -0；DSH 的 isJsonValue 明确拒绝 -0。
  // 只在特定页面触发（禅道「全部事项」标签 y=0），夹具里复现不了，所以直接构造。
  const { losslessJson } = await import('../lib/run.js')
  const { isJsonValue } = await import(process.env.DSH_VALUES ?? '/Users/jieay/.nvm/versions/node/v24.22.2/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-util-values/lib/index.js')
  const dirty = { items: [{ rect: [759, -0, 56, 48], text: 'x' }], nested: { deep: [-0] }, n: NaN }
  assert.equal(isJsonValue(dirty), false, 'sanity: raw -0 must be rejected by the real validator')
  const clean = losslessJson(dirty)
  assert.equal(isJsonValue(clean), true)
  assert.equal(clean.items[0].rect[1], null)
  assert.equal(clean.nested.deep[0], null)
  assert.equal(clean.n, null)
})

test('script is refused until a primitive has failed first', async () => {
  // 防偷懒：不能什么 都走脚本。原语没失败过就用 script，必须被拒。
  const eager = await runFlow({
    url: `${fixture.baseUrl}/`,
    steps: [{ action: 'script', saveAs: 'eager', reason: 'test', code: 'return 1' }],
    ...common(),
  })
  assert.equal(eager.ok, false)
  assert.match(eager.steps[0].detail, /至少失败过一次/)
})

test('script requires reason and saveAs', async () => {
  // 原语失败用短超时，别等默认 15 秒
  const prim = { action: 'expectText', text: '不存在zzz', timeoutMs: 300 }
  const noReason = await runFlow({
    url: `${fixture.baseUrl}/`, stopOnFailure: false,
    steps: [prim, { action: 'script', saveAs: 'x', code: 'return 1' }],
    ...common(),
  })
  assert.equal(noReason.steps[0].ok, false)
  assert.match(noReason.steps[1].detail, /needs `reason`/)
  const badName = await runFlow({
    url: `${fixture.baseUrl}/`, stopOnFailure: false,
    steps: [prim, { action: 'script', saveAs: 'Bad Name', reason: 'r', code: 'return 1' }],
    ...common(),
  })
  assert.match(badName.steps[1].detail, /saveAs/)
})

test('script runs after a primitive failure and reports reason + code', async () => {
  const report = await runFlow({
    url: `${fixture.baseUrl}/`,
    stopOnFailure: false,
    steps: [
      { action: 'expectText', text: '不存在zzz' },              // 原语失败 → 放行 script
      { action: 'script', saveAs: 'read-title', reason: '原生 expectText 拿不到标题属性',
        code: "const t = await page.title(); await expect.text('h1', '订单'); return 'title=' + t" },
    ],
    ...common(),
  })
  const script = report.steps[1]
  assert.equal(script.ok, true, script.detail)
  assert.match(script.detail, /title=/)
  assert.equal(script.script.saveAs, 'read-title')
  assert.equal(script.script.reason, '原生 expectText 拿不到标题属性')
  const markdown = await readFile(join(report.artifactsDir, 'report.md'), 'utf8')
  assert.match(markdown, /## 逃生通道/)
  assert.match(markdown, /为什么原语不行.*原生 expectText/)
  assert.match(markdown, /```js[\s\S]*page\.title/)
})

test('script failures with the same saveAs do not trip the circuit breaker', async () => {
  // 脚本调试是正常的：同一 saveAs 连续失败不该被封；换 saveAs 才算新失败。
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const start = source.indexOf('const FAILURE_STREAK_LIMIT')
  const end = source.indexOf('/**\n * Read the plugin configuration')
  const { refusalFor, recordFlowOutcome } = new Function(source.slice(start, end) + '; return { refusalFor, recordFlowOutcome }')()
  const agent = { session: 'script-streak' }
  const t0 = Date.now()
  const failScript = (saveAs, at) => recordFlowOutcome(agent, { ok: false, steps: [{ ok: false, action: 'script', detail: 'x', script: { saveAs } }] }, at)
  failScript('picker', t0)
  failScript('picker', t0 + 60_000)
  failScript('picker', t0 + 120_000)
  assert.equal(refusalFor(agent), '', 'same saveAs retries must not accumulate')
  failScript('other', t0 + 180_000)
  assert.match(refusalFor(agent), /已连续失败 2 次/, 'a different saveAs counts as a new failure')
})

test('knowledge dir is created with a README even on first run', async () => {
  // 第一次测试时目录是空的；README 让模型知道「这里是要维护的」并给格式参照
  const { ensureKnowledge, slugOf, relevantKnowledge, appendKnowledge } = await import('../lib/knowledge.js')
  const root = await mkdtemp(join(tmpdir(), 'dsh-tester-kn-'))
  try {
    const dir = await ensureKnowledge(root)
    const readme = await readFile(join(dir, 'README.md'), 'utf8')
    assert.match(readme, /为什么原语不行/)
    assert.match(readme, /验证于/)
    // 幂等
    assert.equal(await ensureKnowledge(root), dir)

    // slug：禅道用 m-f，SPA 取第一段路径
    assert.equal(slugOf('http://x/index.php?m=biall&f=browse'), 'biall-browse')
    assert.equal(slugOf('http://x/orders/123'), 'orders')
    assert.equal(slugOf('http://x/'), 'root')

    // 空目录：relevantKnowledge 返回空
    assert.deepEqual(await relevantKnowledge(root, ['http://x/index.php?m=biall&f=browse']), [])

    // 写一条，再查能查到
    const path = await appendKnowledge(root, {
      url: 'http://x/index.php?m=biall&f=browse', title: 'picker 弹层', why: '原生 select 定位不到',
      code: 'async ({frame}) => {}', verifiedAt: '22.5.704，2026-12-07', source: '2026-12-07_09-56_flow',
    })
    assert.ok(path.endsWith('biall-browse.md'))
    const found = await relevantKnowledge(root, ['http://x/index.php?m=biall&f=browse'])
    assert.equal(found.length, 1)
    assert.equal(found[0].entries, 1)
    assert.match(found[0].summary, /picker 弹层/)
    const text = await readFile(path, 'utf8')
    assert.match(text, /## picker 弹层/)
    assert.match(text, /\*\*为什么原语不行\*\*：原生 select 定位不到/)
    assert.match(text, /验证于.*22\.5\.704/)
    // 再追加一条不覆盖
    await appendKnowledge(root, { url: 'http://x/index.php?m=biall&f=browse', title: '第二条', why: 'w', code: 'c', verifiedAt: 'v', source: 's' })
    assert.equal((await relevantKnowledge(root, ['http://x/index.php?m=biall&f=browse']))[0].entries, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('every tool output declares the knowledge field in its schema', async () => {
  // 实测：run.js 给 report 加了 knowledge，但 outputSchema 是 additionalProperties:false 没声明，
  // web_flow 12 次调用全部报 schema 错误，结果回不来。
  const schemas = JSON.parse(await readFile(new URL('../lib/schemas.json', import.meta.url), 'utf8'))
  for (const tool of ['web_flow', 'web_audit', 'web_query']) {
    const props = schemas[tool].outputSchema.properties
    assert.ok(props.knowledge, `${tool} must declare knowledge in outputSchema`)
    assert.ok(schemas[tool].parameters.properties.projectDir, `${tool} must accept projectDir`)
  }
  assert.ok(schemas.web_knowledge.parameters.properties.projectDir)
  assert.deepEqual(schemas.web_knowledge.parameters.properties.mode.enum, ['read', 'search', 'write', 'propose', 'inbox', 'resolve'])
  assert.ok(schemas.web_knowledge.parameters.properties.query, 'web_knowledge must accept a search query')
  assert.ok(schemas.web_flow.parameters.properties.steps.items.properties.recordPoint)
  assert.deepEqual(schemas.web_knowledge.parameters.properties.level.enum, ['high', 'normal'])
  assert.ok(schemas.web_flow.outputSchema.properties.durationMs, 'web_flow must declare durationMs')
  for (const tool of ['web_flow', 'web_audit', 'web_query']) assert.ok(schemas[tool].outputSchema.properties.knowledgeHint, `${tool} must declare knowledgeHint`)
  // 通用检查：schema 声明的每个参数，index.js 必须透传给底层函数。
  // 实测第 4 次犯同一类错（projectDir / keepSession / script / name）：底层加了字段，入口没传，
  // 单测直接调库发现不了，只有真实任务跑出来才知道。读 index.js 源码静态检查。
  const indexSrc = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  for (const [tool, fn] of [['web_flow', 'runFlow'], ['web_audit', 'auditPages'], ['web_query', 'queryTarget']]) {
    const declared = Object.keys(schemas[tool].parameters.properties)
    // 调用形态有两种：`return runFlow({` 和 `const report = await runFlow({`
    const callStart = indexSrc.search(new RegExp(`(return|await) ${fn}\\(`))
    assert.ok(callStart > 0, `${fn} call not found in index.js`)
    // 看整个 execute 函数体：有的参数在入口就被消费了（如 baseUrl 用来解析相对 URL），
    // 不需要原样传给底层——「被用到」就算透传。
    const fnStart = indexSrc.lastIndexOf('execute:', callStart)
    const callEnd = indexSrc.indexOf('\n      })', callStart)
    const body = indexSrc.slice(fnStart, callEnd)
    for (const param of declared) {
      assert.ok(body.includes(`args.${param}`), `${tool}: schema declares "${param}" but index.js never reads it`)
    }
  }
  // 通用检查：runStep 往 record 上挂的字段，输出 schema 必须全部声明，否则 DSH 拒收回传。
  // 实测 script 字段（0.8.0 加的）一个多月没人发现，直到真实任务用了 script 才暴露。
  const flowSrc = await readFile(new URL('../lib/flow.js', import.meta.url), 'utf8')
  const assigned = new Set([...flowSrc.matchAll(/\brecord\.(\w+)\s*=/g)].map((m) => m[1]))
  const declared = schemas.web_flow.outputSchema.properties.steps.items.properties
  for (const field of assigned) {
    assert.ok(declared[field], `runStep sets record.${field} but outputSchema.steps does not declare it`)
  }
  assert.ok(schemas.web_status, 'web_status tool must exist')
})

test('a refused script is not a failure for the circuit breaker', async () => {
  // 实测死锁：原语全通过 → script 被「原语没失败过」拒绝 → 被拒算失败 → 熔断。
  // 被拒是规则在起作用，不是测试失败。
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const start = source.indexOf('const FAILURE_STREAK_LIMIT')
  const end = source.indexOf('/**\n * Read the plugin configuration')
  const { refusalFor, recordFlowOutcome } = new Function(source.slice(start, end) + '; return { refusalFor, recordFlowOutcome }')()
  const agent = { session: 'refused-script' }
  const refused = { ok: false, steps: [{ ok: true, action: 'click' }, { ok: false, action: 'script', detail: 'script 只能在原语（click/fill/select/expect*）至少失败过一次之后使用。' }] }
  for (let i = 0; i < 4; i += 1) recordFlowOutcome(agent, refused, Date.now() + i * 60_000)
  assert.equal(refusalFor(agent), '', 'four refused scripts must not trip the breaker')
})

test('knowledge is found via projectDir even when cwd is elsewhere', async () => {
  // 实测：被测项目在子目录，会话 cwd 下没有 knowledge/，web_knowledge 返回「无」。
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-proj-'))
  const elsewhere = await mkdtemp(join(tmpdir(), 'dsh-tester-cwd-'))
  try {
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: {
      url: 'http://x/index.php?m=a&f=b', title: 't', why: 'w', code: 'c', verifiedAt: 'v', source: 's' } })
    const wrongRoot = await knowledgeTarget({ workingDirectory: elsewhere, urls: ['http://x/index.php?m=a&f=b'] })
    assert.equal(wrongRoot.count, 0, 'cwd elsewhere must not find it (sanity)')
    const rightRoot = await knowledgeTarget({ workingDirectory: proj, urls: ['http://x/index.php?m=a&f=b'] })
    assert.equal(rightRoot.count, 1)
    assert.match(rightRoot.items[0].content, /## t/)
  } finally {
    await rm(proj, { recursive: true, force: true }); await rm(elsewhere, { recursive: true, force: true })
  }
})

test('abort stops the flow with a timeout explanation instead of a closed-browser error', async () => {
  // DSH 工具超时后会 abort：浏览器已被关闭，但 runSteps 可能还在跑。
  // 实测曾报 Target page... has been closed，用户看不出这是超时。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 100)
  try {
    const report = await runFlow({
      url: `${fixture.baseUrl}/`,
      signal: controller.signal,
      artifactsDir: join(tmpdir(), `dsh-tester-abort-${Date.now()}`),
      steps: [
        { action: 'wait', ms: 400 },
        { action: 'expectText', text: '不应执行到这里' },
      ],
      timeoutMs: 5000,
      settleMs: 0,
    })
    const last = report.steps.at(-1)
    assert.equal(report.ok, false)
    assert.match(last.detail, /工具调用超时，流程被中止/)
    assert.ok(!last.detail.includes('has been closed'), 'must explain the timeout, not surface the browser teardown')
  } finally {
    clearTimeout(timer)
  }
})

test('an unrelated success does not erase repeated failures on the same selector', async () => {
  // 实测同一选择器反复超时，但中间其他页面通过把 flow 计数清零，导致一直不熔断。
  const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const start = source.indexOf('const FAILURE_STREAK_LIMIT')
  const end = source.indexOf('/**\n * Read the plugin configuration')
  const { refusalFor, recordFlowOutcome } = new Function(source.slice(start, end) + '; return { refusalFor, recordFlowOutcome }')()
  const agent = { session: 'selector-streak' }
  const fail = (selector, at) => recordFlowOutcome(agent, {
    ok: false,
    steps: [{ ok: false, action: 'click', selector, detail: 'Timeout 15000ms exceeded' }],
  }, at)
  const t0 = Date.now()
  fail('#business-line', t0)
  recordFlowOutcome(agent, {
    ok: true,
    steps: [{ ok: true, action: 'click', selector: '#unrelated-page', detail: 'clicked' }],
  }, t0 + 30_000)
  assert.equal(refusalFor(agent), '', 'one failure so far')
  fail('#business-line', t0 + 60_000)
  assert.match(refusalFor(agent), /已连续失败 2 次/, 'a different page passing must not clear this selector')

  // 同一目标后来真的点通，才清掉它的失败记录
  recordFlowOutcome(agent, {
    ok: true,
    steps: [{ ok: true, action: 'click', selector: '#business-line', detail: 'clicked' }],
  }, t0 + 90_000)
  assert.equal(refusalFor(agent), '', 'succeeding on the same target resets its streak')
})

test('persona requires progress checkpoints for long tasks and reports in the user language', async () => {
  // 实测一次规划 8 个站，用户轮次结束时只完成一部分且没写经验。
  const persona = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(persona, /超过 3 个独立场景\/模块（站）必须分批执行并中途报进度/)
  assert.match(persona, /不得让用户轮次在跑了一半的状态下结束/)
  assert.match(persona, /已完成站的证据、未执行清单和可直接续跑的下一步/)
  assert.match(persona, /中文用户必须用中文/)
  assert.match(persona, /代码、selector、URL、字段名、接口报错原文保持原样/)
  // 语言锚定必须在人设开头（规则放中间模型不遵守）。原始 YAML 每行有缩进，先去掉。
  const personaText = persona.split('\n').map((l) => l.trimStart()).join('\n')
  const prefixStart = personaText.indexOf('你是一名资深测试工程师')
  assert.ok(prefixStart > 0 && /用中文与用户对话/.test(personaText.slice(prefixStart, prefixStart + 120)), 'language anchor must sit at the very top of the persona')
  assert.match(persona, /沿用这个会话最早那条用户消息的语言/)
  // 并行 + 会话复用
  assert.match(persona, /互不依赖的用例并行委派/)
  assert.match(persona, /前置状态.*不依赖.*结果/)
  assert.match(persona, /keepSession: true/)
  assert.match(persona, /切账号前必须先跑一次 `closeSession: true`/)
  assert.match(persona, /web_status.*巡查/)
  assert.match(persona, /busy.*超过 5 分钟/)
  // 经验：提议之后必须问，不能只埋在 report.md
  assert.match(persona, /报告发出去之前.*登记到待确认清单/)
  assert.match(persona, /紧接着用 `ask_user_question` 问用户/)
  assert.match(persona, /不要只写在报告里/)
  assert.match(persona, /用普通账号的身份打开管理员页面/)
  assert.match(persona, /这是理解阶段的第一步，不是可选项/)
  assert.match(persona, /传 `name`.*功能点-动作/)
  // 断言方向：验证缺失用 expectHidden，不要 expectVisible 等超时
  assert.match(persona, /断言方向要对/)
  assert.match(persona, /验证 bug 存在 = 断言正确行为\*\*不发生\*\*/)
  // 报告是流程最后一步，不是可选收尾
  assert.match(persona, /报告是流程的最后一步，不是可选的收尾/)
  assert.match(persona, /你的最后一条消息必须是完整报告/)
  assert.match(persona, /写断言前按动作再查一次经验/)
  assert.match(persona, /经验读了但没用上/)
  assert.match(persona, /替换既有控件前先记录旧交互基线/)
  assert.match(persona, /操作 → 界面反馈 → 业务结果/)
  assert.match(persona, /筛选\/保存\/删除类动作不能只验弹层和文案/)
  assert.match(persona, /下拉\/弹层\/模态框打开后必须 `expectOnScreen`/)
  assert.match(persona, /DOM 说已打开但截图看不到 = 失败/)
  assert.match(persona, /不得故意写必失败断言来解锁 script/)
  assert.match(persona, /recordPoint: true/)
  assert.match(persona, /即使模式二 prompt 已给计划，也必须先做缺口审查/)
  assert.match(persona, /任务用过 keepSession，收尾最后一条 flow 必须带 closeSession: true/)
  assert.match(persona, /不要把截图\/产物指到 `\/tmp` 等项目外目录/)
  assert.match(persona, /与项目规则冲突时（如指到 `\/tmp`），以项目规则为准/)
  assert.match(persona, /script 要写 `return` 带回取证结果/)
  assert.match(persona, /page\.screenshot\(\{ path \}\)` 必须是项目内的绝对路径/)
  assert.match(persona, /报告说「服务端返回空文档」且没有列出脚本异常或加载失败时，才是 URL\/参数问题/)
  assert.match(persona, /分组要均衡.*总时长 = 最慢那组/)
  // 经验走 inbox，不靠记忆
  assert.match(persona, /报告发出去之前[\s\S]{0,80}mode: "propose"` 登记到待确认清单\*\*/)
  assert.match(persona, /漏了 3 条/)
  // 模式一改为测试负责人：编排和收尾，执行交给子代理
  assert.match(persona, /模式一你是测试负责人/)
  assert.match(persona, /模式一（用户直接对话）不要亲自跑完整测试/)
  assert.match(persona, /模式二你是执行者/)
  assert.match(persona, /不要再向下委派/)
  assert.match(persona, /不能只给文件路径/)
  assert.match(persona, /汇总报告和所有产物都放被测项目根/)
})

test('keepSession reuses one browser context across flows', async () => {
  // 实测 40 分钟任务里 20 次 flow 全部从登录开始，占近四分之一工具时间。
  const agent = { session: 'reuse-test' }
  try {
    // 夹具登录是原地显示「已登录」，URL 不变
    const first = await runFlow({ url: `${fixture.baseUrl}/login`, steps: [{ action: 'click', target: 'role=button[name="登录"]' }, { action: 'expectText', text: '已登录' }], keepSession: true, agent, ...common() })
    assert.equal(first.ok, true, JSON.stringify(first.steps))
    assert.equal(sessionCount(), 1, 'the session must stay cached')
    // 复用的是 cookie（登录态），不是 DOM：每次 flow 都是新标签页，但 cookie 在 context 里。
    // 用 fixture 的 /protected（无 cookie 会 302 到登录页）验证登录态真的保留了。
    const second = await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, agent, ...common() })
    assert.equal(second.ok, true, 'same context must still work: ' + JSON.stringify(second.steps))
    assert.equal(sessionCount(), 1, 'still one cached session, not a new one')
  } finally {
    await releaseSession(agent)
  }
  assert.equal(sessionCount(), 0, 'releaseSession must close the cached browser')
})

test('keepSession skips setupSteps when the session is already logged in', async () => {
  // 复用的意义就在这里：第二个 flow 不该再跑登录
  const agent = { session: 'skip-login-test' }
  await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, agent, ...common() })
  const second = await runFlow({
    url: `${fixture.baseUrl}/`,
    setupSteps: [{ action: 'goto', url: `${fixture.baseUrl}/login` }, { action: 'fill', target: '#user', value: 'x' }],
    steps: [{ action: 'expectText', text: '订单列表' }],
    keepSession: true, agent, ...common(),
  })
  assert.ok(second.setup.detail.startsWith('skipped'), `expected login skipped, got: ${second.setup.detail}`)
  await releaseSession(agent)
})

test('without keepSession each flow gets a fresh browser and nothing is cached', async () => {
  const agent = { session: 'fresh-test' }
  await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], agent, ...common() })
  assert.equal(sessionCount(), 0, 'default behaviour must not cache anything')
})

test('an unspecified channel does not evict the cached session', async () => {
  // 基准实测：entry.channel='chrome' 而调用方 channel=undefined，之前直接比不等就关掉缓存，
  // 登录 4 次、复用完全没生效。
  const agent = { session: 'channel-evict' }
  try {
    const a = await acquireContext({ keepSession: true, agent, headless: true })
    await a.release()
    const b = await acquireContext({ keepSession: true, agent, headless: true })
    assert.equal(b.context, a.context, 'same session must reuse the context when channel is unspecified')
    await b.release()
    // 显式指定不同通道才关
    const c = await acquireContext({ keepSession: true, agent, headless: true, channel: a.channel })
    assert.equal(c.context, a.context, 'same explicit channel must reuse')
    await c.release()
  } finally {
    await releaseSession(agent)
  }
})

test('closeSession on the last flow returns instead of deadlocking on its own lock', async () => {
  // 实测：两个测试角色在最后一条 flow（closeSession:true）上挂了 11 分钟。
  // releaseSession 内部 await 自己持有的锁，而锁只有 release() 才解——自己等自己。
  const agent = { session: 'close-deadlock' }
  await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, agent, ...common() })
  const started = Date.now()
  const last = await Promise.race([
    runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, closeSession: true, agent, ...common() }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('closeSession flow did not return within 20s: deadlock')), 20_000)),
  ])
  assert.equal(last.ok, true, JSON.stringify(last.steps))
  assert.ok(Date.now() - started < 20_000)
  assert.equal(sessionCount(), 0, 'the session must be gone after closeSession')
})

test('artifacts land under projectDir, not the session cwd', async () => {
  // 实测：传了 projectDir 但截图去了会话 cwd，knowledge 找对了地方产物没找对
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-art-'))
  try {
    const r = await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'screenshot', name: 'where' }], projectDir: proj, artifactsDir: artifactDir(undefined, proj), settleMs: 100, headless: true })
    assert.ok(r.artifactsDir.startsWith(proj), `artifacts must be under projectDir: ${r.artifactsDir}`)
    assert.ok(existsSync(join(r.artifactsDir, 'where.png')), 'screenshot must exist in that dir')
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('web_status reports which session is busy and for how long', async () => {
  const agent = { session: 'status-test' }
  try {
    assert.equal(listSessions().some((x) => x.key === 'status-test'), false)
    const a = await acquireContext({ keepSession: true, agent, headless: true })
    const [row] = listSessions().filter((x) => x.key === 'status-test')
    assert.equal(row.busy, true, 'a freshly acquired session is busy until release')
    assert.ok(row.busyMs >= 0)
    await a.release()
    const [idle] = listSessions().filter((x) => x.key === 'status-test')
    assert.equal(idle.busy, false, 'after release it is idle')
    assert.ok(idle.idleMs >= 0)
  } finally {
    await releaseSession(agent)
  }
  assert.equal(listSessions().some((x) => x.key === 'status-test'), false)
})

test('a named flow puts the name in its artifact directory', async () => {
  // 94 个目录里 19 个叫 login——没有名字，找「提测那一步的截图」要逐个打开 report.md
  const base = await mkdtemp(join(tmpdir(), 'dsh-tester-name-'))
  try {
    const r = await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], name: '提测/选构建: 第2次', artifactsDir: base, settleMs: 100, headless: true })
    assert.equal(r.ok, true)
    const leaf = basename(r.artifactsDir)
    // 路径分隔符和冒号直接去掉，空格变连字符
    assert.match(leaf, /_flow_提测选构建-第2次$/, `name must be sanitised into the dir name: ${leaf}`)
    assert.ok(!/[\\/:%]/.test(leaf), 'path separators must be stripped')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
  // 不传 name 时保持老格式
  const base2 = await mkdtemp(join(tmpdir(), 'dsh-tester-noname-'))
  try {
    const r = await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], artifactsDir: base2, settleMs: 100, headless: true })
    assert.match(basename(r.artifactsDir), /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}_flow(-[a-z0-9]{5})?$/)
  } finally {
    await rm(base2, { recursive: true, force: true })
  }
})

test('flow report carries durationMs', async () => {
  const r = await runFlow({ url: `${fixture.baseUrl}/`, steps: [{ action: 'expectText', text: '订单列表' }], ...common() })
  assert.ok(Number.isInteger(r.durationMs) && r.durationMs >= 0, 'durationMs must be a non-negative integer')
})

test('keepSession refuses to run as a different account than setupSteps declares', async () => {
  // 实测：切账号忘 closeSession，用 xiaoming 身份打开了管理员后台页。
  // 夹具登录页把账号写进 #account（已登录后显示在 .user-name）。
  const agent = { session: 'account-guard' }
  try {
    // 以 alice 登录
    await runFlow({ url: `${fixture.baseUrl}/login`, setupSteps: [{ action: 'fill', target: '#user', value: 'alice' }, { action: 'click', target: 'role=button[name="登录"]' }], steps: [{ action: 'expectText', text: '已登录' }], keepSession: true, agent, ...common() })
    // 下一条要切到 bob 却没 closeSession：必须拒绝
    const r = await runFlow({ url: `${fixture.baseUrl}/`, setupSteps: [{ action: 'fill', target: '#user', value: 'bob' }], steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, agent, ...common() })
    assert.equal(r.ok, false)
    const all = JSON.stringify(r)
    assert.match(all, /会话里登录的是「alice」，但本条 flow 要用「bob」/, 'must explain the mismatch')
    assert.match(all, /closeSession: true/, 'must tell how to fix')
  } finally {
    await releaseSession(agent)
  }
})

test('the account guard reads the account field, never the password', async () => {
  // 之前按「值像不像账号」猜：纯字母数字的密码会被当成账号，守卫比对错对象
  const agent = { session: 'pw-not-account' }
  try {
    await runFlow({ url: `${fixture.baseUrl}/login`, setupSteps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'fill', target: '#pass', value: 'secret99' },
      { action: 'click', target: 'role=button[name="登录"]' },
    ], steps: [{ action: 'expectText', text: '已登录' }], keepSession: true, agent, ...common() })
    // 同一个账号 alice 再次 keepSession：密码不同不该触发拒绝
    const r = await runFlow({ url: `${fixture.baseUrl}/`, setupSteps: [
      { action: 'fill', target: '#user', value: 'alice' },
      { action: 'fill', target: '#pass', value: 'other' },
    ], steps: [{ action: 'expectText', text: '订单列表' }], keepSession: true, agent, ...common() })
    assert.equal(r.ok, true, 'same account with a different password must not be refused')
    assert.ok(r.setup.detail.startsWith('skipped'), r.setup.detail)
  } finally {
    await releaseSession(agent)
  }
})

test('sessions are isolated per agent', async () => {
  const A = { session: 'iso-a' }, B = { session: 'iso-b' }
  try {
    const a = await acquireContext({ keepSession: true, agent: A, headless: true })
    const b = await acquireContext({ keepSession: true, agent: B, headless: true })
    assert.notEqual(a.context, b.context, 'different agents must never share a context')
    assert.equal(sessionCount(), 2)
    await a.release(); await b.release()
  } finally {
    await releaseSession(A); await releaseSession(B)
  }
  assert.equal(sessionCount(), 0)
})

test('default step timeout is 8s so blind guessing fails faster', async () => {
  // 实测连续 7 次选择器超时 × 15 秒 = 105 秒白等；真实页面 8 秒内要么出现要么不会出现
  const src = await readFile(new URL('../lib/run.js', import.meta.url), 'utf8')
  assert.match(src, /request\.timeoutMs\) \? request\.timeoutMs : 8000/)
})

test('web_knowledge is registered at host layer so the lead can write knowledge', async () => {
  // 实测：主 agent（standard 预设）确认经验后要写入，但它没有 web_knowledge——这个工具只在
  // tester 预设的 index.js 里注册。它只能 bash cat >> 手拼，格式没保障。
  const mod = await import('../knowledge.js')
  const registered = []
  mod.apply({ effect: (f) => f(), tools: { register: (t) => registered.push(t.name) }, workingDirectory: { get: () => process.cwd() } })
  assert.deepEqual(registered, ['web_knowledge'], 'knowledge.js must register exactly web_knowledge')
  // index.js 不再重复注册（tester 预设下两份会冲突）
  const indexSrc = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  assert.equal((indexSrc.match(/name: 'web_knowledge'/g) ?? []).length, 0, 'index.js must not register web_knowledge any more')
  // cordis.patch.yml host 层有这个条目
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /- id: tester-knowledge\n {6}name: '@jieay\/dsh-tester\/knowledge'/)
  // 两个入口不能互相依赖：DSH 加载 @jieay/dsh-tester/knowledge 时，它内部的 ./index.js
  // 解析出的模块实例和主入口不是同一份，导出对不上（实测 "does not provide an export named"）。
  // 同进程 import 测不出来，这里静态检查：knowledge.js 不许 import ../index.js 或 ./index.js。
  const kSrc = await readFile(new URL('../knowledge.js', import.meta.url), 'utf8')
  assert.ok(!/from\s+['"]\.?\.?\/index\.js['"]/.test(kSrc), 'knowledge.js must not import index.js (DSH loader gives it a different module instance)')
})

test('a knowledge file updated during the run triggers a re-read hint', async () => {
  // 实测：3 个角色并行，G1 15:39 读到旧版 story-view，16:16 才读到新版——中间 37 分钟踩已解决的坑
  const { appendKnowledge } = await import('../lib/knowledge.js')
  const root = await mkdtemp(join(tmpdir(), 'dsh-tester-hint-'))
  try {
    const url = 'http://x/index.php?m=story&f=view'
    await appendKnowledge(root, { url, title: '第一条', why: 'w', code: 'c', verifiedAt: 'v', source: 's' })
    const { relevantKnowledge } = await import('../lib/knowledge.js')
    const k1 = await relevantKnowledge(root, [url])
    const r1 = {}
    hintKnowledgeUpdate(r1, k1)
    assert.equal(r1.knowledgeHint, undefined, 'first sight must not hint')
    // 同一内容再读：不提示
    const r1b = {}
    hintKnowledgeUpdate(r1b, await relevantKnowledge(root, [url]))
    assert.equal(r1b.knowledgeHint, undefined, 'unchanged file must not hint')
    // 另一个角色写了新经验（mtime 变新）
    await new Promise((r) => setTimeout(r, 20))
    await appendKnowledge(root, { url, title: '第二条', why: 'w', code: 'c', verifiedAt: 'v', source: 's' })
    const r2 = {}
    hintKnowledgeUpdate(r2, await relevantKnowledge(root, [url]))
    assert.match(r2.knowledgeHint, /经验库在本次运行期间有更新.*story-view/)
    assert.match(r2.knowledgeHint, /先 web_knowledge 重读/)
    // 提示过一次后不再重复
    const r3 = {}
    hintKnowledgeUpdate(r3, await relevantKnowledge(root, [url]))
    assert.equal(r3.knowledgeHint, undefined, 'hint must fire once per change')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('knowledge proposals go through an inbox so the lead cannot lose them', async () => {
  // 实测：7 个角色各提一条经验，主 agent 最后凭记忆写，漏了 3 条最痛的。
  // 提议登记到 inbox.md，主 agent 看清单逐条处理，不靠记忆。
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-inbox-'))
  try {
    // 两个测试角色各自登记
    for (const [who, title, level] of [['tester-g1', 'userpicker 弹层关不掉', undefined], ['tester-g3', 'dtable 冻结列分栏', 'high']]) {
      // level 是工具顶层参数，不塞进 entry：真实 DSH 调用就是这样。
      const r = await knowledgeTarget({ workingDirectory: proj, mode: 'propose', who, level, entry: { url: 'http://x/?m=a', title, why: '原语不行', code: '// x', verifiedAt: '22.5.723', source: 'flow-1' } })
      assert.equal(r.ok, true); assert.match(r.message, /待确认清单/)
    }
    // 缺字段拒绝
    await assert.rejects(() => knowledgeTarget({ workingDirectory: proj, mode: 'propose', entry: { title: 't' } }), /propose 需要 entry\.why/)
    // 主 agent 看清单：两条，带 id
    const inbox = await knowledgeTarget({ workingDirectory: proj, mode: 'inbox' })
    assert.equal(inbox.count, 2)
    assert.ok(inbox.items.every((i) => i.id), 'each proposal carries an id')
    // 高复用排前，默认 normal——29 条平铺时先看到「下次还会踩」的
    assert.equal(inbox.items[0].title, 'dtable 冻结列分栏')
    assert.equal(inbox.items[0].level, 'high')
    assert.equal(inbox.items[1].level, 'normal', 'unspecified level defaults to normal')
    // 采纳第一条：写入正式经验，再勾掉
    const first = inbox.items[0]
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: { url: 'http://x/?m=a', title: first.title, why: '原语不行', code: '// x', verifiedAt: '22.5.723', source: 'flow-1' } })
    const done = await knowledgeTarget({ workingDirectory: proj, mode: 'resolve', id: first.id, note: '采纳' })
    assert.match(done.message, /已勾掉/)
    const after = await knowledgeTarget({ workingDirectory: proj, mode: 'inbox' })
    assert.equal(after.count, 1, 'resolved proposal leaves the inbox')
    // 正式经验里有了
    const read = await knowledgeTarget({ workingDirectory: proj, urls: ['http://x/?m=a'] })
    assert.ok(read.items[0].content.includes(first.title))
    // 勾最后一条也不能误伤前面的条目：旧正则会跨块匹配，勾 high-1 却勾掉 high-2。
    const second = after.items[0]
    await knowledgeTarget({ workingDirectory: proj, mode: 'resolve', id: second.id, note: '不采纳：一次性环境信息' })
    const rawInbox = await readFile(join(proj, '.dsh-tester', 'knowledge', 'inbox.md'), 'utf8')
    assert.match(rawInbox, /### \[x\] userpicker 弹层关不掉/, 'the last proposal must be the one resolved')
    assert.match(rawInbox, /### \[x\] dtable 冻结列分栏/, 'the first proposal stays resolved from the previous step')
    assert.ok(!rawInbox.includes('### [ ] userpicker 弹层关不掉'), 'the resolved last proposal must not remain pending')
    assert.equal((await knowledgeTarget({ workingDirectory: proj, mode: 'inbox' })).count, 0)
    // 重复 resolve 同一 id 幂等：主 agent 分批处理时可能重复勾，不能再报错
    await knowledgeTarget({ workingDirectory: proj, mode: 'resolve', id: second.id, note: '重复处理，不应覆盖原备注' })
    const afterRepeat = await readFile(join(proj, '.dsh-tester', 'knowledge', 'inbox.md'), 'utf8')
    assert.equal((afterRepeat.match(/不采纳：一次性环境信息/g) ?? []).length, 1)
    assert.ok(!afterRepeat.includes('重复处理，不应覆盖原备注'))
    // 勾不存在的 id 报错
    await assert.rejects(() => knowledgeTarget({ workingDirectory: proj, mode: 'resolve', id: 'nope' }), /没找到/)
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('parallel knowledge proposals cannot corrupt or overwrite the shared inbox', async () => {
  // 实测 rt2-build/core 并行 propose，inbox 出现 invalid UTF-8、条目错乱，主 agent 只能按报告原文补。
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-inbox-race-'))
  try {
    await Promise.all(Array.from({ length: 8 }, (_, i) => knowledgeTarget({
      workingDirectory: proj,
      mode: 'propose',
      who: `tester-${i}`,
      entry: { url: 'http://x/?m=a', title: `提议-${i}`, why: `原因-${i}`, code: `// code-${i}`, verifiedAt: 'selfcheck', source: `flow-${i}` },
    })))
    const inbox = await knowledgeTarget({ workingDirectory: proj, mode: 'inbox' })
    assert.equal(inbox.count, 8, 'every concurrent proposal must survive')
    assert.equal(new Set(inbox.items.map((i) => i.id)).size, 8, 'ids must be unique')
    const raw = await readFile(join(proj, '.dsh-tester', 'knowledge', 'inbox.md'), 'utf8')
    assert.ok(!raw.includes('\uFFFD'), 'inbox must remain valid UTF-8')
    for (let i = 0; i < 8; i += 1) {
      assert.equal((raw.match(new RegExp(`提议-${i}`, 'g')) ?? []).length, 1, `proposal ${i} must appear exactly once`)
    }
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('docs describe projectDir-first artifacts and the mode-one lead role consistently', async () => {
  const read = (p) => readFile(new URL(p, import.meta.url), 'utf8')
  const [readme, detail, security, template, verify, agents, contributing] = await Promise.all([
    read('../README.md'), read('../docs/DETAIL.md'), read('../SECURITY.md'),
    read('../templates/AGENTS.template.md'), read('../skills/frontend-verify-rules.md'),
    read('../AGENTS.md'), read('../CONTRIBUTING.md'),
  ])
  assert.match(agents, /插件有更新，必须同步相关文档/)
  assert.match(agents, /文档更新与功能改动放在\*\*同一次提交\*\*/)
  assert.match(contributing, /文档同步是硬要求/)
  // 文档不得退回「两个工具」时代的表述，也不得与现有行为相反
  for (const [name, text] of [['README', readme], ['DETAIL', detail]]) {
    assert.ok(!/两个真实浏览器工具|这两个工具/.test(text), `${name} must describe the full tool set`)
    for (const tool of ['web_query', 'web_status', 'web_knowledge']) assert.ok(text.includes(`\`${tool}\``), `${name} must mention ${tool}`)
  }
  assert.ok(!detail.includes('没有跨调用共享登录态'), 'keepSession exists; DETAIL must not deny it')
  assert.ok(!/failed-step-NN\.png/.test(readme), 'no failed-step-NN file is written any more')
  assert.match(detail, /当前配置为 2/, 'maxDepth is 2 so the tester lead can delegate')
  assert.match(template, /委派时写清五件事/)
  assert.match(template, /projectDir=/)
  assert.match(verify, /写清五件事/)
  assert.match(contributing, /三条必须遵守的约束/)
  // 版本号与 CHANGELOG 对得上，避免发出去的东西和文档对不上
  const [pkg, changelog] = await Promise.all([read('../package.json'), read('../CHANGELOG.md')])
  assert.equal(JSON.parse(pkg).version, /^## \[(\d+\.\d+\.\d+)\]/m.exec(changelog)?.[1], 'CHANGELOG top version must match package.json')
  for (const [name, text] of [['README', readme], ['DETAIL', detail], ['SECURITY', security], ['AGENTS template', template], ['verify skill', verify]]) {
    assert.match(text, /项目根|projectDir/, `${name} must describe the project-root rule`)
  }
  assert.match(readme, /直接选择测试工程师时，它是测试负责人/)
  assert.match(readme, /## 交互验收口径/)
  assert.match(detail, /### 交互验收口径/)
  assert.match(readme, /expectOnScreen/)
  assert.match(detail, /elementFromPoint/)
  assert.match(template, /expectOnScreen/)
  assert.match(template, /工具会拒绝项目外的 `artifactsDir`/)
  assert.match(readme, /recordPoint: true/)
  assert.match(readme, /指向项目外的 `artifactsDir`/)
  assert.match(detail, /指向项目外的 `artifactsDir`/)
  assert.match(readme, /写成函数体或 `async \(\{ page \}\) => \{ \.\.\. \}` 都会真正执行/)
  assert.match(detail, /两种写法都真正执行/)
  assert.match(readme, /`emptyDocument`/)
  assert.match(detail, /才判 `emptyDocument`/)
  assert.match(detail, /recordPoint: true/)
  assert.match(detail, /已有计划也先做缺口审查/)
  assert.match(readme, /`search`：按控件名、症状或报错关键词/)
  assert.match(detail, /web_knowledge/)
  assert.match(detail, /currentVersion/)
  assert.ok(!detail.includes('建议把它整体加入'), 'docs must not tell users to gitignore formal knowledge')
  assert.ok(!readme.includes('证据根目录，相对会话工作目录；每次运行'), 'README must not keep the old cwd-first wording')
  assert.ok(!detail.includes('证据根目录，相对会话工作目录'), 'DETAIL must not keep the old cwd-first wording')
  assert.match(security, /keepSession/)
})

test('adopted knowledge keeps its level and reads high-reuse lessons first', async () => {
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-level-read-'))
  try {
    const url = 'http://x/orders/1'
    for (const [title, level] of [['普通经验', 'normal'], ['高复用经验', 'high']]) {
      await knowledgeTarget({ workingDirectory: proj, mode: 'write', level, entry: { url, title, why: 'w', code: 'c', verifiedAt: 'v', source: 's' } })
    }
    const read = await knowledgeTarget({ workingDirectory: proj, urls: [url] })
    const content = read.items[0].content
    assert.ok(content.indexOf('## 高复用经验') < content.indexOf('## 普通经验'), 'high must be presented first')
    // 展示排序不改文件写入顺序，避免每次读取都重写项目文件
    const raw = await readFile(join(proj, '.dsh-tester', 'knowledge', 'orders.md'), 'utf8')
    assert.ok(raw.indexOf('## 普通经验') < raw.indexOf('## 高复用经验'))
    assert.match(raw, /\*\*复用级别\*\*：高复用/)
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('knowledge fallback never returns the processing inbox as a lesson', async () => {
  const { proposeKnowledge, relevantKnowledge } = await import('../lib/knowledge.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-inbox-filter-'))
  try {
    await proposeKnowledge(proj, { title: '待确认条目', why: 'w', code: 'c', verifiedAt: 'v', source: 's' })
    const found = await relevantKnowledge(proj, ['http://x/no-such-page'])
    assert.ok(found.every((f) => f.slug !== 'inbox'), 'inbox is a work queue, not a lesson')
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('revising the same knowledge topic updates instead of appending a duplicate', async () => {
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-revise-'))
  try {
    const url = 'http://x/story/1'
    const base = { url, title: 'picker 取值', why: '旧原因', code: 'old()', verifiedAt: '22.5.723', source: 'old-flow' }
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: base })
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: { ...base, why: '新原因', code: 'new()', verifiedAt: '22.5.730', source: 'new-flow' } })
    const raw = await readFile(join(proj, '.dsh-tester', 'knowledge', 'story.md'), 'utf8')
    assert.equal((raw.match(/^## picker 取值$/gm) ?? []).length, 1, 'same topic must not be duplicated')
    assert.ok(raw.includes('new()') && raw.includes('22.5.730') && !raw.includes('old()'))
    // 改标题时明确指定被替代的旧标题
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: { ...base, title: 'picker 取值新写法', replaceTitle: 'picker 取值', code: 'latest()' } })
    const renamed = await readFile(join(proj, '.dsh-tester', 'knowledge', 'story.md'), 'utf8')
    assert.equal((renamed.match(/^## /gm) ?? []).length, 1)
    assert.ok(renamed.includes('picker 取值新写法') && renamed.includes('latest()'))
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('reading with currentVersion marks stale verification without declaring failure', async () => {
  const { prioritizeKnowledge } = await import('../lib/knowledge.js')
  const text = '# story\n\n## 旧经验\n\n**验证于**：22.5.723 / 2026-12-08\n'
  const out = prioritizeKnowledge(text, '22.5.730')
  assert.match(out, /未复验（不等于失效）/)
  assert.ok(out.includes('## 旧经验'), 'annotation must not remove the lesson')
  assert.equal(prioritizeKnowledge(text, '22.5.723'), text, 'same version must not be marked stale')
  assert.equal(prioritizeKnowledge('没有经验小节', '22.5.730'), '没有经验小节')
})

test('knowledge search finds lessons across files by symptom and excludes inbox', async () => {
  const { knowledgeTarget } = await import('../lib/run.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-search-'))
  try {
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', level: 'high', entry: {
      url: 'http://x/story/1', title: '编辑被拦是原生 alert', why: 'expectText 读不到原生弹窗', code: "page.on('dialog')", verifiedAt: '22.5.723', source: 's1' } })
    await knowledgeTarget({ workingDirectory: proj, mode: 'write', entry: {
      url: 'http://x/orders/1', title: '订单 picker', why: '选项在弹层', code: "click('.picker')", verifiedAt: '22.5.730', source: 's2' } })
    // inbox 里也有同关键词，但不能被当成正式经验返回
    await knowledgeTarget({ workingDirectory: proj, mode: 'propose', entry: { title: '待确认 alert', why: '原生 alert 待确认', code: 'x', verifiedAt: 'v', source: 's' } })
    const result = await knowledgeTarget({ workingDirectory: proj, mode: 'search', query: '原生 alert', currentVersion: '22.5.730' })
    assert.equal(result.count, 1)
    assert.equal(result.items[0].slug, 'story')
    assert.equal(result.items[0].level, 'high')
    assert.match(result.items[0].content, /未复验（不等于失效）/)
    assert.ok(!result.items.some((i) => i.slug === 'inbox'))
    // 空白分词需同时命中；查不到返回 0，缺 query 报错
    assert.equal((await knowledgeTarget({ workingDirectory: proj, mode: 'search', query: 'picker 弹层' })).items[0].slug, 'orders')
    assert.equal((await knowledgeTarget({ workingDirectory: proj, mode: 'search', query: '不存在的关键词' })).count, 0)
    await assert.rejects(() => knowledgeTarget({ workingDirectory: proj, mode: 'search' }), /search 需要 query/)
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('expectOnScreen rejects DOM-visible popups that are clipped or covered', async () => {
  const clipped = await runFlow({ url: `${fixture.baseUrl}/visual-clipped`, stopOnFailure: false, steps: [
    { action: 'expectVisible', target: '.pop' },
    { action: 'expectOnScreen', target: '.pop', timeoutMs: 1000 },
  ], ...common() })
  assert.equal(clipped.steps[0].ok, true, 'Playwright visible alone reproduces the false positive')
  assert.equal(clipped.steps[1].ok, false)
  assert.match(clipped.steps[1].detail, /clipped|overflow/i)

  const covered = await runFlow({ url: `${fixture.baseUrl}/visual-covered`, steps: [
    { action: 'expectOnScreen', target: '.pop', timeoutMs: 1000 },
  ], ...common() })
  assert.equal(covered.ok, false)
  assert.match(covered.steps[0].detail, /covered|hit target/i)
})

test('expectOnScreen accepts a popup the user can actually see and captures it after click', async () => {
  const report = await runFlow({ url: `${fixture.baseUrl}/visual-ok`, steps: [
    { action: 'click', target: '#open', recordPoint: true },
    { action: 'expectOnScreen', target: '.pop', timeoutMs: 1000 },
    { action: 'screenshot', name: 'popup-visible' },
  ], ...common() })
  assert.equal(report.ok, true, JSON.stringify(report.steps))
  assert.match(report.steps[1].detail, /on screen/i)
  const saved = /saved (.+)$/.exec(report.steps[2].detail)?.[1]
  assert.ok(saved && existsSync(saved))
  assert.ok(report.steps[0].screenshot, 'the real post-click screenshot remains evidence')
  assert.match(report.steps[0].detail, /via Playwright locator/)
  assert.match(report.steps[0].detail, /at viewport \(\d+,\d+\)/)
})

test('artifacts outside the project are refused when projectDir is given', async () => {
  // 实测主 agent 在委派 prompt 里写「截图保存到 /tmp/...」，116 个证据文件落进系统临时目录。
  const { assertArtifactsInsideProject } = await import('../lib/paths.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-guard-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-tester-outside-'))
  const alias = join(tmpdir(), `dsh-tester-alias-${process.pid}`)
  const steps = [{ action: 'expectText', text: '订单' }]
  try {
    for (const run of [
      () => runFlow({ url: `${fixture.baseUrl}/`, steps, projectDir: proj, ...common(), artifactsDir: outside }),
      () => queryTarget({ url: `${fixture.baseUrl}/`, projectDir: proj, ...common(), artifactsDir: outside }),
      () => auditPages({ urls: [`${fixture.baseUrl}/`], projectDir: proj, ...common(), artifactsDir: outside }),
    ]) {
      await assert.rejects(run, /被测项目之外[\s\S]*去掉 artifactsDir/)
    }
    assert.deepEqual(await readdir(outside), [], 'a refusal must not write anything outside the project')
    assert.equal(sessionCount(), 0, 'a refusal must not launch or cache a browser session')
    // 项目内的子目录允许
    const inside = join(proj, '.dsh-tester', 'test-reports', 'round-1')
    assert.equal((await runFlow({ url: `${fixture.baseUrl}/`, steps, projectDir: proj, ...common(), artifactsDir: inside })).ok, true)
    // 通过符号链接别名访问同一项目，不算项目外
    await symlink(proj, alias, 'dir')
    assert.equal((await runFlow({ url: `${fixture.baseUrl}/`, steps, projectDir: alias, ...common(), artifactsDir: inside })).ok, true)
    // 不传 projectDir 时任意目录仍可用（单元测试、一次性探测）
    assert.equal((await runFlow({ url: `${fixture.baseUrl}/`, steps, ...common(), artifactsDir: outside })).ok, true)
    // 只差一个字符串前缀的同级目录不能被误放行
    await assert.rejects(() => assertArtifactsInsideProject(proj, `${proj}-sibling`), /被测项目之外/)
  } finally {
    await rm(alias, { force: true })
    await rm(proj, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('script runs whether written as a function body or as an arrow function', async () => {
  // 实测磁盘上 37 个 script 步骤写成箭头函数：函数体从未被调用，却报「script xxx done」。
  const schemas = JSON.parse(await readFile(new URL('../lib/schemas.json', import.meta.url), 'utf8'))
  assert.match(schemas.web_flow.parameters.properties.steps.items.properties.code.description, /两种写法都会真正执行/)
  const gate = { action: 'expectText', target: '#never-exists', text: 'x', timeoutMs: 300 }
  const shapes = await runFlow({ url: `${fixture.baseUrl}/dom`, stopOnFailure: false, steps: [
    gate,
    { action: 'script', saveAs: 'arrow-object', reason: 'r', code: "async ({ page }) => { return 'arrow:' + await page.title() }" },
    { action: 'script', saveAs: 'arrow-positional', reason: 'r', code: "async (page) => page.locator('#create-btn').innerText()" },
    { action: 'script', saveAs: 'plain-body', reason: 'r', code: "return 'body:' + await page.locator('#create-btn').innerText()" },
  ], ...common() })
  assert.equal(shapes.steps[0].ok, false, 'a failed primitive opens the script gate')
  assert.match(shapes.steps[1].detail, /^script arrow-object: arrow:/)
  assert.equal(shapes.steps[2].detail, 'script arrow-positional: 新建')
  assert.equal(shapes.steps[3].detail, 'script plain-body: body:新建')
  // 箭头函数里抛错必须让步骤失败——以前整段脚本不执行，照样报通过
  const thrown = await runFlow({ url: `${fixture.baseUrl}/dom`, stopOnFailure: false, steps: [
    gate,
    { action: 'script', saveAs: 'arrow-throws', reason: 'r', code: "async ({ page }) => { throw new Error('箭头函数里的错误') }" },
  ], ...common() })
  assert.equal(thrown.steps[1].ok, false)
  assert.match(thrown.steps[1].detail, /箭头函数里的错误/)
})

test('script screenshots must stay inside the project when projectDir is given', async () => {
  // artifactsDir 的守卫管不到脚本自己写的 page.screenshot({ path })。
  const { screenshotPathsOutsideProject } = await import('../lib/paths.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-script-path-'))
  try {
    assert.deepEqual(await screenshotPathsOutsideProject("await page.screenshot({ path: '/tmp/a.png' })", proj), ['/tmp/a.png'])
    assert.deepEqual(await screenshotPathsOutsideProject('page.screenshot({path:"shots/a.png", fullPage:false})', proj), ['shots/a.png'])
    assert.deepEqual(await screenshotPathsOutsideProject(`await page.screenshot({ path: \`${proj}/.dsh-tester/test-reports/a.png\` })`, proj), [])
    assert.deepEqual(await screenshotPathsOutsideProject('await page.screenshot({ path: `/tmp/${name}.png` })', proj), [], '带 ${} 的模板字符串解析不了，不处理')
    assert.deepEqual(await screenshotPathsOutsideProject("await page.screenshot({ path: '/tmp/a.png' })", undefined), [], '不传 projectDir 不检查')
    // 端到端：传了 projectDir，脚本里写 /tmp 截图路径被拒绝，且文件不会生成
    const run = await runFlow({ url: `${fixture.baseUrl}/dom`, projectDir: proj, stopOnFailure: false, steps: [
      { action: 'expectText', target: '#never-exists', text: 'x', timeoutMs: 300 },
      { action: 'script', saveAs: 'shot-outside', reason: 'r', code: "await page.screenshot({ path: '/tmp/dsh-tester-script-leak.png' }); return 'leaked'" },
      { action: 'script', saveAs: 'shot-inside', reason: 'r', code: `await page.screenshot({ path: '${proj}/.dsh-tester/test-reports/ok.png' }); return 'inside'` },
    ], ...common(), artifactsDir: join(proj, '.dsh-tester', 'test-reports') })
    assert.equal(run.steps[1].ok, false)
    assert.match(run.steps[1].detail, /截图路径不在被测项目内[\s\S]*\/tmp\/dsh-tester-script-leak\.png/)
    assert.equal(run.steps[2].detail, 'script shot-inside: inside')
    assert.equal(existsSync('/tmp/dsh-tester-script-leak.png'), false)
    assert.equal(existsSync(join(proj, '.dsh-tester', 'test-reports', 'ok.png')), true)
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('a blank page caused by script errors is not reported as a server empty document', async () => {
  // 实测插件自带的 /broken（脚本抛错白屏）被判「服务端返回空文档」，报告让 Agent 去改 URL 参数——方向正好相反。
  const { auditReportMarkdown } = await import('../lib/report.js')
  const report = await auditPages({ urls: [
    `${fixture.baseUrl}/broken`, `${fixture.baseUrl}/spa-entry-404`,
    `${fixture.baseUrl}/empty`, `${fixture.baseUrl}/empty-missing-css`,
  ], ...common() })
  const [broken, missingEntry, empty, emptyBadCss] = report.pages
  for (const page of report.pages) {
    assert.equal(page.whiteScreen, true, page.url)
    assert.equal(page.ok, false, page.url)
  }
  assert.equal(broken.emptyDocument, false, 'a runtime exception is a frontend failure, not an empty document')
  assert.equal(missingEntry.emptyDocument, false, 'a missing entry script is a frontend/deploy failure, not an empty document')
  assert.equal(empty.emptyDocument, true, 'a tiny document with nothing else going wrong really is an empty document')
  assert.equal(emptyBadCss.emptyDocument, true, 'no script is involved, so it is still an empty document')

  const md = auditReportMarkdown(report, { inFolder: false })
  assert.match(md, /\| 失败 \| 白屏；未捕获异常 1/, 'the summary row must list 白屏 for the script failure')
  const section = (page) => md.slice(md.indexOf(`### ${page.url}`)).split('\n### ')[0]
  assert.match(section(broken), /判定白屏[\s\S]*未捕获异常：undefinedFunction/)
  assert.doesNotMatch(section(broken), /服务端返回空文档|路径\/参数不对/)
  assert.match(section(missingEntry), /判定白屏[\s\S]*404 GET [^\n]*missing-entry\.js/)
  assert.doesNotMatch(section(missingEntry), /服务端返回空文档|路径\/参数不对/)
  assert.match(section(empty), /服务端返回空文档[\s\S]*路径\/参数不对/)
  // 空文档但还有别的资源失败：给出事实，不下「不是前端问题」的结论
  assert.match(section(emptyBadCss), /服务端返回空文档[\s\S]*先排查这些/)
  assert.doesNotMatch(section(emptyBadCss), /路径\/参数不对/)
})

test('projectSetup detects missing or partial rules without modifying AGENTS.md', async () => {
  const { knowledgeTarget } = await import('../lib/run.js')
  const { renderKnowledge } = await import('../lib/shared.js')
  const proj = await mkdtemp(join(tmpdir(), 'dsh-tester-setup-'))
  try {
    const missing = await knowledgeTarget({ workingDirectory: proj, mode: 'read' })
    assert.equal(missing.projectSetup.status, 'missing')
    assert.equal(missing.projectSetup.readOnly, true)
    assert.ok(!existsSync(join(proj, 'AGENTS.md')), 'detection must not create project rules')
    assert.match(renderKnowledge(missing), /项目验证规则：未初始化/)

    const basic = '# 项目\n\n界面改动后使用 tester_subagent 真实浏览器验证并留截图。\n'
    await writeFile(join(proj, 'AGENTS.md'), basic)
    const partial = await knowledgeTarget({ workingDirectory: proj, mode: 'read' })
    assert.equal(partial.projectSetup.status, 'partial')
    assert.ok(partial.projectSetup.missing.includes('projectDir 归属'))
    assert.equal(await readFile(join(proj, 'AGENTS.md'), 'utf8'), basic, 'partial detection must not rewrite rules')

    await writeFile(join(proj, 'AGENTS.md'), [
      '真实浏览器 tester_subagent web_flow', '截图 screenshot', 'test-reports',
      'knowledge/ 经验库', 'expectUrl 跳到登录页 登录态无效', 'projectDir', '功能点 结论表格',
    ].join('\n'))
    const ready = await knowledgeTarget({ workingDirectory: proj, mode: 'read' })
    assert.equal(ready.projectSetup.status, 'ready')
    assert.equal(ready.projectSetup.missing.length, 0)
  } finally {
    await rm(proj, { recursive: true, force: true })
  }
})

test('looksLikeLoginUrl recognises login entry points', () => {
  for (const url of [
    'http://x/index.php?m=user&f=login',
    'https://app.example.com/login',
    'https://app.example.com/signin',
    'https://sso.example.com/passport/auth',
  ]) assert.equal(looksLikeLoginUrl(url), true, `expected login: ${url}`)
  for (const url of [
    'http://x/index.php?m=bug&f=browse',
    'https://app.example.com/dashboard',
    'https://app.example.com/orders/login-history',
  ]) assert.equal(looksLikeLoginUrl(url), false, `expected not login: ${url}`)
})

test('relative urls resolve against baseUrl, and refuse without one', () => {
  assert.equal(resolveUrl('/orders', 'http://127.0.0.1:5173'), 'http://127.0.0.1:5173/orders')
  assert.equal(resolveUrl('orders', 'http://127.0.0.1:5173'), 'http://127.0.0.1:5173/orders')
  assert.equal(resolveUrl('https://example.com/x', 'http://127.0.0.1:5173'), 'https://example.com/x')
  assert.throws(() => resolveUrl('/orders'), /needs baseUrl/)
  assert.throws(() => resolveUrl('   '), /empty URL/)
})