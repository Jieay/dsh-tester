/**
 * index.js 和 knowledge.js 共用的小工具。
 *
 * 放在独立模块而不是让 knowledge.js 从 index.js 导入：DSH 的加载器解析
 * `@jieay/dsh-tester/knowledge` 时，它内部的 `./index.js` 再导入拿到的模块实例
 * 和 `@jieay/dsh-tester` 主入口不是同一份，导出对不上（实测报
 * "does not provide an export named 'renderKnowledge'"）。两个入口都从 lib/ 拿，就没有这层耦合。
 * @module @jieay/dsh-tester/lib/shared
 */

/**
 * 取某个 agent 的工作目录，拿不到就用进程目录。
 * @param {object} ctx 插件上下文。
 * @param {object} [agent] 执行工具的 agent。
 * @returns {string} 目录绝对路径。
 */
export function workingDirectoryOf(ctx, agent) {
  try {
    if (agent) return ctx.workingDirectory.get(agent.session)
  } catch {
    // Fall through to the process directory when the service is unavailable.
  }
  return process.cwd()
}

/**
 * 把经验列表渲染成模型能快速扫的文本。
 * @param {object} v web_knowledge 的 read 结果。
 * @returns {string} markdown。
 */
export function renderKnowledge(v) {
  const setup = renderProjectSetup(v.projectSetup)
  if (v.count === 0) return `${setup}# 测试经验：无\n\n目录 ${v.dir} 里还没有和本次相关的经验。\n这是第一次测这个对象，或者之前的经验没写进来。`
  const lines = [`# 测试经验：${v.count} 条相关`, '']
  for (const it of v.items) {
    lines.push(`## ${it.slug}（${it.entries} 条）`, '', it.content.trim(), '', `文件：${it.path}`, '')
  }
  return setup + lines.join('\n')
}

/**
 * 渲染只读的项目验证规则检测提示。ready 时不打扰模型。
 * @param {object} [setup] projectSetup 检测结果。
 * @returns {string} markdown 前缀。
 */
export function renderProjectSetup(setup) {
  if (!setup || setup.status === 'ready') return ''
  const title = setup.status === 'missing' ? '项目验证规则：未初始化' : '项目验证规则：可能不完整'
  return [
    `## ${title}`,
    '',
    `AGENTS.md：${setup.agentsPath}`,
    `缺少：${setup.missing.join('、')}`,
    setup.hint,
    '本次检测是只读的，没有修改项目文件，也不阻塞测试。',
    '',
  ].join('\n')
}

/**
 * 本进程首次看到每个经验文件的时间。之后 mtime 比它新 = 运行期间有人写了经验。
 * @type {Map<string, number>}
 */
const firstSeen = new Map()

/**
 * 渲染待确认的经验提议清单。
 * @param {object} v web_knowledge 的 inbox 结果。
 * @returns {string} markdown。
 */
export function renderInbox(v) {
  if (v.count === 0) return '# 待确认的经验提议：无\n\n所有提议都已处理，或者还没有人登记。'
  const lines = [`# 待确认的经验提议：${v.count} 条`, '', '逐条决定：采纳的先 `mode: write` 写入正式经验，再 `mode: resolve` 勾掉；不采纳的直接 resolve 并写明原因。', '']
  for (const it of v.items) {
    lines.push(`## ${it.title}`, '', it.raw, '', `id: \`${it.id}\``, '')
  }
  return lines.join('\n')
}

/**
 * 渲染跨文件经验检索结果。
 * @param {object} v web_knowledge 的 search 结果。
 * @returns {string} markdown。
 */
export function renderKnowledgeSearch(v) {
  if (v.count === 0) return `# 经验检索：未找到「${v.query}」\n\n可以换个关键词（控件名 / 症状 / 报错原文），或把新经验用 propose 登记。`
  const lines = [`# 经验检索：${v.query}（${v.count} 条）`, '']
  for (const it of v.items) {
    lines.push(`## ${it.title}`, '', `来源文件：${it.slug}.md · 复用级别：${it.level === 'high' ? '高复用' : '普通'}${it.verifiedAt ? ` · 验证于：${it.verifiedAt}` : ''}`, '', it.content.trim(), '', `文件：${it.path}`, '')
  }
  return lines.join('\n')
}

/**
 * 给报告附一句「经验库有更新」的提示。
 *
 * 为什么要这个：并行派了 3 个测试角色，各自踩坑、各自写经验，互相看不见。
 * 实测 G1 在 15:39 读到的是旧版 story-view，16:16 才读到新版——中间 37 分钟在踩已经被人解决的坑。
 * 工具层做：flow 返回时若发现相关经验文件在本次运行期间变过，提醒模型「重新读」。
 * @param {object} report 工具报告（会被原地修改，加 knowledgeHint 字段）。
 * @param {Array<{path: string, updatedAt: number, slug: string}>} knowledge relevantKnowledge 的返回。
 * @returns {void}
 */
export function hintKnowledgeUpdate(report, knowledge) {
  if (!Array.isArray(knowledge) || knowledge.length === 0) return
  const changed = []
  for (const entry of knowledge) {
    if (!entry?.path || !entry.updatedAt) continue
    const seen = firstSeen.get(entry.path)
    if (seen === undefined) {
      firstSeen.set(entry.path, entry.updatedAt)
      continue
    }
    if (entry.updatedAt > seen) {
      firstSeen.set(entry.path, entry.updatedAt)
      changed.push(entry.slug)
    }
  }
  if (changed.length > 0) {
    report.knowledgeHint = `经验库在本次运行期间有更新：${[...new Set(changed)].join('、')}。并行测试的其他角色可能已经踩过你正在踩的坑，先 web_knowledge 重读再继续。`
  }
}
