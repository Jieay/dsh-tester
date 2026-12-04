#!/usr/bin/env node
/**
 * ZenTao 回归冒烟脚本：真实浏览器登录 → 从左侧导航自动发现页面 → 全量审计 → 退出码反映结果。
 *
 * 这个脚本存在的理由是几条踩过的坑：
 *
 *   1. **不能靠猜 URL。** 早先用猜的地址（`m=test&f=index`、`m=program&f=index`）审计，
 *      服务端返回 39 字节空文档，被误报成「白屏」。禅道的真实路由是 `m=qa&f=index`、
 *      `m=program&f=browse`。所以这里从渲染后的导航菜单里读链接，而不是写死。
 *   2. **setupSteps 必须以真实验证结尾。** 只写 `waitFor body` 会立刻通过，登录没完成就继续，
 *      审计在未登录状态下跑完并把登录页当业务页报「通过」。
 *   3. **前端必须用真实浏览器。** 不提供任何 HTTP-only 的快捷路径。
 *
 * 用法：
 *   ZENTAO_ACCOUNT=xiaoming ZENTAO_PASSWORD=*** node scripts/smoke-zentao.mjs
 *   ZENTAO_BASE=http://192.168.192.25 ZENTAO_LIMIT=5 node scripts/smoke-zentao.mjs
 *
 * 环境变量：
 *   ZENTAO_BASE      站点根地址，默认 `http://192.168.192.25`
 *   ZENTAO_ACCOUNT   账号（必填）
 *   ZENTAO_PASSWORD  密码（必填）
 *   ZENTAO_LIMIT     最多审计多少个页面（默认全部发现的页面）
 *   ZENTAO_CHANNEL   浏览器通道，默认自动（chrome → msedge → chromium）
 *
 * 退出码：0 全部通过；1 有页面失败；2 登录或发现问题本身失败。
 */

import { launchBrowser } from '../lib/browser.js'
import { artifactDir, auditPages } from '../lib/run.js'

const BASE = (process.env.ZENTAO_BASE || 'http://192.168.192.25').replace(/\/+$/, '')
const ACCOUNT = process.env.ZENTAO_ACCOUNT
const PASSWORD = process.env.ZENTAO_PASSWORD
const LIMIT = Number.parseInt(process.env.ZENTAO_LIMIT ?? '', 10)
const CHANNEL = process.env.ZENTAO_CHANNEL || undefined

const LOGIN_URL = `${BASE}/index.php?m=user&f=login`

if (!ACCOUNT || !PASSWORD) {
  process.stderr.write('缺少凭据：请设置 ZENTAO_ACCOUNT 与 ZENTAO_PASSWORD 环境变量。\n')
  process.exit(2)
}

/**
 * 登录并在渲染后的页面里读出真实导航链接。
 * @returns {Promise<string[]>} 去重后的绝对 URL。
 */
async function discoverNavUrls() {
  // 复用插件的浏览器解析顺序（chrome → msedge → 打包的 chromium），
  // 否则裸调 chromium.launch 会要求下载 Playwright 自带浏览器。
  const { browser } = await launchBrowser({ channel: CHANNEL, headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.goto(LOGIN_URL, { waitUntil: 'load' })
    await page.fill('#account', ACCOUNT)
    await page.fill('#password', PASSWORD)
    await page.click('button:has-text("登录")')
    // 等真正的登录完成，而不是等一个恒成立的元素。
    await page.waitForURL(/m=my/, { timeout: 20000 })
    await page.waitForTimeout(2000)

    const hrefs = await page.evaluate(() => {
      const found = []
      for (const anchor of document.querySelectorAll('a[href*="index.php?m="]')) {
        const href = anchor.getAttribute('href')
        const text = (anchor.innerText || '').replace(/\s+/g, ' ').trim()
        if (href && text) found.push({ text, href })
      }
      return found
    })

    const urls = []
    for (const { href } of hrefs) {
      const absolute = new URL(href, BASE).toString()
      if (!urls.includes(absolute)) urls.push(absolute)
    }
    return urls
  } finally {
    await browser.close().catch(() => {})
  }
}

/**
 * 登录步骤：最后一步是真实验证，不是 `waitFor`。
 * @returns {object[]} setupSteps。
 */
function loginSteps() {
  return [
    { action: 'goto', url: LOGIN_URL },
    { action: 'fill', target: '#account', value: ACCOUNT },
    { action: 'fill', target: '#password', value: PASSWORD },
    { action: 'click', target: 'button:has-text("登录")' },
    { action: 'expectUrl', contains: 'm=my' },
  ]
}

const started = Date.now()
process.stdout.write(`站点：${BASE}\n账号：${ACCOUNT}\n`)

let urls
try {
  urls = await discoverNavUrls()
} catch (error) {
  process.stderr.write(`导航发现失败（登录可能没成功）：${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(2)
}

if (urls.length === 0) {
  process.stderr.write('没有从导航里发现任何页面，检查账号权限或页面结构是否变化。\n')
  process.exit(2)
}

const targets = Number.isFinite(LIMIT) && LIMIT > 0 ? urls.slice(0, LIMIT) : urls
process.stdout.write(`发现 ${urls.length} 个页面，本次审计 ${targets.length} 个：\n`)
for (const url of targets) process.stdout.write(`  ${url.split('?')[1]}\n`)
process.stdout.write('\n')

const report = await auditPages({
  urls: targets,
  setupSteps: loginSteps(),
  settleMs: 2000,
  timeoutMs: 30000,
  artifactsDir: artifactDir(undefined, process.cwd()),
  ...CHANNEL ? { channel: CHANNEL } : {},
})

const route = (url) => url.split('?')[1] ?? url
process.stdout.write('setup: ' + (report.setup.ok ? '通过' : `失败 — ${report.setup.detail}`) + '\n\n')
for (const page of report.pages) {
  const mark = page.ok ? '通过' : '失败'
  const evidence = []
  if (page.whiteScreen) evidence.push('白屏')
  if (page.redirectedToLogin) evidence.push('落在登录页')
  if (page.pageErrors.length) evidence.push(`异常 ${page.pageErrors.length}`)
  if (page.httpErrors.length) evidence.push(`HTTP ${page.httpErrors.length}`)
  if (page.failedRequests.length) evidence.push(`失败请求 ${page.failedRequests.length}`)
  if (page.consoleErrors.length) evidence.push(`console ${page.consoleErrors.length}`)
  process.stdout.write(
    `${mark}  ${route(page.url).padEnd(28)} status=${page.status} 字数=${String(page.textLength).padStart(5)} `
    + `frames=${page.frameCount}  ${evidence.join('；') || '—'}\n`,
  )
}

const failed = report.pages.filter((page) => !page.ok)
process.stdout.write(`\n结论：${report.ok ? '全部通过' : `${failed.length} 个页面失败`}\n`)
process.stdout.write(`证据目录：${report.artifactsDir}\n`)
process.stdout.write(`耗时：${((Date.now() - started) / 1000).toFixed(1)}s\n`)

// 前置步骤失败同样算失败：登录没成，后面的「通过」都不可信。
process.exit(report.ok && report.setup.ok ? 0 : 1)