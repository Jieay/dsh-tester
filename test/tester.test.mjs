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
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditPages, resolveUrl, runFlow } from '../lib/run.js'
import { capture, looksLikeLoginUrl } from '../lib/audit.js'
import { composeRule, detectProject, hasRule, RULE_BEGIN, RULE_END, upsertRule } from '../lib/agents-rule.js'
import { parseArgs } from '../command.js'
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
  assert.match(markdown, /!\[最终截图\]\(final\.png\)/)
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

test('hasRule detects both marked and hand-written rules', () => {
  assert.equal(hasRule(''), false)
  assert.equal(hasRule('# 项目约定\n\n随便写点东西'), false)
  assert.equal(hasRule(`# 约定\n\n${RULE_BEGIN}\n## 前端验证\n${RULE_END}`), true)
  // 老版本手写的没有标记，但提到委派工具，也算已配置，避免重复插入。
  assert.equal(hasRule('改完前端必须用 `tester_subagent` 验证'), true)
})

test('upsertRule is idempotent and never duplicates the section', () => {
  const section = `${RULE_BEGIN}\n## 前端验证\n版本一\n${RULE_END}\n`
  const created = upsertRule('', section)
  assert.equal(created.action, 'created')
  assert.ok(created.text.includes(RULE_BEGIN))

  const unchanged = upsertRule(created.text, section)
  assert.equal(unchanged.action, 'unchanged', 'second run must not append again')
  assert.equal(unchanged.text, created.text)

  // 已有其他内容时追加，不覆盖原内容
  const appended = upsertRule('# 我的项目约定\n\n用 pnpm。\n', section)
  assert.equal(appended.action, 'appended')
  assert.ok(appended.text.startsWith('# 我的项目约定'), 'existing content must be preserved')
  assert.ok(appended.text.includes('用 pnpm。'))
  assert.equal(appended.text.split(RULE_BEGIN).length - 1, 1, 'only one section')

  // 带标记时刷新而不重复
  const newer = `${RULE_BEGIN}\n## 前端验证\n版本二\n${RULE_END}\n`
  const updated = upsertRule(created.text, newer)
  assert.equal(updated.action, 'updated')
  assert.ok(updated.text.includes('版本二'))
  assert.ok(!updated.text.includes('版本一'))
  assert.equal(updated.text.split(RULE_BEGIN).length - 1, 1)
})

test('composeRule fills detected facts and honours a url override', () => {
  const facts = { framework: 'vite', devCommand: 'pnpm dev', port: 5173, credentialKeys: ['.env:TEST_ACCOUNT'], hasPackageJson: true, packageManager: 'pnpm', hasAgentsFile: false }
  const text = composeRule(facts)
  assert.ok(text.includes('http://127.0.0.1:5173'))
  assert.ok(text.includes('pnpm dev'))
  assert.ok(text.includes('TEST_ACCOUNT'))
  assert.ok(text.includes('vite'))
  // 显示用的地址必须和实际 dev 端口一致，否则用户会把测试指到错误端口
  const overridden = composeRule(facts, 'http://localhost:9000')
  assert.ok(overridden.includes('http://localhost:9000'))
  assert.ok(!overridden.includes('127.0.0.1:5173'))
})

test('detectProject reads framework, scripts and env key names only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tester-proj-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'demo',
      packageManager: 'pnpm@9.0.0',
      scripts: { dev: 'vite' },
      devDependencies: { vite: '^5.0.0' },
    }))
    await writeFile(join(dir, 'vite.config.ts'), 'export default { server: { port: 8888 } }')
    // 只应读出键名，值绝不能出现在结果里
    await writeFile(join(dir, '.env'), 'TEST_ACCOUNT=someone\nTEST_PASSWORD=super-secret\nOTHER=x\n')
    const facts = await detectProject(dir)
    assert.equal(facts.framework, 'vite')
    assert.equal(facts.devCommand, 'pnpm dev')
    assert.equal(facts.packageManager, 'pnpm')
    assert.equal(facts.port, 8888, 'vite config port wins over the framework default')
    assert.ok(facts.credentialKeys.some((k) => k.endsWith('TEST_ACCOUNT')))
    assert.ok(!JSON.stringify(facts).includes('super-secret'), 'credential values must never be read')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseArgs understands check, update and a url override', () => {
  assert.deepEqual(parseArgs(''), { check: false, update: false, url: undefined, invalid: undefined })
  assert.equal(parseArgs('--check').check, true)
  assert.equal(parseArgs('--update').update, true)
  assert.equal(parseArgs('http://localhost:5173').url, 'http://localhost:5173')
  assert.equal(parseArgs('--check http://x.test').url, 'http://x.test')
  assert.equal(parseArgs('--bogus').invalid, '--bogus')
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