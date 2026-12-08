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
  if (v.count === 0) return `# 测试经验：无\n\n目录 ${v.dir} 里还没有和本次相关的经验。\n这是第一次测这个对象，或者之前的经验没写进来。`
  const lines = [`# 测试经验：${v.count} 条相关`, '']
  for (const it of v.items) {
    lines.push(`## ${it.slug}（${it.entries} 条）`, '', it.content.trim(), '', `文件：${it.path}`, '')
  }
  return lines.join('\n')
}
