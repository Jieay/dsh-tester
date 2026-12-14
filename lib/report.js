/**
 * Markdown reports for one test run.
 *
 * The same formatter feeds two consumers:
 *   - the tool result, where screenshot paths must stay absolute so the model and
 *     the UI can act on them;
 *   - the `report.md` written next to the evidence, where paths must be relative
 *     to that file so the document renders in an editor or on a code host.
 *
 * Keeping one formatter prevents the two from drifting apart.
 * @module @jieay/dsh-tester/report
 */

import { basename } from 'node:path'

/**
 * Format a timestamp for the report header.
 * @param {Date} date the moment of the run.
 * @returns {string} `YYYY-MM-DD HH:mm:ss` in local time.
 */
export function reportTime(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * Build the screenshot reference for one mode.
 * @param {boolean} inFolder whether the output is a file inside the evidence folder.
 * @param {string} path the absolute screenshot path.
 * @param {string} label a human label for the image.
 * @returns {string} a markdown line referencing the screenshot.
 */
function screenshotRef(inFolder, path, label) {
  if (!path) return ''
  const target = inFolder ? basename(path) : path
  return inFolder ? `![${label}](${target})` : `- 截图：${target}`
}

/**
 * Format an audit report.
 * @param {object} report the audit result.
 * @param {object} [options] rendering options.
 * @param {boolean} [options.inFolder] emit relative screenshot paths and image embeds.
 * @param {Date} [options.generatedAt] the moment the report was produced.
 * @returns {string} markdown text.
 */
export function auditReportMarkdown(report, options = {}) {
  const inFolder = options.inFolder === true
  const lines = [`# 页面审计：${report.ok ? '通过' : '发现问题'}`, '']

  if (inFolder) {
    lines.push(`- 时间：${reportTime(options.generatedAt)}`)
    lines.push(`- 浏览器：${report.browser}`)
    lines.push(`- 页面：${report.summary.pages} 个，失败 ${report.summary.failed} 个`)
    if (report.setup && !report.setup.ok) lines.push(`- 前置步骤：失败（${report.setup.detail}）`)
    lines.push('')
  } else {
    lines.push(`浏览器 ${report.browser} · 页面 ${report.summary.pages} 个 · 失败 ${report.summary.failed} 个`)
    if (!report.setup.ok) lines.push(`\n前置步骤失败：${report.setup.detail}`)
  }

  lines.push('', inFolder
    ? '| 页面 | 状态 | 结果 | 关键证据 | 截图 |'
    : '| 页面 | 状态 | 结果 | 关键证据 |')
  lines.push(inFolder ? '| --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- |')

  for (const page of report.pages) {
    const problems = []
    // 空文档是根因，白屏只是它的表现，两者同时列会让人以为是两个问题。
    if (page.whiteScreen && !page.emptyDocument) problems.push('白屏')
    if (page.errorOverlay) problems.push(`错误覆盖层 ${page.errorOverlay}`)
    if (page.pageErrors.length) problems.push(`未捕获异常 ${page.pageErrors.length}`)
    if (page.httpErrors.length) problems.push(`HTTP 错误 ${page.httpErrors.length}`)
    if (page.navigationError) problems.push('导航失败')
    if (page.redirectedToLogin) problems.push('跳到登录页（会话未登录）')
    if (page.emptyDocument) problems.push(`服务端返回空文档（${page.docBytes} 字节）`)
    if (page.consoleErrors.length) problems.push(`console.error ${page.consoleErrors.length}`)
    // 失败请求也算证据：哪怕是被导航打断的 ERR_ABORTED，也不该在摘要里显示为「—」，
    // 否则读者会以为这页毫无异常，而 audit.json 里其实有记录。
    if (page.failedRequests.length) problems.push(`失败请求 ${page.failedRequests.length}`)
    const cells = [page.url, page.status, page.ok ? '通过' : '失败', problems.join('；') || '—']
    if (inFolder) cells.push(page.screenshot ? `[查看](${basename(page.screenshot)})` : '—')
    lines.push(`| ${cells.join(' | ')} |`)
  }

  const broken = report.pages.filter((page) => !page.ok)
  if (broken.length > 0) {
    lines.push('', '## 失败页面证据')
    for (const page of broken) {
      lines.push('', `### ${page.url}`)
      lines.push(`- 标题：${page.title || '(空)'}；正文长度 ${page.textLength}`
        + (page.frameCount > 0
          ? `（顶层 ${page.topTextLength} 字 + ${page.frameCount} 个 iframe 内 ${page.textLength - page.topTextLength} 字）`
          : ''))
      if (page.emptyDocument) {
        lines.push(`- **服务端返回空文档**：HTTP ${page.status}，但响应体只有 ${page.docBytes} 字节`)
        if (page.pageErrors.length + page.httpErrors.length + page.failedRequests.length === 0) {
          lines.push('  → 这不是前端脚本的问题。该 URL 在服务端就没有内容，最常见的原因是路径/参数不对')
          lines.push('  （路由猜错、缺必需的上下文参数），或这个页面必须先通过应用内导航进入。')
        } else {
          lines.push('  → 文档本身几乎没有内容，但页面还有加载失败或其它错误（见下）。先排查这些，不要直接改 URL 参数')
        }
      } else if (page.whiteScreen) {
        lines.push(page.pageErrors.length || page.httpErrors.length || page.failedRequests.length
          ? '- 判定白屏：页面没有可见内容，且有脚本异常或资源加载失败（见下）——这是前端或部署问题，不是 URL/参数不对'
          : '- 判定白屏：页面没有可见内容，通常是脚本报错或根组件未挂载')
      }
      if (page.errorOverlay) lines.push(`- 框架错误覆盖层：${page.errorOverlay}`)
      if (page.navigationError) lines.push(`- 导航失败：${page.navigationError}`)
      if (page.redirectedToLogin) {
        lines.push(`- **落在登录页**：实际 URL 是 ${page.finalUrl}`)
        lines.push('  → 这页的检查结果不可信：审计会话没有登录态，测到的是登录页而不是业务页。请检查 setupSteps 是否真的等到了登录完成。')
      }
      for (const error of page.pageErrors) lines.push(`- 未捕获异常：${error}`)
      for (const error of page.httpErrors) lines.push(`- HTTP：${error}`)
      for (const error of page.failedRequests) lines.push(`- 请求失败：${error}`)
      for (const error of page.consoleErrors) lines.push(`- console.error：${error}`)
      if (page.screenshot) {
        const ref = screenshotRef(inFolder, page.screenshot, `${page.url} 截图`)
        lines.push(`- 截图：${basename(page.screenshot)}`)
        if (inFolder) lines.push('', ref)
      }
    }
  }

  const dropped = report.pages.reduce((total, page) => total + page.omitted, 0)
  if (dropped) lines.push('', `（另有 ${dropped} 条证据因长度上限未展示）`)
  if (inFolder) {
    lines.push('', '---', '', '同目录下的 `audit.json` 是这次运行的完整结构化证据。')
  } else {
    lines.push('', `证据目录：${report.artifactsDir}`)
  }
  return lines.join('\n')
}

/**
 * Format a journey report.
 * @param {object} report the flow result.
 * @param {object} [options] rendering options; see {@link auditReportMarkdown}.
 * @returns {string} markdown text.
 */
export function flowReportMarkdown(report, options = {}) {
  const inFolder = options.inFolder === true
  const lines = [`# 流程测试：${report.ok ? '通过' : '失败'}`, '']

  if (inFolder) {
    lines.push(`- 时间：${reportTime(options.generatedAt)}`)
    lines.push(`- 起点：${report.url}`)
    lines.push(`- 浏览器：${report.browser}`)
    lines.push(`- 步骤：通过 ${report.passed} 步 / 失败 ${report.failed} 步`)
    lines.push('')
  } else {
    lines.push(`起点 ${report.url} · 浏览器 ${report.browser} · 通过 ${report.passed} 步 / 失败 ${report.failed} 步`)
  }

  const withShot = report.steps.some((step) => step.screenshot)
  lines.push('', withShot ? '| # | 动作 | 结果 | 说明 | 截图 |' : '| # | 动作 | 结果 | 说明 |')
  lines.push(withShot ? '| --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- |')
  const scripts = []
  for (const step of report.steps) {
    if (step.script) scripts.push(step)
    const cells = [step.index, step.action === 'script' ? `script\`${step.script?.saveAs ?? ''}\`` : step.action, step.ok ? '通过' : '失败', step.detail.replace(/\|/g, '\\|')]
    if (withShot) {
      cells.push(step.screenshot ? `[查看](${inFolder ? basename(step.screenshot) : step.screenshot})` : '—')
    }
    lines.push(`| ${cells.join(' | ')} |`)
  }

  if (scripts.length > 0) {
    lines.push('', '## 逃生通道（script）')
    lines.push('', '以下步骤原语搞不定，用了 Playwright 脚本。「为什么」是经验沉淀的依据。')
    for (const step of scripts) {
      lines.push('', `### ${step.script.saveAs} · ${step.ok ? '通过' : '失败'}`)
      lines.push('', `**为什么原语不行**：${step.script.reason}`)
      lines.push('', '<details><summary>脚本</summary>', '', '```js', step.script.code.trim(), '```', '', '</details>')
    }
  }
  if (report.whiteScreen) lines.push('', '页面当前处于白屏状态。')

  const problems = [
    ...report.pageErrors.map((error) => `未捕获异常：${error}`),
    ...report.httpErrors.map((error) => `HTTP：${error}`),
    ...report.failedRequests.map((error) => `请求失败：${error}`),
    ...report.consoleErrors.map((error) => `console.error：${error}`),
  ]
  if (problems.length > 0) {
    lines.push('', '## 页面证据')
    for (const problem of problems) lines.push(`- ${problem}`)
  }

  if (report.screenshot) {
    // 失败时这张图是「失败现场」，不是「最终结果」——文案必须跟着变，
    // 否则读者会把一张失败截图当成流程跑完的证据。
    const failed = report.steps.find((step) => !step.ok)
    const label = failed ? `失败现场（第 ${failed.index} 步 ${failed.action}）` : '最终状态'
    if (inFolder) {
      lines.push('', `截图：${basename(report.screenshot)}（${label}）`, '', screenshotRef(true, report.screenshot, label))
    } else {
      lines.push('', `截图：${report.screenshot}（${label}）`)
    }
  }
  if (report.omitted) lines.push(`（另有 ${report.omitted} 条证据因长度上限未展示）`)

  if (inFolder) {
    lines.push('', '---', '', '同目录下的 `flow.json` 是这次运行的完整结构化证据。')
  } else {
    lines.push('', `证据目录：${report.artifactsDir}`)
  }
  return lines.join('\n')
}

/**
 * Format a DOM query report.
 * @param {object} report the query result.
 * @param {object} [options] rendering options; see {@link auditReportMarkdown}.
 * @returns {string} markdown text.
 */
export function queryReportMarkdown(report, options = {}) {
  const inFolder = options.inFolder === true
  const modeLabel = { selector: '选择器', text: '文本', interactive: '可交互元素' }[report.mode] ?? report.mode
  const lines = [`# DOM 查询：${modeLabel}`, '']

  const facts = [
    `- 请求：${report.url}`,
    `- 落点：${report.finalUrl}`,
    `- 状态：HTTP ${report.status}${typeof report.docBytes === 'number' ? `，DOM ${report.docBytes} 字节` : ''}`,
    `- frame：${report.frameCount} 个，命中 ${report.totalMatches} 处`,
  ]
  if (report.setup && !report.setup.ok) facts.push(`- 前置步骤失败：${report.setup.detail}`)
  if (report.navigationError) facts.push(`- 导航失败：${report.navigationError}`)
  lines.push(...facts, '')

  if (report.mode === 'interactive') {
    lines.push('未指定 selector / text，下面是页面里的可交互元素（可直接用作 `target`）：', '')
  }

  if (report.items.length === 0) {
    lines.push(report.mode === 'selector'
      ? '**该选择器在所有 frame 里都没有命中**。换个思路：用 `text` 查关键字，或不传参数看可交互元素轮廓。'
      : report.mode === 'text'
        ? '**没有元素包含这段文本**。注意正文可能在 iframe 里——上面的 frame 列表可确认哪些 frame 读到了内容。'
        : '页面里没有找到可交互元素（可能是空文档或纯图形页面）。')
  } else {
    lines.push('| frame | 标签 | 选择器 | 唯一 | 文本 | 尺寸 | 可见 |', '| --- | --- | --- | --- | --- | --- | --- |')
    for (const item of report.items) {
      const text = (item.text ?? '').replace(/\|/g, '\\|').slice(0, 60) || '—'
      const size = `${item.rect[2]}x${item.rect[3]}`
      // 「唯一」列必须渲染：选择器不唯一时定位会点到别的元素（实测踩过，页面直接跳走）。
      const unique = item.selectorMatches === -1
        ? '无法判定'
        : item.selectorMatches === 1 ? '唯一' : `${item.selectorMatches} 处`
      lines.push(`| ${item.frame} | ${item.tag} | \`${item.selector.replace(/\|/g, '\\|')}\` | ${unique} | ${text} | ${size} | ${item.visible ? '是' : '否'} |`)
    }
    lines.push('')
    lines.push('「选择器」列可直接放进 `target`。**「唯一」列不是「唯一」时，复用时要带上 `frame: N`**'
      + '（否则可能在别的 frame 或同文档其他节点命中，点错元素）。')
    const ambiguous = report.items.filter((item) => typeof item.selectorMatches === 'number' && item.selectorMatches > 1)
    if (ambiguous.length > 0) {
      lines.push('', `⚠️ 有 ${ambiguous.length} 个选择器在本文档内不唯一：`
        + ambiguous.map((item) => `\`${item.selector}\`（${item.selectorMatches} 处）`).join('、'))
    }
  }

  if (report.frames.length > 1) {
    lines.push('', `## frame 明细（命中集中在 frame ${report.matchedFrames.length > 0 ? report.matchedFrames.join('、') : '无'}）`,
      '', '| # | URL | 正文字数 | 命中 |', '| --- | --- | --- | --- |')
    for (const frame of report.frames) {
      lines.push(`| ${frame.index} | ${frame.url} | ${frame.textLength} | ${frame.count}${frame.error ? `（${frame.error}）` : ''} |`)
    }
    lines.push('', '正文在 iframe 里时，选择器会跨 frame 查找，不需要你写 frame 前缀。')
  }

  if (report.screenshot) {
    if (inFolder) {
      lines.push('', `截图：${basename(report.screenshot)}`, '', screenshotRef(true, report.screenshot, '页面截图'))
    } else {
      lines.push('', `截图：${report.screenshot}`)
    }
  }
  if (inFolder) {
    lines.push('', '---', '', '同目录下的 `query.json` 是这次查询的完整结构化结果。')
  } else {
    lines.push('', `证据目录：${report.artifactsDir}`)
  }
  return lines.join('\n')
}
