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
  'expectHidden',
  'expectDisabled',
  'expectEnabled',
  'expectText',
  'expectUrl',
  'expectValue',
  'expectNoErrors',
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
  for (const key of ['action', 'target', 'selector', 'text', 'value', 'name', 'contains', 'url', 'key', 'state']) {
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
  const record = { index, action, ok: false, detail: '' }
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
        await (await locateAcrossFrames(page, target, frameIndex)).click({ timeout })
        record.detail = `clicked ${target}`
        break
      }
      case 'dblclick': {
        await (await locateAcrossFrames(page, target, frameIndex)).dblclick({ timeout })
        record.detail = `double-clicked ${target}`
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
        record.detail = `page contains ${JSON.stringify(expected)}`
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
const MUTATING = new Set(['goto', 'reload', 'click', 'dblclick', 'fill', 'press', 'select', 'hover', 'wait', 'waitFor'])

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
  expectHidden: 'hidden',
  expectDisabled: 'disabled',
  expectEnabled: 'enabled',
  expectText: 'text',
  expectValue: 'value',
  expectUrl: 'url',
  expectNoErrors: 'noerrors',
  screenshot: 'shot',
}

export async function runSteps(page, steps, context, stopOnFailure = true) {
  const results = []
  let passed = 0
  let failed = 0
  for (let index = 0; index < steps.length; index += 1) {
    const result = await runStep(page, steps[index], index, context)
    // 留图的目标是回答「这一步之后页面长什么样」，所以：
    //   - 动作类步骤（点击/跳转/填表…）成功或失败都截；
    //   - 断言类步骤只在失败时截，成功时与上一步画面相同，截了只是噪音；
    // 且截图前必须等页面稳定——否则截到的是导航过程中的半成品（实测：点 BI 后
    // 主区域还是空白），那种图看起来就像「无用的失败截图」。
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