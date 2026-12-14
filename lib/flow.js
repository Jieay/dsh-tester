/**
 * Declarative user-journey execution.
 *
 * The model supplies an ordered `steps` array; each step is one ordinary user
 * action or one assertion. Targets are Playwright selector strings, so plain
 * CSS, `text=登录`, and `role=button[name="Sign in"]` all work.
 *
 * A step never throws: it returns `{ index, action, ok, detail }`, so a failing
 * flow still yields a complete, readable report plus a failure screenshot.
 * @module @jieay/dsh-tester/flow
 */

import { line } from './audit.js'
import { screenshotPathsOutsideProject } from './paths.js'

/** Default per-step timeout. */
export const STEP_TIMEOUT_MS = 15000

/** Actions that mutate page state and therefore need the full step timeout. */
const ACTIONS = new Set([
  'goto',
  'reload',
  'click',
  'dblclick',
  'fill',
  'press',
  'select',
  'hover',
  'wait',
  'waitFor',
  'expectVisible',
  'expectOnScreen',
  'expectHidden',
  'expectDisabled',
  'expectEnabled',
  'expectText',
  'expectUrl',
  'expectValue',
  'expectNoErrors',
  'script',
  'screenshot',
])

/**
 * Assert that a declared action is one this executor understands.
 * @param {string} action declared action name.
 * @returns {boolean} whether the action is supported.
 */
export function isSupportedAction(action) {
  return ACTIONS.has(action)
}


/**
 * Resolve a target to the first locator that matches it, searching the main
 * frame first and then every child frame.
 *
 * Server-rendered shells (ZenTao and friends) put the whole application body
 * inside an `<iframe>`; Playwright's `page.locator` never looks into frames, so
 * without this fallback every interaction inside the app body times out while
 * the page looks perfectly rendered to a human.
 * @param {import('playwright-core').Page} page the page under test.
 * @param {string} target a Playwright selector.
 * @returns {Promise<import('playwright-core').Locator>} a locator in the frame that matched.
 */
async function locateAcrossFrames(page, target, frameIndex) {
  const frames = page.frames()
  // 指定了 frame 就只搜那一个：iframe 应用里同一个选择器往往在主文档里也有匹配，
  // 盲目「主文档优先」会点到完全不同的元素。实测踩过：web_query 在子 frame 里
  // 查到的选择器，复用到 web_flow 时点到了主文档的另一个链接，页面直接跳走。
  if (Number.isInteger(frameIndex) && frameIndex >= 0) {
    const frame = frames[frameIndex]
    if (frame) {
      try {
        const locator = frame.locator(target)
        if (await locator.count() > 0) return locator.first()
      } catch {
        // 分离或跨域的 frame 搜不到，退回全量搜索。
      }
    }
  }

  const candidates = []
  for (const frame of frames) {
    try {
      const locator = frame.locator(target)
      const count = await locator.count()
      for (let index = 0; index < Math.min(count, 3); index += 1) {
        const one = locator.nth(index)
        const visible = await one.isVisible().catch(() => false)
        candidates.push({ locator: one, visible })
      }
    } catch {
      // 跳过搜不了的 frame。
    }
  }
  // 多个 frame 都命中时优先可见的那个：主文档里常有隐藏的同名模板节点。
  const visible = candidates.find((entry) => entry.visible)
  if (visible) return visible.locator
  if (candidates.length > 0) return candidates[0].locator
  // 没有任何匹配：保留主文档定位器，让报错指出调用方写的选择器。
  return page.locator(target).first()
}

/**
 * Collect the visible text of the page and all readable child frames.
 * @param {import('playwright-core').Page} page the page under test.
 * @returns {Promise<string>} concatenated text.
 */
async function textAcrossFrames(page) {
  const parts = []
  for (const frame of page.frames()) {
    try {
      parts.push(await frame.evaluate(() => (document.body ? document.body.innerText : '')))
    } catch {
      // Cross-origin or detached frames are skipped.
    }
  }
  return parts.join('\n')
}

/**
 * Run one assertion or action against a page.
 * @param {import('playwright-core').Page} page the page under test.
 * @param {object} step one declared step.
 * @param {number} index zero-based step position.
 * @param {object} context execution context shared across steps.
 * @param {number} context.timeoutMs default per-step timeout.
 * @param {string} context.artifactsDir artifact directory.
 * @param {() => string[]} context.consoleErrors console errors seen so far.
 * @param {(dir: string, stem: string) => Promise<string>} context.screenshot screenshot helper.
 * @returns {Promise<{index: number, action: string, ok: boolean, detail: string}>} the step result.
 */
/**
 * 给 script 用的只读断言辅助。失败抛错，成功返回实际值（方便脚本把它放进自己的返回值）。
 * @param {import('playwright-core').Page} page 页面。
 * @returns {object} expect 辅助函数。
 */
function expectHelpers(page) {
  const frameOf = (frame) => frame ?? page.mainFrame()
  const must = (ok, message) => { if (!ok) throw new Error(message) }
  return {
    /** 断言某元素可见。 */
    visible: async (selector, frame) => must(await frameOf(frame).locator(selector).first().isVisible().catch(() => false), `expected ${selector} to be visible`),
    /** 断言元素文本包含。 */
    text: async (selector, contains, frame) => {
      const actual = (await frameOf(frame).locator(selector).first().innerText().catch(() => '')) ?? ''
      must(actual.includes(contains), `expected ${selector} to contain ${JSON.stringify(contains)}, got ${JSON.stringify(actual.slice(0, 120))}`)
      return actual
    },
    /** 断言元素数量。 */
    count: async (selector, n, frame) => {
      const actual = await frameOf(frame).locator(selector).count()
      must(actual === n, `expected ${selector} count ${n}, got ${actual}`)
      return actual
    },
    /** 断言 URL 包含。 */
    url: async (contains) => must(page.url().includes(contains), `expected URL to contain ${JSON.stringify(contains)}, got ${page.url()}`),
  }
}

/**
 * 规范化一步的字符串字段：去掉模型可能插入的 \r。
 *
 * **绝不修改入参**：DSH 把工具参数传进来时是冻结的（Object.freeze），
 * 原地赋值会抛 `Cannot assign to read only property 'action'`——
 * 这个 bug 曾让 web_flow 整体不可用，测试角色只能自己写执行器绕过去。
 * @param {object} step 原始步骤。
 * @returns {object} 规范化后的新对象。
 */
function normalizeStep(step) {
  if (!step || typeof step !== 'object') return step
  const copy = { ...step }
  // 注意：code 和 reason 不在列表里。code 里的空白是代码的一部分；
  // reason 是给人看的自然语言，偶尔带个 \r 无所谓，但去掉了也不影响——保留原样更安全。
  for (const key of ['action', 'target', 'selector', 'text', 'value', 'name', 'contains', 'url', 'key', 'state', 'saveAs']) {
    if (typeof copy[key] === 'string') copy[key] = copy[key].replace(/\r/g, '')
  }
  return copy
}

export async function runStep(page, rawStep, index, context) {
  const step = normalizeStep(rawStep)
  const frameIndex = Number.isInteger(step?.frame) ? step.frame : undefined
  const action = String(step?.action ?? '')
  const timeout = Number.isFinite(step.timeoutMs) ? step.timeoutMs : context.timeoutMs
  // 选择器可能被模型插入 \r（实测出现过 `\r[data\r-testid\r=status\r]`），CSS 里不可能有这种字符。
  const target = typeof step.target === 'string' ? normalizeSelector(step.target) : ''
  // selector 只用于失败归因（熔断按同一目标去重），不暴露给页面，也不要求模型额外填写。
  const record = { index, action, ok: false, detail: '', selector: target || undefined }
  if (!isSupportedAction(action)) {
    record.detail = `unsupported action ${JSON.stringify(action)}; supported: ${[...ACTIONS].join(', ')}`
    return record
  }
  try {
    switch (action) {
      case 'goto': {
        const raw = String(step.url ?? target)
        if (!raw) throw new Error('goto needs `url`')
        // 模型很自然会写相对路径（`/index.php?m=biall&f=browse`）。直接交给 Playwright
        // 会报 `Cannot navigate to invalid URL`——实测真实会话里就这样失败过。
        // 这里按「当前页面 origin → baseUrl」的顺序解析成绝对地址。
        let url = raw
        if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
          const base = page.url() && page.url() !== 'about:blank'
            ? page.url()
            : context.baseUrl
          if (!base) throw new Error(`goto 收到相对地址 "${raw}"，但没有可用的基准地址；请给绝对 URL 或传 baseUrl`)
          url = new URL(raw, base).toString()
        }
        const response = await page.goto(url, { waitUntil: 'load', timeout })
        record.detail = `loaded ${url}${response ? ` (HTTP ${response.status()})` : ''}`
        break
      }
      case 'reload': {
        await page.reload({ waitUntil: 'load', timeout })
        record.detail = 'reloaded'
        break
      }
      case 'click': {
        const locator = await locateAcrossFrames(page, target, frameIndex)
        let point = ''
        if (step.recordPoint) {
          // 坐标证据不应靠故意失败解锁 script。先滚到可见位置，记录 locator 实际要点的盒模型中心。
          // 坐标证明点击位置，不代替 expectOnScreen：被祖先裁剪时仍可能有点击盒模型。
          await locator.scrollIntoViewIfNeeded({ timeout })
          const box = await locator.boundingBox({ timeout })
          if (!box) throw new Error(`${target} has no clickable bounding box`)
          point = ` at viewport (${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)})`
        }
        await locator.click({ timeout })
        record.detail = `clicked ${target} via Playwright locator${point}`
        break
      }
      case 'dblclick': {
        await (await locateAcrossFrames(page, target, frameIndex)).dblclick({ timeout })
        record.detail = `double-clicked ${target} via Playwright locator`
        break
      }
      case 'fill': {
        await (await locateAcrossFrames(page, target, frameIndex)).fill(String(step.value ?? ''), { timeout })
        record.detail = `filled ${target}`
        break
      }
      case 'press': {
        const key = String(step.key ?? step.value ?? '')
        if (target) await (await locateAcrossFrames(page, target, frameIndex)).press(key, { timeout })
        else await page.keyboard.press(key)
        record.detail = `pressed ${key}`
        break
      }
      case 'select': {
        await (await locateAcrossFrames(page, target, frameIndex)).selectOption(String(step.value ?? ''), { timeout })
        record.detail = `selected ${step.value} in ${target}`
        break
      }
      case 'hover': {
        await (await locateAcrossFrames(page, target, frameIndex)).hover({ timeout })
        record.detail = `hovered ${target}`
        break
      }
      case 'wait': {
        const ms = Number(step.ms ?? step.value ?? 1000)
        await page.waitForTimeout(Math.max(0, Math.min(ms, 60000)))
        record.detail = `waited ${ms}ms`
        break
      }
      case 'waitFor': {
        await (await locateAcrossFrames(page, target, frameIndex)).waitFor({ state: step.state === 'hidden' ? 'hidden' : 'visible', timeout })
        record.detail = `waited for ${target} to become ${step.state === 'hidden' ? 'hidden' : 'visible'}`
        break
      }
      case 'expectVisible': {
        await (await locateAcrossFrames(page, target, frameIndex)).waitFor({ state: 'visible', timeout })
        record.detail = `${target} is visible`
        break
      }
      case 'expectOnScreen': {
        // Playwright visible 只要求非空盒模型：被 overflow 裁掉、在视口外或 opacity=0 也可能通过。
        // 这个强断言回答「用户是否真的看得到并能命中」：视口交集 + 祖先裁剪 + elementFromPoint。
        const locator = await locateAcrossFrames(page, target, frameIndex)
        await locator.waitFor({ state: 'visible', timeout })
        const result = await locator.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          const describe = (node) => {
            if (!node) return 'none'
            const id = node.id ? `#${node.id}` : ''
            const cls = typeof node.className === 'string' && node.className.trim()
              ? `.${node.className.trim().split(/\s+/).join('.')}` : ''
            return `${node.tagName}${id}${cls}`
          }
          for (let node = el; node; node = node.parentElement) {
            if (Number(getComputedStyle(node).opacity) === 0) {
              return { ok: false, reason: `opacity is zero on ${describe(node)}` }
            }
          }
          const clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
          const clippedBy = []
          for (let node = el.parentElement; node; node = node.parentElement) {
            const style = getComputedStyle(node)
            const r = node.getBoundingClientRect()
            const clipsX = /(hidden|clip|auto|scroll)/.test(style.overflowX)
            const clipsY = /(hidden|clip|auto|scroll)/.test(style.overflowY)
            if (!clipsX && !clipsY) continue
            if (clipsX) {
              clip.left = Math.max(clip.left, r.left)
              clip.right = Math.min(clip.right, r.right)
            }
            if (clipsY) {
              clip.top = Math.max(clip.top, r.top)
              clip.bottom = Math.min(clip.bottom, r.bottom)
            }
            clippedBy.push(`${describe(node)} overflow=${style.overflow}`)
          }
          const visible = {
            left: Math.max(rect.left, clip.left), top: Math.max(rect.top, clip.top),
            right: Math.min(rect.right, clip.right), bottom: Math.min(rect.bottom, clip.bottom),
          }
          const width = visible.right - visible.left
          const height = visible.bottom - visible.top
          if (width <= 1 || height <= 1) {
            return { ok: false, reason: 'clipped or outside viewport', clippedBy, rect: rect.toJSON(), clip }
          }
          const x = Math.max(0, Math.min(window.innerWidth - 1, visible.left + width / 2))
          const y = Math.max(0, Math.min(window.innerHeight - 1, visible.top + height / 2))
          const hit = document.elementFromPoint(x, y)
          if (!hit || !el.contains(hit)) {
            return { ok: false, reason: `hit target covered by ${describe(hit)}`, point: { x, y }, clippedBy }
          }
          return { ok: true, width: Math.round(width), height: Math.round(height), point: { x, y } }
        })
        if (!result.ok) throw new Error(`${target} is not on screen: ${line(JSON.stringify(result)).slice(0, 500)}`)
        record.detail = `${target} is on screen (${result.width}x${result.height}, hit target verified)`
        break
      }
      case 'expectHidden': {
        await (await locateAcrossFrames(page, target, frameIndex)).waitFor({ state: 'hidden', timeout })
        record.detail = `${target} is hidden`
        break
      }
      case 'expectText': {
        // 页面可见文本里不会有 \r；模型偶尔会在参数里插入 \r（实测发生过），
        // 不规范化会把一条本该通过的用例判成失败——还可能因此触发失败熔断。
        const expected = normalizeText(String(step.text ?? step.value ?? ''))
        const deadline = Date.now() + timeout
        let actual = ''
        for (;;) {
          try {
            actual = normalizeText(target
              ? ((await (await locateAcrossFrames(page, target, frameIndex)).innerText({ timeout: 1000 })) ?? '')
              : await textAcrossFrames(page))
          } catch {
            actual = ''
          }
          if (actual.includes(expected)) break
          if (Date.now() >= deadline) {
            throw new Error(`expected text ${JSON.stringify(expected)} but page shows ${JSON.stringify(line(actual).slice(0, 200))}`)
          }
          await page.waitForTimeout(150)
        }
        record.detail = target
          ? `${target} contains ${JSON.stringify(expected)}`
          : `page contains ${JSON.stringify(expected)}`
        break
      }
      case 'expectValue': {
        const expected = String(step.value ?? '')
        const deadline = Date.now() + timeout
        let actual = ''
        for (;;) {
          try {
            actual = await (await locateAcrossFrames(page, target, frameIndex)).inputValue({ timeout: 1000 })
          } catch {
            actual = ''
          }
          if (actual === expected) break
          if (Date.now() >= deadline) throw new Error(`expected value ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`)
          await page.waitForTimeout(150)
        }
        record.detail = `${target} holds ${JSON.stringify(expected)}`
        break
      }
      case 'expectUrl': {
        const expected = String(step.contains ?? step.value ?? step.text ?? '')
        const deadline = Date.now() + timeout
        let current = page.url()
        while (!current.includes(expected) && Date.now() < deadline) {
          await page.waitForTimeout(100)
          current = page.url()
        }
        if (!current.includes(expected)) throw new Error(`expected URL to contain ${JSON.stringify(expected)} but is ${current}`)
        record.detail = `URL contains ${JSON.stringify(expected)}`
        break
      }
      case 'expectDisabled':
      case 'expectEnabled': {
        // 用 click 去点 disabled 按钮必然超时（Playwright 拒绝），而分页「上一页」在首页
        // 就是 disabled 的——需要一个能断言「禁用/可用」的动作，而不是绕路。
        const wantDisabled = action === 'expectDisabled'
        const deadline = Date.now() + timeout
        for (;;) {
          const locator = await locateAcrossFrames(page, target, frameIndex)
          const disabled = await locator.isDisabled().catch(() => false)
          if (disabled === wantDisabled) {
            record.detail = `${target} is ${disabled ? 'disabled' : 'enabled'}`
            break
          }
          if (Date.now() >= deadline) {
            throw new Error(`expected ${target} to be ${wantDisabled ? 'disabled' : 'enabled'} but it is ${disabled ? 'disabled' : 'enabled'}`)
          }
          await page.waitForTimeout(150)
        }
        break
      }
      case 'expectNoErrors': {
        // 只看 console.error 会漏掉未捕获异常：页面抛 ReferenceError 时
        // console 里不一定有 error（导出按钮场景就这样），断言却「通过」。
        const console_ = context.consoleErrors()
        const uncaught = context.pageErrors ? context.pageErrors() : []
        // allow：声明「预期内」的错误模式（如 404 接口按设计返回），匹配的不算失败
        const allow = [].concat(step.allow ?? []).map(String)
        const all = [
          ...console_.map((e) => `console.error: ${e}`),
          ...uncaught.map((e) => `uncaught: ${e}`),
        ]
        const errors = all.filter((e) => !allow.some((pattern) => e.includes(pattern)))
        if (errors.length > 0) throw new Error(`page logged ${errors.length} error(s); first: ${errors[0]}`)
        record.detail = 'no console errors or uncaught exceptions observed'
        break
      }
      case 'script': {
        // 逃生通道：原语搞不定时（picker 弹层、canvas、拖拽），让模型写一段 Playwright。
        // 给完整能力，不限制 evaluate——用意图约束（必须 reason、必须先试过原语），
        // 不用手段限制。脚手架（登录、截图、证据目录、熔断、报告）全由工具管，
        // 模型只写被测那几行。
        const code = String(step.code ?? '')
        if (!code.trim()) {
          throw new Error('script needs `code`: 写函数体（如 `return await page.title()`），或一个 `async ({ page }) => { ... }` 函数；两种写法都会真正执行')
        }
        const reason = String(step.reason ?? '').trim()
        if (!reason) throw new Error('script needs `reason`: 说明为什么原语（click/fill/select）搞不定')
        const saveAs = String(step.saveAs ?? '').trim()
        if (!/^[a-z][a-z0-9-]{0,40}$/.test(saveAs)) {
          throw new Error('script needs `saveAs`: 小写字母/数字/连字符，作为这条经验的名字（如 biall-picker）')
        }
        // 同一会话里必须先有原语失败记录，才允许走 script——防止偷懒什么都走脚本。
        if (!context.scriptAllowed || !context.scriptAllowed()) {
          throw new Error('script 只能在原语（click/fill/select/expect*）至少失败过一次之后使用。先用原语试，确认不行再写 script。')
        }
        // 脚本自己截图时路径也必须留在项目里：artifactsDir 的守卫管不到 page.screenshot({ path })。
        const outside = await screenshotPathsOutsideProject(code, context.projectDir)
        if (outside.length > 0) {
          throw new Error(
            `script 里的截图路径不在被测项目内：${outside.join('、')}（projectDir=${context.projectDir}）。`
            + `page.screenshot 的 path 必须是项目内的绝对路径${context.artifactsDir ? `（本次证据目录：${context.artifactsDir}）` : ''}；不要写 /tmp，也不要写相对路径。`,
          )
        }
        // 模型有两种自然写法：函数体（`return await page.title()`）和箭头函数（`async ({ page }) => { ... }`）。
        // 以前只按函数体包裹：箭头函数写法整个脚本不会被调用，却报「script xxx done」——
        // 实测磁盘上 37 个 script 步骤是这种空转通过。两种写法现在都真正执行，抛错也会让步骤失败。
        let fn
        let invocation = 'positional'
        if (/^\s*(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(code)) {
          try {
            // 只判断形状：这个作用域里没有 page/frame/expect，引用它们会抛 ReferenceError，不会产生副作用。
            // eslint-disable-next-line no-new-func -- 只求值出函数本身，不调用
            const candidate = new Function(`"use strict"; return (${code}\n)`)()
            if (typeof candidate === 'function') {
              fn = candidate
              if (/^(?:async\s*)?(?:function\b[\w\s]*?)?\(\s*\{/.test(fn.toString())) invocation = 'object'
            }
          } catch {
            // 不是单个函数表达式：按函数体执行。
          }
        }
        if (!fn) {
          try {
            // eslint-disable-next-line no-new-func -- 模型生成的 Playwright 片段，只能这样执行
            fn = new Function('page', 'frame', 'expect', `"use strict"; return (async () => { ${code}\n })()`)
          } catch (error) {
            throw new Error(`script 语法错误: ${line(error instanceof Error ? error.message : String(error))}`)
          }
        }
        const frame = frameIndex !== undefined ? page.frames()[frameIndex] : page.mainFrame()
        const expect = expectHelpers(page)
        const result = invocation === 'object' ? await fn({ page, frame, expect }) : await fn(page, frame, expect)
        record.detail = result === undefined || result === null
          ? `script ${saveAs} done`
          : `script ${saveAs}: ${line(typeof result === 'string' ? result : JSON.stringify(result)).slice(0, 300)}`
        record.script = { saveAs, reason, code }
        break
      }
      case 'screenshot': {
        const stem = String(step.name ?? `step-${index}`)
        // 签名是 capture(page, dir, stem)：之前把 artifactsDir 当成 page 传进去，
        // 显式 screenshot 步骤从来就没成功过（真实测试角色发现的）。
        const path = await context.screenshot(page, context.artifactsDir, stem)
        if (!path) throw new Error('screenshot failed: no file was written')
        record.detail = `saved ${path}`
        break
      }
      default:
        throw new Error(`unreachable action ${action}`)
    }
    record.ok = true
  } catch (error) {
    record.detail = line(error instanceof Error ? error.message : String(error))
  }
  return record
}

/**
 * Run a whole step list.
 * @param {import('playwright-core').Page} page the page under test.
 * @param {object[]} steps declared steps.
 * @param {object} context execution context; see {@link runStep}.
 * @param {boolean} stopOnFailure stop at the first failed step.
 * @returns {Promise<{steps: object[], passed: number, failed: number}>} the per-step report.
 */
/**
 * 会改变页面状态的动作。只有它们执行后才值得截图：
 * 断言类动作不改页面，截出来的图和上一步完全一样，只是噪音。
 * 但断言失败时仍然要截——那正是需要证据的时刻（见 runSteps）。
 */
const MUTATING = new Set(['goto', 'reload', 'click', 'dblclick', 'fill', 'press', 'select', 'hover', 'wait', 'waitFor', 'script'])

/** 截图前让页面稳定下来的等待上限（毫秒）。 */
const SETTLE_TIMEOUT_MS = 3000

/**
 * 把文本规范化成「可见文本」：去掉回车符、把连续空白压成一个空格。
 * 只用于 expectText 的比较，不改变页面。
 * @param {string} text 原始文本。
 * @returns {string} 规范化后的文本。
 */
/**
 * 清掉选择器里的回车符。CSS 选择器里不可能有 \r，它只会让定位失败。
 * @param {string} selector 原始选择器。
 * @returns {string} 清理后的选择器。
 */
function normalizeSelector(selector) {
  return String(selector ?? '').replace(/\r/g, '').trim()
}

function normalizeText(text) {
  // 模型手抖的模式是「把每个空格替换成 \r + 空格」（实测 `第 1 / 4` → `第\r 1\r \r/\r 4`），
  // 删 \r 后残留的空格和原有空格无法区分。对可见文本断言而言，空白差异不影响视觉等价，
  // 所以两边都去掉全部空白再比较。
  return String(text ?? '').replace(/\s+/g, '')
}

/** 每个动作对应的可选截图后缀，让文件名一眼能看出是什么操作。 */
const ACTION_SLUG = {
  click: 'click',
  dblclick: 'dblclick',
  fill: 'fill',
  press: 'press',
  select: 'select',
  hover: 'hover',
  goto: 'goto',
  reload: 'reload',
  wait: 'wait',
  waitFor: 'waitfor',
  expectVisible: 'visible',
  expectOnScreen: 'onscreen',
  expectHidden: 'hidden',
  expectDisabled: 'disabled',
  expectEnabled: 'enabled',
  expectText: 'text',
  expectValue: 'value',
  expectUrl: 'url',
  expectNoErrors: 'noerrors',
  script: 'script',
  screenshot: 'shot',
}

export async function runSteps(page, steps, context, stopOnFailure = true) {
  const results = []
  let passed = 0
  let failed = 0
  for (let index = 0; index < steps.length; index += 1) {
    // 工具超时后 DSH 会 abort；继续跑下一步既无意义，也可能撞上浏览器 teardown。
    // 看到中止标记就停，明确报告是超时，而不是页面故障。
    if (context.isAborted?.()) {
      results.push({ index, action: steps[index]?.action ?? '?', ok: false, detail: '工具调用超时，流程被中止（不是页面问题）' })
      failed += 1
      break
    }
    const result = await runStep(page, steps[index], index, context)
    // 留图的目标是回答「这一步之后页面长什么样」，所以：
    //   - 动作类步骤（点击/跳转/填表…）成功或失败都截；
    //   - 断言类步骤只在失败时截，成功时与上一步画面相同，截了只是噪音；
    // 且截图前必须等页面稳定——否则截到的是导航过程中的半成品（实测：点 BI 后
    // 主区域还是空白），那种图看起来就像「无用的失败截图」。
    // afterStep：每步结束就通知调用方。script 的前置条件「原语失败过」需要逐步更新，
    // 不能等整条流程跑完——第 3 步失败、第 4 步就要能写 script。
    if (context.afterStep) context.afterStep(result)
    const worthCapturing = !result.ok || MUTATING.has(result.action)
    if (context.captureStep && worthCapturing) {
      const slug = ACTION_SLUG[result.action] ?? 'step'
      const stem = `step-${String(index).padStart(2, '0')}-${slug}${result.ok ? '' : '-failed'}`
      if (context.settle) await context.settle().catch(() => {})
      const shot = await context.captureStep(stem).catch(() => '')
      if (shot) result.screenshot = shot
    }
    results.push(result)
    if (result.ok) passed += 1
    else {
      failed += 1
      if (stopOnFailure) break
    }
  }
  return { steps: results, passed, failed }
}