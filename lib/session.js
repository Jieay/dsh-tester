/**
 * 跨工具调用的浏览器会话复用。
 *
 * 为什么要这个：实测一个 40 分钟的测试任务里 20 次 web_flow 全部从登录开始。
 * 登录态（cookie）天然存在于 BrowserContext 里，缓存起来后续 flow 就能跳过 setupSteps。
 *
 * 诚实的收益评估（基准见 scripts/bench-session.mjs，禅道 4 页）：
 *   登录次数 4 → 1（-75%），但耗时只省 4%——登录本身很快，固定开销（启动、等稳定、
 *   截图、写报告）才是大头。真正的提速来自**并行**（独立账号同时跑：-65%）。
 * 会话复用的价值更多是「不用每个 flow 都写 setupSteps」和「切账号不串 cookie」。
 *
 * 三条必须守住的边界：
 *   1. **默认不复用**。只有调用方显式传 `keepSession: true` 才缓存，老行为不变。
 *   2. **按 agent 会话隔离**。不同会话、不同账号绝不共用 context。
 *   3. **空闲即回收 + 显式登出**。闲置超过 IDLE_MS 自动关闭；`closeSession: true`
 *      立刻关闭（切账号前必须用，否则 cookie 会串）。
 *   4. **同一会话串行**。同一 context 不能两个 flow 同时操作——用简单的互斥锁排队。
 * @module @jieay/dsh-tester/session
 */

import { launchBrowser } from './browser.js'

/** 闲置多久后自动关闭浏览器。 */
export const IDLE_MS = 5 * 60 * 1000

/**
 * @type {Map<string, {
 *   browser: import('playwright-core').Browser,
 *   context: import('playwright-core').BrowserContext,
 *   channel: string,
 *   lastUsed: number,
 *   timer: NodeJS.Timeout | undefined,
 *   lock: Promise<void> | undefined,
 * }>}
 */
const sessions = new Map()

/**
 * 取会话键。优先用 agent 的 session id；没有时退化为进程级（单测、直接调库）。
 * @param {object} [agent] 执行工具的 agent。
 * @param {string} [key] 调用方显式给的键（比如按账号隔离）。
 * @returns {string} 会话键。
 */
export function sessionKeyOf(agent, key) {
  if (key) return `key:${key}`
  const session = agent?.session
  const id = typeof session === 'string' ? session : session?.id
  return id ? `session:${id}` : 'process'
}

/**
 * 关闭一个缓存会话并清掉它的定时器。
 * @param {string} key 会话键。
 */
async function closeSession(key) {
  const entry = sessions.get(key)
  if (!entry) return
  sessions.delete(key)
  if (entry.timer) clearTimeout(entry.timer)
  await entry.context.close().catch(() => {})
  await entry.browser.close().catch(() => {})
}

/**
 * 取一个可用的浏览器上下文。
 *
 * `keepSession` 为真时优先复用该会话已缓存的 context，并把闲置倒计时重置；
 * 否则每次新建，用完由调用方关闭。
 * @param {object} options 选项。
 * @param {string} [options.channel] 浏览器通道。
 * @param {boolean} [options.headless] 是否无头。
 * @param {boolean} [options.keepSession] 是否复用会话。
 * @param {object} [options.agent] 执行工具的 agent，用来隔离会话。
 * @param {string} [options.sessionKey] 显式会话键（比如按账号）。
 * @returns {Promise<{browser: import('playwright-core').Browser, context: import('playwright-core').BrowserContext, channel: string, shared: boolean, release: () => Promise<void>}>}
 */
export async function acquireContext(options = {}) {
  const { channel, headless, keepSession, agent, sessionKey } = options
  const key = sessionKeyOf(agent, sessionKey)

  if (!keepSession) {
    const launched = await launchBrowser({ channel, headless })
    const context = await launched.browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
    return { ...launched, context, shared: false, release: () => shutdown(launched.context, launched.browser) }
  }

  // 同一会话串行：上一个 flow 没结束就排队，避免两个 flow 同时操作一个页面。
  const previous = sessions.get(key)
  if (previous?.lock) await previous.lock

  let entry = sessions.get(key)
  // 只有调用方**明确指定**了不同通道才关旧的。entry.channel 是实际用的通道（如 'chrome'），
  // 调用方没指定时 channel 是 undefined——之前拿这两个直接比，每次都判成「通道变了」，
  // 第二个 flow 永远拿不到缓存（实测：登录 4 次，复用完全没生效）。
  if (entry && channel && entry.channel && channel !== entry.channel) {
    await closeSession(key)
    entry = undefined
  }
  if (!entry) {
    const launched = await launchBrowser({ channel, headless })
    const context = await launched.browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true })
    entry = { ...launched, context, lastUsed: Date.now(), timer: undefined, lock: undefined }
    sessions.set(key, entry)
  }
  const current = entry
  current.lastUsed = Date.now()
  if (current.timer) clearTimeout(current.timer)
  current.timer = setTimeout(() => { closeSession(key).catch(() => {}) }, IDLE_MS)
  current.timer.unref?.()

  let unlock
  current.lock = new Promise((resolve) => { unlock = resolve })
  return {
    browser: current.browser,
    context: current.context,
    channel: current.channel,
    shared: true,
    release: async () => {
      // 不关浏览器，只解锁让下一个 flow 能用
      current.lastUsed = Date.now()
      unlock()
      current.lock = undefined
    },
  }
}

async function shutdown(context, browser) {
  await context?.close().catch(() => {})
  await browser?.close().catch(() => {})
}

/**
 * 显式关闭会话（切账号、登出时用）。
 * @param {object} [agent] 执行工具的 agent。
 * @param {string} [sessionKey] 显式会话键。
 */
export async function releaseSession(agent, sessionKey) {
  // 不等锁：调用方（runFlow 的 finally）已经 release 过自己的锁。
  // 若还有别的 flow 在跑（并行 misuse），关掉它的浏览器会让它报错返回——这是正确的行为，
  // 比「等一个永远不会解的锁」好。之前这里 await entry.lock 导致自锁死锁。
  await closeSession(sessionKeyOf(agent, sessionKey))
}

/** 当前缓存的会话数（测试用）。 */
export function sessionCount() {
  return sessions.size
}

/**
 * 记住/读取「这个会话是谁登录的」。
 *
 * 不读页面上的显示名——禅道首页不暴露账号，实测读到空串，守卫形同虚设，
 * 真串了账号（用普通账号打开管理员后台页）也拦不住。
 * 登录态的本质是 cookie；登录成功后由工具自己把账号名记在 context 上，这是可靠的。
 * @param {import('playwright-core').BrowserContext} context 会话。
 * @param {string} [account] 传入则记录；不传则读取。
 * @returns {string|undefined} 读取时的账号名。
 */
export function sessionAccount(context, account) {
  if (account !== undefined) {
    context.__dshTesterAccount = account
    return undefined
  }
  return context.__dshTesterAccount ?? ''
}

/**
 * 列出当前缓存的会话：谁持有、持有多久、是否正在跑 flow。
 *
 * 为什么需要：实测并行派了 3 个测试角色，其中 2 个卡在最后一条 flow 上 11 分钟，
 * 主 agent 没有任何办法看出来「谁卡了」。有了这个视图，5 分钟没动静就能去查。
 * @returns {Array<{key: string, channel: string, idleMs: number, busy: boolean, busyMs: number}>} 会话列表。
 */
export function listSessions() {
  const now = Date.now()
  return [...sessions.entries()].map(([key, entry]) => ({
    key: key.replace(/^session:/, ''),
    channel: entry.channel,
    idleMs: now - entry.lastUsed,
    busy: Boolean(entry.lock),
    busyMs: entry.lock ? now - entry.lastUsed : 0,
  }))
}
