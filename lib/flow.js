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
export async function runStep(page, step, index, context) {
  const action = String(step?.action ?? '')
  const timeout = Number.isFinite(step?.timeoutMs) ? step.timeoutMs : context.timeoutMs
  const target = typeof step?.target === 'string' ? step.target : ''
  const record = { index, action, ok: false, detail: '' }
  if (!isSupportedAction(action)) {
    record.detail = `unsupported action ${JSON.stringify(action)}; supported: ${[...ACTIONS].join(', ')}`
    return record
  }
  try {
    switch (action) {
      case 'goto': {
        const url = String(step.url ?? target)
        if (!url) throw new Error('goto needs `url`')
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
        await page.locator(target).first().click({ timeout })
        record.detail = `clicked ${target}`
        break
      }
      case 'dblclick': {
        await page.locator(target).first().dblclick({ timeout })
        record.detail = `double-clicked ${target}`
        break
      }
      case 'fill': {
        await page.locator(target).first().fill(String(step.value ?? ''), { timeout })
        record.detail = `filled ${target}`
        break
      }
      case 'press': {
        const key = String(step.key ?? step.value ?? '')
        if (target) await page.locator(target).first().press(key, { timeout })
        else await page.keyboard.press(key)
        record.detail = `pressed ${key}`
        break
      }
      case 'select': {
        await page.locator(target).first().selectOption(String(step.value ?? ''), { timeout })
        record.detail = `selected ${step.value} in ${target}`
        break
      }
      case 'hover': {
        await page.locator(target).first().hover({ timeout })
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
        await page.locator(target).first().waitFor({ state: step.state === 'hidden' ? 'hidden' : 'visible', timeout })
        record.detail = `waited for ${target} to become ${step.state === 'hidden' ? 'hidden' : 'visible'}`
        break
      }
      case 'expectVisible': {
        await page.locator(target).first().waitFor({ state: 'visible', timeout })
        record.detail = `${target} is visible`
        break
      }
      case 'expectHidden': {
        await page.locator(target).first().waitFor({ state: 'hidden', timeout })
        record.detail = `${target} is hidden`
        break
      }
      case 'expectText': {
        const expected = String(step.text ?? step.value ?? '')
        const scope = target ? page.locator(target).first() : page.locator('body')
        const deadline = Date.now() + timeout
        let actual = ''
        for (;;) {
          try {
            actual = (await scope.innerText({ timeout: 1000 })) ?? ''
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
            actual = await page.locator(target).first().inputValue({ timeout: 1000 })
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
      case 'expectNoErrors': {
        const errors = context.consoleErrors()
        if (errors.length > 0) throw new Error(`page logged ${errors.length} console error(s); first: ${errors[0]}`)
        record.detail = 'no console errors observed'
        break
      }
      case 'screenshot': {
        const stem = String(step.name ?? `step-${index}`)
        const path = await context.screenshot(context.artifactsDir, stem)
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
export async function runSteps(page, steps, context, stopOnFailure = true) {
  const results = []
  let passed = 0
  let failed = 0
  for (let index = 0; index < steps.length; index += 1) {
    const result = await runStep(page, steps[index], index, context)
    results.push(result)
    if (result.ok) passed += 1
    else {
      failed += 1
      if (stopOnFailure) break
    }
  }
  return { steps: results, passed, failed }
}