/**
 * DOM 查询：给测试 Agent 一个「看清页面结构」的手段。
 *
 * 为什么需要它：真实任务日志里，测试员只能凭截图和猜测写选择器——
 * `[data-type="dtable"] .datatable-header-cell:has-text("ID")` 这种猜错的写法，
 * 每次都要等 15 秒超时才失败，7 个子任务、33 次浏览器调用里大量时间耗在这里。
 * 有了这个工具，它可以先查到真实 DOM，再写一次就对的流程。
 *
 * 三种用法：
 *   - 给 `selector`：试探这个选择器在各 frame 里命中多少、命中什么
 *   - 给 `text`：找出文本含该字符串的元素，并给出可直接用的选择器
 *   - 都不给：返回页面「可交互元素」轮廓（链接、按钮、输入框、表头），用于发现选择器
 * @module @jieay/dsh-tester/query
 */

/** 单个结果里文本的最大长度。 */
const TEXT_CAP = 120
/** 默认最多返回多少条。 */
const DEFAULT_LIMIT = 20

/**
 * 在**一个 frame 内**执行的采集函数。
 *
 * 注意：这个函数会被序列化后注入页面，所以不能引用外部变量。
 * @param {object} options 查询参数。
 * @returns {object} 该 frame 的查询结果。
 */
function collectInFrame(options) {
  const TEXT_CAP = 120
  const LIMIT = options.limit

  /** 给元素生成一个可用于 Playwright 的选择器。 */
  const selectorFor = (el) => {
    if (el.id) return `#${CSS.escape(el.id)}`
    const attr = ['data-type', 'data-name', 'name', 'type', 'role', 'aria-label']
      .find((name) => el.getAttribute(name))
    if (attr) {
      const value = el.getAttribute(attr)
      const candidate = `${el.tagName.toLowerCase()}[${attr}="${value}"]`
      if (document.querySelectorAll(candidate).length === 1) return candidate
    }
    const cls = (el.className && typeof el.className === 'string')
      ? el.className.trim().split(/\s+/).filter((c) => !/^(is-|has-|js-)/.test(c)).slice(0, 2)
      : []
    if (cls.length > 0) {
      const candidate = `${el.tagName.toLowerCase()}.${cls.map((c) => CSS.escape(c)).join('.')}`
      if (document.querySelectorAll(candidate).length === 1) return candidate
    }
    // 退化到 :nth-of-type 路径。必须校验「在本文档里唯一」，否则调用方 .first()
    // 会点到别的元素——实测就因此点错链接、页面直接跳走。
    const path = (depth) => {
      const parts = []
      let node = el
      for (let level = 0; node && node.nodeType === 1 && level < depth; level += 1) {
        const tag = node.tagName.toLowerCase()
        const siblings = node.parentElement
          ? Array.from(node.parentElement.children).filter((c) => c.tagName === node.tagName)
          : []
        parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag)
        node = node.parentElement
      }
      return parts.join(' > ')
    }
    for (const depth of [4, 6, 8]) {
      const candidate = path(depth)
      if (candidate && document.querySelectorAll(candidate).length === 1) return candidate
    }
    // 仍然不唯一：用文本精确匹配（Playwright 的 text= 选择器），可读性也更好。
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
    if (text && text.length <= 40) return `text=${JSON.stringify(text)}`
    return path(8)
  }

  /** 元素摘要。 */
  const describe = (el, matchedBy) => {
    const rect = el.getBoundingClientRect()
    const style = window.getComputedStyle(el)
    return {
      matchedBy,
      tag: el.tagName.toLowerCase(),
      selector: selectorFor(el),
      text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, TEXT_CAP),
      id: el.id || '',
      classes: (typeof el.className === 'string' && el.className.trim())
        ? el.className.trim().split(/\s+/).slice(0, 4).join(' ')
        : '',
      rect: [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)],
      visible: rect.width > 0 && rect.height > 0
        && style.visibility !== 'hidden' && style.display !== 'none',
      // 该选择器在本文档的命中数：>1 说明不唯一，需更具体的路径或配合 frame。
      // text="..." 不是 CSS，querySelectorAll 校验不了，改为统计「精确文本相同的可见元素」个数，
      // 这样模型在两种情况下都能判断「这个选择器是否安全」。
      selectorMatches: (() => {
        const sel = selectorFor(el)
        try {
          return document.querySelectorAll(sel).length
        } catch {
          const needle = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
          if (!needle) return -1
          return Array.from(document.querySelectorAll('body *')).filter((node) => {
            if (!node.getClientRects().length) return false
            return (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim() === needle
          }).length
        }
      })(),
    }
  }

  const result = { url: location.href, title: document.title, textLength: (document.body ? document.body.innerText.length : 0), items: [] }

  if (options.selector) {
    let nodes = []
    try {
      nodes = Array.from(document.querySelectorAll(options.selector))
    } catch (error) {
      return { ...result, error: `无效的选择器：${String(error && error.message ? error.message : error)}` }
    }
    result.count = nodes.length
    result.items = nodes.slice(0, LIMIT).map((el) => describe(el, 'selector'))
    return result
  }

  if (options.text) {
    const needle = options.text.toLowerCase()
    // 排除非渲染元素：script/style 的源码里也含各种字词，会把结果淹没。
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE', 'SVG'])
    const all = Array.from(document.querySelectorAll('body *')).filter((el) => {
      if (SKIP.has(el.tagName)) return false
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    const matches = all.filter((el) => {
      const own = (el.innerText || el.textContent || '').toLowerCase()
      return own.includes(needle)
    })
    // 只要最深的匹配元素：父元素也会命中，但写选择器时用最具体的那个更可靠。
    const deepest = matches.filter((el) => !matches.some((other) => other !== el && el.contains(other)))
    result.count = deepest.length
    result.items = deepest.slice(0, LIMIT).map((el) => describe(el, 'text'))
    return result
  }

  // 都不给：返回可交互元素轮廓，用来发现选择器。
  const interactive = Array.from(document.querySelectorAll(
    'a[href], button, input, select, textarea, [role="button"], [role="tab"], th, [class*="header-cell"]',
  ))
  result.count = interactive.length
  result.items = interactive.slice(0, LIMIT).map((el) => describe(el, 'interactive'))
  return result
}

/**
 * 汇总多个 frame 的结果。
 * @param {Array<{index: number, url: string, result: object}>} perFrame 每个 frame 的结果。
 * @param {number} limit 最多返回多少条。
 * @returns {object} 汇总结果。
 */
function summarize(perFrame, limit) {
  const frames = perFrame.map((entry) => ({
    index: entry.index,
    url: entry.result.url,
    title: entry.result.title,
    textLength: entry.result.textLength,
    count: entry.result.count ?? 0,
    error: entry.result.error,
  }))
  const withMatches = perFrame.filter((entry) => (entry.result.count ?? 0) > 0)
  const items = []
  for (const entry of withMatches) {
    for (const item of entry.result.items) {
      if (items.length >= limit) break
      items.push({ ...item, frame: entry.index })
    }
  }
  return {
    frameCount: perFrame.length,
    totalMatches: perFrame.reduce((sum, entry) => sum + (entry.result.count ?? 0), 0),
    matchedFrames: withMatches.map((entry) => entry.index),
    frames,
    items,
  }
}

/**
 * 在页面上执行一次 DOM 查询。
 * @param {import('playwright-core').Page} page 页面。
 * @param {object} options 查询参数。
 * @param {string} [options.selector] 试探的 CSS 选择器。
 * @param {string} [options.text] 要查找的文本。
 * @param {number} [options.limit] 最多返回条数。
 * @returns {Promise<object>} 汇总结果。
 */
export async function queryPage(page, options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LIMIT
  const payload = { selector: options.selector, text: options.text, limit }
  const perFrame = []
  const frames = page.frames()
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index]
    try {
      const result = await frame.evaluate(collectInFrame, payload)
      perFrame.push({ index, url: frame.url(), result })
    } catch (error) {
      perFrame.push({
        index,
        url: frame.url(),
        result: { url: frame.url(), title: '', textLength: 0, count: 0, items: [], error: String(error?.message ?? error) },
      })
    }
  }
  return summarize(perFrame, limit)
}