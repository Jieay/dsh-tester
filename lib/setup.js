import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const CHECKS = [
  { key: 'browser', label: '真实浏览器验证', pattern: /真实浏览器|tester_subagent|web_flow/ },
  { key: 'evidence', label: '截图与功能点结果', pattern: /截图|screenshot/i },
  { key: 'artifacts', label: '项目根产物目录', pattern: /test-reports/ },
  { key: 'knowledge', label: '项目经验库', pattern: /knowledge\/|经验库/ },
  { key: 'login', label: '登录失效与 expectUrl', pattern: /expectUrl|跳到登录页|登录态无效/ },
  { key: 'projectDir', label: 'projectDir 归属', pattern: /projectDir/ },
  { key: 'report', label: '功能点报告', pattern: /功能点|结论表格/ },
]

/**
 * 只读检查项目是否有完整的前端验证约定。
 *
 * 这是启发式提示，不是规则正确性的证明；绝不写 AGENTS.md，也不阻塞测试。
 * @param {string} projectDir 被测项目根目录。
 * @returns {Promise<{status: 'missing'|'partial'|'ready', agentsPath: string, missing: string[], hint: string, readOnly: true}>} 检测结果。
 */
export async function inspectProjectSetup(projectDir) {
  const agentsPath = join(projectDir, 'AGENTS.md')
  let text = ''
  try {
    text = await readFile(agentsPath, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const missing = text ? CHECKS.filter((c) => !c.pattern.test(text)).map((c) => c.label) : CHECKS.map((c) => c.label)
  const status = !text ? 'missing' : missing.length === 0 ? 'ready' : 'partial'
  return {
    status,
    agentsPath,
    missing,
    readOnly: true,
    hint: status === 'ready'
      ? '已检测到常见前端验证约定；这是启发式检查，不代替项目判断。'
      : '项目验证规则可能未初始化或不完整。可加载 frontend-verify-rules 调查并给出补齐计划；写 AGENTS.md 前必须确认，用户跳过不阻塞测试。',
  }
}
