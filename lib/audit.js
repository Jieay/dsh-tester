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

import { createHash } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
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
 * Path and query fragments that identify a login page across common stacks.
 * Chinese products name the module `user&f=login`; Anglo ones use `/login`,
 * `/signin`, `/sign-in`, `/passport`, `/auth`. An audited page that ends up here
 * means the session was not established — the audit measured the wrong page.
 */
const LOGIN_URL_PATTERN = /(?:^|[/?&=#%])(?:login|log-in|signin|sign-in|passport|sso|auth)(?:$|[/?&=#%])/i

/**
 * Decide whether a URL looks like a login page.
 * @param {string} url the final URL of an audited page.
 * @returns {boolean} whether the URL looks like a login entry point.
 */
export function looksLikeLoginUrl(url) {
  try {
    const parsed = new URL(url)
    return LOGIN_URL_PATTERN.test(`${parsed.pathname}${parsed.search}`)
  } catch {
    return LOGIN_URL_PATTERN.test(String(url ?? ''))
  }
}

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
 * Make a filesystem-safe, collision-free artifact name from a URL.
 *
 * The query string must take part in the name: server-rendered apps route
 * entirely through it (`index.php?m=bug&f=browse`), so stripping it makes
 * different pages write the same screenshot filename and overwrite each other.
 * A short hash of the full URL is appended so two URLs that sanitize to the same
 * text still land in different files.
 * @param {string} url the page URL.
 * @returns {string} a safe stem, at most about 80 characters.
 */
export function artifactStem(url) {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  const [pathPart, queryPart = ''] = withoutScheme.split(/\?/)
  const clean = (value) => value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  const path = clean(pathPart ?? '')
  const query = clean(queryPart.split('#')[0] ?? '')
  const readable = [path, query].filter(Boolean).join('_') || 'page'
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 6)
  return `${readable.slice(0, 70)}_${hash}`
}

/**
 * 请求是不是脚本（含 module 与动态 import）。拿不到类型时按「不是」处理，绝不让监听器抛错。
 * @param {import('playwright-core').Request} [request] 待判断的请求。
 * @returns {boolean} 是脚本请求为 true。
 */
function isScriptRequest(request) {
  try {
    return request?.resourceType() === 'script'
  } catch {
    return false
  }
}

/**
 * Attach listeners that collect page failures for the current document.
 * @param {import('playwright-core').Page} page the page to observe.
 * @returns {{collect: () => object, reset: () => void}} the collector.
 */
export function attachCollectors(page) {
  const state = { consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], dialogs: [], scriptFailures: [] }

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
    const entry = line(`${request.method()} ${request.url()} — ${request.failure()?.errorText ?? 'failed'}`)
    // 脚本没加载成功要单独记：入口脚本 404 的单页应用外壳，和「服务端返回空文档」长得一模一样。
    if (isScriptRequest(request)) state.scriptFailures.push(entry)
    state.failedRequests.push(entry)
  }
  const onResponse = (response) => {
    const status = response.status()
    if (status < 400 || isNoiseUrl(response.url())) return
    const entry = line(`${status} ${response.request().method()} ${response.url()}`)
    if (isScriptRequest(response.request())) state.scriptFailures.push(entry)
    state.httpErrors.push(entry)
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
      state.scriptFailures.length = 0
    },
  }
}

/**
 * Inspect the rendered document, including child frames, for blank-page and
 * error-overlay conditions.
 *
 * Frame awareness matters: a shell that renders its content into an `<iframe>`
 * (server-rendered apps such as ZenTao do this) leaves the top document with
 * only a navigation bar of text. Measuring the top document alone would report
 * a misleading length and, for a thin shell, a false "blank page".
 * @param {import('playwright-core').Page} page the page to inspect.
 * @returns {Promise<{title: string, textLength: number, topTextLength: number, frameTextLength: number, frameCount: number, framesUnreadable: number, rootChildren: number, overlay: string, whiteScreen: boolean}>} render facts.
 */
export async function inspectRender(page) {
  let top
  try {
    top = await page.evaluate((selectors) => {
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
      return {
        title: (document.title ?? '').trim(),
        textLength: text.length,
        rootChildren: root ? root.children.length : 0,
        overlay,
      }
    }, OVERLAY_SELECTORS)
  } catch (error) {
    return {
      title: '',
      textLength: 0,
      topTextLength: 0,
      frameTextLength: 0,
      frameCount: 0,
      framesUnreadable: 0,
      rootChildren: 0,
      overlay: '',
      whiteScreen: false,
      inspectError: error instanceof Error ? error.message : String(error),
    }
  }

  // Count the text inside every child frame. A cross-origin or detached frame
  // cannot be read; that is recorded rather than treated as empty content.
  let frameTextLength = 0
  let frameCount = 0
  let framesUnreadable = 0
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue
    frameCount += 1
    try {
      const length = await frame.evaluate(() => (document.body ? (document.body.innerText ?? '').trim().length : 0))
      if (Number.isFinite(length)) frameTextLength += length
    } catch {
      framesUnreadable += 1
    }
  }

  const textLength = top.textLength + frameTextLength
  return {
    title: top.title,
    textLength,
    topTextLength: top.textLength,
    frameTextLength,
    frameCount,
    framesUnreadable,
    rootChildren: top.rootChildren,
    overlay: top.overlay,
    // A page with readable text in any frame is not blank. Unreadable frames do
    // not count as content, so a page whose only frame is cross-origin still
    // falls back to the top-document verdict.
    whiteScreen: textLength < 20 && top.rootChildren === 0 && !top.overlay,
  }
}

/**
 * Format a local timestamp for a run directory name.
 * @param {Date} date the moment of the run.
 * @returns {string} `YYYY-MM-DD_HH-mm-ss` in local time.
 */
export function stamp(date = new Date(), suffix = '') {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
    // 并行调用常常落在同一秒，只到秒的目录名会互相覆盖报告和截图。
    // 加毫秒；仍撞车时 prepareArtifacts 会再加随机后缀。
    + `-${String(date.getMilliseconds()).padStart(3, '0')}${suffix}`
}

/**
 * Create one directory for this run: `<baseDir>/<timestamp>_<kind>`.
 *
 * Every call gets its own folder so two runs never overwrite each other's
 * screenshots, and the folder name carries the local start time so a human can
 * match a report to the moment the test ran.
 * @param {string} baseDir the parent directory, normally inside the project.
 * @param {string} [kind] the run kind: `audit`, `flow`, or similar.
 * @returns {Promise<string>} the created directory.
 */
export async function prepareArtifacts(baseDir, kind = 'run', label = '') {
  // 目录名：时间_类型_名称。名称来自模型的 `name`（「提测-选构建」），让人一眼找到「那一步的截图」。
  // 之前只有时间戳：94 个目录里 19 个是登录页，要找提测的截图得逐个打开 report.md。
  // 名称要当路径用：去掉路径分隔符和空白，限长，空的话不加这一段。
  const safe = String(label ?? '').replace(/[\\/\0:*?"<>|]+/g, '').replace(/\s+/g, '-').trim('-').slice(0, 48)
  const tag = safe ? `_${safe}` : ''
  // 并行调用常常落在同一秒甚至同一毫秒，目录名相同会互相覆盖报告和截图
  // （实测 3 个并行 flow 只剩一份 report）。
  // 用非递归 mkdir 做原子占位：谁先建成功谁用这个名字，后来者 EEXIST 就换随机后缀。
  await mkdir(baseDir, { recursive: true })
  let dir = join(baseDir, `${stamp()}_${kind}${tag}`)
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await mkdir(dir)                       // 已存在会抛 EEXIST，这是我们要的原子性
      return dir
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      dir = join(baseDir, `${stamp()}_${kind}${tag}-${Math.random().toString(36).slice(2, 7)}`)
    }
  }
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
  for (const options of [{ fullPage: true, timeout: 15000 }, { timeout: 15000 }]) {
    try {
      await page.screenshot({ path, ...options })
      return path
    } catch {
      // 换一种截图方式再试；两次都失败才继续往下判断。
    }
  }
  // 刚导航完的瞬间截图会抛错（页面仍在 navigating），而稍后同一页能正常截。
  // 直接判定失败会让「截图步骤」在真实流程里大面积假失败——实测出现过。
  // 这里等页面稳定后再试一次，仍然失败才认失败。
  try {
    await page.waitForLoadState('load', { timeout: 5000 })
    await page.screenshot({ path, timeout: 15000 })
    return path
  } catch {
    // 落到下面的磁盘检查。
  }
  // Playwright 偶发在导航竞态里「文件已写盘但仍抛错」。此前把这种情况当失败，
  // 会谎报 `screenshot failed` 而磁盘上明明有图。以磁盘为准。
  try {
    const info = await stat(path)
    if (info.isFile() && info.size > 0) return path
  } catch {
    // 文件确实不存在。
  }
  return ''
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