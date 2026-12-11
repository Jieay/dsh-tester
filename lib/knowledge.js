/**
 * 项目级测试经验：`.dsh-tester/knowledge/`。
 *
 * 为什么要有这个目录：测试角色每次从零开始，同一个坑不同的人踩一遍。
 * 实测里一个角色花 25 分钟搞清楚了禅道 picker 怎么点，这个知识只留在它的会话日志里，
 * 下一个角色遇到同样组件又得从零搭。
 *
 * 设计取舍（和用户 grill 过）：
 *   - 放 `.dsh-tester/knowledge/` 而不是 AGENTS.md：AGENTS.md 是所有 agent 读的项目约定，
 *     测试经验很具体（「picker 要先点 .picker-menu-list」），塞进去会越来越长，
 *     写代码的 agent 每次也要读这些和它无关的内容。
 *   - 按被测对象分文件（路由 slug），不按组件类型：「picker」在不同项目长得不一样，
 *     跨项目复用价值低；按「我在测什么」找最符合查找路径。
 *   - 每条经验固定三段：为什么原语不行 / 怎么做 / 验证于（版本 + 来源报告）。
 *     「验证于」是为了失败时判断「是不是过时了」。
 *   - 提交到 git；产物（test-reports/）不提交。
 * @module @jieay/dsh-tester/knowledge
 */

import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 目录名。 */
export const KNOWLEDGE_DIR = 'knowledge'
/** README 文件名，永远存在。 */
export const README = 'README.md'
/**
 * 待确认的经验提议清单。
 *
 * 为什么需要：实测 7 个测试角色各自在报告末尾提议经验，主 agent 同时要处理 bug、发版、
 * 派下一轮，最后一次性写经验时漏了 3 条——漏的恰恰是最痛的（G1 在 userpicker 上卡了 10 分钟）。
 * 提议不该只躺在报告里；登记到一个地方，主 agent 看清单就不会漏。
 */
export const INBOX = 'inbox.md'

/**
 * 每个知识文件一条写队列。
 *
 * 实测 2 个测试角色并行 propose：8 条并发只剩 1 条。原因是「读全文 → 追加 → 写回」
 * 不是原子的，后读到的旧内容把先写入的覆盖掉。同一 DSH 进程里所有子代理共享这个队列，
 * 因此按文件串行化整个读改写过程即可，不需要引入文件锁和锁残留清理。
 * @type {Map<string, Promise<unknown>>}
 */
const writeQueues = new Map()

/**
 * 把对一个知识文件的读改写串行化。
 * @param {string} path 文件绝对路径。
 * @param {() => Promise<any>} work 实际写操作。
 * @returns {Promise<any>} 写操作结果。
 */
function serializeWrite(path, work) {
  const previous = writeQueues.get(path) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(work)
  writeQueues.set(path, next)
  return next.finally(() => {
    if (writeQueues.get(path) === next) writeQueues.delete(path)
  })
}

/** README 模板：说明用途 + 格式，让目录「看起来有人在维护」而不是「忘了删的空文件夹」。 */
const README_TEXT = `# 测试经验

这个目录存**本项目**的测试经验和可复用片段。每次测试先读这里，遇到原语搞不定的东西先查有没有现成的。

## 什么时候读

- 测试计划阶段：看被测 URL 对应的文件（如 \`bi-browse.md\` 对应 \`m=biall&f=browse\`）
- 原语（click / fill / select / expect*）失败后、写 script 之前

## 什么时候写

测试报告末尾列「建议新增的经验」，**经确认后**再写进来（模式一问用户，模式二问主 agent）。
不要直接写——这是项目文件，不是产物。

## 格式

一个被测对象一个文件，文件名用路由的 slug。每条经验一个小节，固定三段：

\`\`\`markdown
## <一句话说明这是什么问题>

**为什么原语不行**：<-picker 是弹出层 / canvas 没有DOM / …>

**怎么做**：
\`\`\`js
// 可直接放进 web_flow 的 script 动作
async ({ page, frame }) => { ... }
\`\`\`

**验证于**：<被测系统版本>，<日期> · 来源：<报告目录名>
\`\`\`

## 经验不是真理

它是「上次这样行」。照着做失败了，先怀疑经验过时——看「验证于」里的版本和日期，
和现在差多少。报告里标注「这条可能过时」并提议更新。

## 现有经验

（还没有。第一条由测试角色在报告里提议。）
`

/**
 * 取项目下的 knowledge 目录。
 * @param {string} workingDirectory 项目根目录。
 * @returns {string} 绝对路径。
 */
export function knowledgeDir(workingDirectory) {
  return join(workingDirectory, '.dsh-tester', KNOWLEDGE_DIR)
}

/**
 * 确保 knowledge/ 和 README 存在。不存在就创建。
 *
 * 每次测试运行时调用（幂等，很快）。第一次测试时目录是空的，README 让模型知道
 * 「这里是要维护的」并给了格式参照，第一次和第一百次的行为才一致。
 * @param {string} workingDirectory 项目根目录。
 * @returns {Promise<string>} knowledge 目录路径。
 */
export async function ensureKnowledge(workingDirectory) {
  const dir = knowledgeDir(workingDirectory)
  await mkdir(dir, { recursive: true })
  const readme = join(dir, README)
  if (!existsSync(readme)) await writeFile(readme, README_TEXT, 'utf8')
  return dir
}

/**
 * 把 URL 转成经验文件名的 slug。
 *
 * 禅道 \`index.php?m=biall&f=browse\` → \`biall-browse\`；
 * 普通 SPA \`/orders/123\` → \`orders\`（去掉数字 id）。
 * 没有路径只有域名时用 \`root\`。
 * @param {string} url 页面地址。
 * @returns {string} slug。
 */
export function slugOf(url) {
  try {
    const u = new URL(url)
    const m = u.searchParams.get('m')
    const f = u.searchParams.get('f')
    if (m && f) return `${m}-${f}`.toLowerCase().replace(/[^a-z0-9-]/g, '')
    const segs = u.pathname.split('/').filter((s) => s && !/^\d+$/.test(s) && !/\.(html?|php)$/.test(s))
    return (segs[0] ?? 'root').toLowerCase().replace(/[^a-z0-9-]/g, '') || 'root'
  } catch {
    return 'root'
  }
}

/**
 * 列出 knowledge/ 里和一组 URL 相关的经验文件。
 *
 * 供测试角色在「理解阶段」读取。返回每个文件的路径、slug 和前几行摘要，
 * 让模型一眼判断「这条和我现在测的像不像」。
 * @param {string} workingDirectory 项目根目录。
 * @param {string[]} urls 本次要测的 URL。
 * @returns {Promise<Array<{slug: string, path: string, summary: string, entries: number}>>} 相关文件。
 */
export async function relevantKnowledge(workingDirectory, urls = []) {
  const dir = await ensureKnowledge(workingDirectory)
  const slugs = [...new Set(urls.map(slugOf))]
  const out = []
  for (const slug of slugs) {
    const path = join(dir, `${slug}.md`)
    if (!existsSync(path)) continue
    const text = await readFile(path, 'utf8')
    const headings = [...prioritizeKnowledge(text).matchAll(/^## (.+)$/gm)].map((m) => m[1])
    out.push({ slug, path, entries: headings.length, summary: headings.slice(0, 5).join(' / '), updatedAt: (await stat(path)).mtimeMs })
  }
  // 没有 slug 匹配的，把目录里有什么也列出来，模型可以自己判断要不要读
  if (out.length === 0) {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f !== README && f !== INBOX)
    for (const f of files) {
      const path = join(dir, f)
      const text = await readFile(path, 'utf8')
      const headings = [...prioritizeKnowledge(text).matchAll(/^## (.+)$/gm)].map((m) => m[1])
      out.push({ slug: f.replace(/\.md$/, ''), path, entries: headings.length, summary: headings.slice(0, 5).join(' / '), updatedAt: (await stat(path)).mtimeMs })
    }
  }
  return out
}

/**
 * 读取时把高复用经验排到前面，不改文件本身的写入顺序。
 *
 * 经验库长大之后，平铺全文会让真正高频的坑淹没。只调整展示顺序；旧条目没有级别标记，
 * 一律按普通处理。
 * @param {string} text 经验文件原文。
 * @returns {string} 高复用在前的展示文本。
 */
export function prioritizeKnowledge(text, currentVersion = '') {
  const starts = [...text.matchAll(/^## /gm)].map((m) => m.index)
  if (starts.length === 0 || (starts.length < 2 && !currentVersion)) return text
  const current = /^(\d+)\.(\d+)\.(\d+)/.exec(currentVersion)
  const sections = starts.map((start, i) => {
    const body = text.slice(start, starts[i + 1] ?? text.length)
    return {
      text: body,
      high: /\*\*复用级别\*\*：高复用|复用级别：高复用/.test(body),
      verified: /\*\*验证于\*\*：[^\n]*?(\d+\.\d+\.\d+)/.exec(body)?.[1] ?? '',
      index: i,
    }
  })
  sections.sort((a, b) => (a.high === b.high ? a.index - b.index : a.high ? -1 : 1))
  return text.slice(0, starts[0]) + sections.map((s) => {
    // 版本较旧只标「未在当前版本复验」，不等于失效；是否可用仍由实测决定。
    if (!current || !s.verified) return s.text
    const v = /^(\d+)\.(\d+)\.(\d+)/.exec(s.verified)
    if (!v) return s.text
    const older = v.slice(1).some((n, i) => Number(n) < Number(current[i + 1])) &&
      v.slice(1).every((n, i) => Number(n) <= Number(current[i + 1]))
    if (!older) return s.text
    return s.text.replace(/\n/, `\n> ⚠️ 本条验证于 ${s.verified}，当前 ${currentVersion} 未复验（不等于失效）。\n`)
  }).join('')
}

/**
 * 跨正式经验文件检索具体条目。
 *
 * 不维护索引文件：经验经常修订，独立索引容易过期；这里按当前文件即时扫描，
 * 永远与磁盘一致。只搜标题、原因、写法和验证信息，排除 README 与 inbox。
 * @param {string} workingDirectory 项目根目录。
 * @param {string} query 关键词；空白分隔的多个词需同时命中。
 * @param {{limit?: number, currentVersion?: string}} [options] 选项。
 * @returns {Promise<Array<{slug: string, title: string, level: string, verifiedAt: string, path: string, score: number, content: string}>>} 匹配条目。
 */
export async function searchKnowledge(workingDirectory, query, options = {}) {
  const terms = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  const normalize = (s) => s.toLowerCase().replace(/\s+/g, '')
  const dir = await ensureKnowledge(workingDirectory)
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f !== README && f !== INBOX)
  const out = []
  for (const file of files) {
    const path = join(dir, file)
    const text = await readFile(path, 'utf8')
    const starts = [...text.matchAll(/^## /gm)].map((m) => m.index)
    for (let i = 0; i < starts.length; i += 1) {
      const body = text.slice(starts[i], starts[i + 1] ?? text.length)
      const haystack = normalize(body)
      if (!terms.every((term) => haystack.includes(normalize(term)))) continue
      const title = /^## ([^\n]+)/.exec(body)?.[1]?.trim() ?? ''
      const titleHaystack = normalize(title)
      const level = /\*\*复用级别\*\*：高复用|复用级别：高复用/.test(body) ? 'high' : 'normal'
      const verifiedAt = /\*\*验证于\*\*：([^\n]+)/.exec(body)?.[1]?.split(' · 来源')[0]?.trim() ?? ''
      const score = terms.filter((term) => titleHaystack.includes(normalize(term))).length * 4 + (level === 'high' ? 1 : 0)
      out.push({
        slug: file.replace(/\.md$/, ''), title, level, verifiedAt, path, score,
        content: prioritizeKnowledge(body, options.currentVersion),
      })
    }
  }
  out.sort((a, b) => b.score - a.score || (a.level === b.level ? 0 : a.level === 'high' ? -1 : 1) || a.title.localeCompare(b.title))
  return out.slice(0, Math.max(1, Math.min(Number(options.limit) || 10, 20)))
}

/**
 * 登记一条经验提议到 inbox.md（待确认清单）。只登记，不写进正式经验。
 * @param {string} workingDirectory 项目根目录。
 * @param {object} entry 提议（字段同 appendKnowledge，外加可选 who）。
 * @returns {Promise<string>} inbox 路径。
 */
export async function proposeKnowledge(workingDirectory, entry) {
  const dir = await ensureKnowledge(workingDirectory)
  const path = join(dir, INBOX)
  return serializeWrite(path, async () => {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const block = [
    `### [ ] ${entry.title}`,
    `- 复用级别：${entry.level === 'high' ? '高复用' : '普通'}`,
    `- 提议者：${entry.who ?? 'tester'}`,
    `- 为什么原语不行：${entry.why}`,
    `- 验证于：${entry.verifiedAt}`,
    `- 来源：${entry.source}`,
    `<!-- id:${id} -->`,
    '',
    '```js',
    entry.code.trim(),
    '```',
    '',
  ].join('\n')
  const existing = existsSync(path) ? await readFile(path, 'utf8') : '# 待确认的经验提议\n\n测试角色登记在这里；主 agent（或用户）逐条决定采纳与否。采纳的用 `web_knowledge mode:write` 写入正式经验，然后在这里勾掉。\n\n'
  await writeFile(path, `${existing.replace(/\s+$/, '')}\n${block}`, 'utf8')
  return path
  })

}

/**
 * 读 inbox 里未处理的提议。
 * @param {string} workingDirectory 项目根目录。
 * @returns {Promise<Array<{id: string, title: string, raw: string}>>} 未勾掉的提议。
 */
export async function readInbox(workingDirectory) {
  const dir = await ensureKnowledge(workingDirectory)
  const path = join(dir, INBOX)
  if (!existsSync(path)) return []
  const text = await readFile(path, 'utf8')
  const out = []
  for (const m of text.matchAll(/^### \[ \] (.+?)\n([\s\S]*?)(?=^### |$(?![\r\n]))/gm)) {
    const id = /<!-- id:([^>]+) -->/.exec(m[2])?.[1] ?? ''
    const body = m[2]
    const level = /- 复用级别：高复用/.test(body) ? 'high' : 'normal'
    out.push({ id, title: m[1].trim(), level, raw: `${m[1].trim()}\n${body.trim()}` })
  }
  // 高复用在前；同级保持登记顺序。主 agent 先处理「下次还会踩」的，普通条目不会被淹没。
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'high' ? -1 : 1))
}

/**
 * 把一条提议标记为已处理（勾掉）。
 * @param {string} workingDirectory 项目根目录。
 * @param {string} id 提议 id。
 * @param {string} [note] 处理说明（采纳/不采纳 + 原因）。
 * @returns {Promise<boolean>} 找到并勾掉返回 true。
 */
export async function resolveInbox(workingDirectory, id, note = '') {
  const path = join(await ensureKnowledge(workingDirectory), INBOX)
  return serializeWrite(path, async () => {
  if (!existsSync(path)) return false
  const text = await readFile(path, 'utf8')
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 按完整条目块处理：body 必须在下一个 ### 前结束。
  // 之前的正则会从较早的 ### 一路吃到后面条目的 id，导致勾错（实测勾 high-1 却勾掉 high-2）。
  const block = /^### \[ \] (.+?)\n([\s\S]*?)(?=^### |$(?![\r\n]))/gm
  let found = false
  const next = text.replace(block, (whole, title, body) => {
    if (found || !body.includes(`<!-- id:${escaped} -->`)) return whole
    found = true
    return `### [x] ${title}${note ? `  — ${note}` : ''}\n${body}`
  })
  if (!found) {
    // 幂等：同一 id 已勾掉时视为成功，不重复写备注、也不报「没找到」。
    // 实测主 agent 在多个批次里重复 resolve 同一提议，产生 3 次无意义报错。
    const already = text.includes(`<!-- id:${escaped} -->`)
    if (already) return true
    return false
  }
  await writeFile(path, next, 'utf8')
  return true
  })

}

/**
 * 把一条经验追加到对应文件（不存在就创建）。
 *
 * 只在「确认后」调用——这是改项目文件。
 * @param {string} workingDirectory 项目根目录。
 * @param {object} entry 经验。
 * @param {string} entry.url 被测 URL（决定文件）。
 * @param {string} entry.title 一句话说明。
 * @param {string} entry.why 为什么原语不行。
 * @param {string} entry.code 可复用的 script 代码。
 * @param {string} entry.verifiedAt 被测系统版本 + 日期。
 * @param {string} entry.source 来源报告目录名。
 * @returns {Promise<string>} 写入的文件路径。
 */
export async function appendKnowledge(workingDirectory, entry) {
  const dir = await ensureKnowledge(workingDirectory)
  const slug = slugOf(entry.url)
  const path = join(dir, `${slug}.md`)
  return serializeWrite(path, async () => {
  const section = [
    '',
    `## ${entry.title}`,
    '',
    `**复用级别**：${entry.level === 'high' ? '高复用' : '普通'}`,
    `**为什么原语不行**：${entry.why}`,
    '',
    '**怎么做**：',
    '```js',
    entry.code.trim(),
    '```',
    '',
    `**验证于**：${entry.verifiedAt} · 来源：${entry.source}`,
    '',
  ].join('\n')
  const existing = existsSync(path) ? await readFile(path, 'utf8') : `# ${slug}\n\n被测对象：${entry.url}\n`
  // 同一 slug + 同一标题视为同一主题：更新原条目，不无限追加。
  // replaceTitle 允许在标题改过时明确指定被替代的旧标题；拿不准就仍追加，避免误删。
  const targetTitle = String(entry.replaceTitle ?? entry.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sameTopic = new RegExp(`^## ${targetTitle}\\n[\\s\\S]*?(?=^## |$(?![\\r\\n]))`, 'm')
  const replacement = section.replace(/^\s+/, '') + '\n'
  const next = sameTopic.test(existing)
    ? existing.replace(sameTopic, replacement)
    : `${existing.replace(/\s+$/, '')}\n${section}`
  await writeFile(path, next, 'utf8')
  return path
  })

}

/** 供测试用：读 README 原文。 */
export const _README_TEXT = README_TEXT
export { readFileSync as _readFileSync }
