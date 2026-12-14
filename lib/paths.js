/**
 * 路径归属判断：测试产物必须留在被测项目里。
 *
 * 单独成模块，是因为 run.js 和 flow.js 都要用，而 run.js 已经导入 flow.js，不能反向依赖。
 * @module @jieay/dsh-tester/lib/paths
 */

import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/**
 * 把路径解析成真实路径；目标还不存在时，逐级向上找最近存在的祖先再 realpath。
 * @param {string} target 目标路径。
 * @returns {Promise<string>} 真实绝对路径。
 */
async function realish(target) {
  let current = resolve(target)
  const tail = []
  for (;;) {
    try {
      return join(await realpath(current), ...tail)
    } catch {
      const parent = dirname(current)
      if (parent === current) return join(current, ...tail)
      tail.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * 判断一个绝对路径是否落在项目目录之内（含项目目录本身）。
 * 两边都先解析成真实路径，所以用符号链接别名访问同一项目不算项目外。
 * @param {string} projectDir 项目根。
 * @param {string} absolutePath 待判断的绝对路径。
 * @returns {Promise<boolean>} 在项目内为 true。
 */
export async function isInsideProject(projectDir, absolutePath) {
  const [project, target] = await Promise.all([realish(projectDir), realish(absolutePath)])
  return target === project || target.startsWith(project + sep)
}

/**
 * 拒绝把测试产物写到被测项目之外。
 *
 * 实测主 agent 在委派 prompt 里写「截图保存到 /tmp/...」，测试角色照传 artifactsDir，
 * 116 个证据文件（flow.json、逐步截图）落进随时会被清理的 /tmp，项目里只剩手挑的图。
 * 传了 projectDir 就说明产物归属这个项目；确实要写到项目外时不要传 projectDir。
 * 在启动浏览器和建目录之前检查：被拒绝时不产生任何项目外文件，也不计入失败熔断。
 * @param {string} [projectDir] 被测项目根。
 * @param {string} [artifactsDir] 产物根目录。
 * @returns {Promise<void>} 通过时 resolve，否则抛错。
 */
export async function assertArtifactsInsideProject(projectDir, artifactsDir) {
  if (!projectDir || !artifactsDir) return
  if (await isInsideProject(projectDir, resolve(artifactsDir))) return
  throw new Error(
    `artifactsDir 指向被测项目之外：${artifactsDir}（projectDir=${projectDir}）。`
    + `测试产物必须留在项目根：去掉 artifactsDir（默认落 ${projectDir}/.dsh-tester/test-reports/），或改用项目内的路径；`
    + `确实要写到项目外时不要传 projectDir。`,
  )
}

/**
 * 找出 script 代码里写向项目外的截图路径。
 *
 * artifactsDir 的守卫管不到脚本自己写的 `page.screenshot({ path })`——实测同一轮测试里
 * 就有几处把视口截图直接写进 /tmp。只识别 `xxx.screenshot({ … path: '…' })` 里的字符串字面量；
 * 带 `${}` 的模板字符串解析不了，不处理。
 * @param {string} code script 代码。
 * @param {string} [projectDir] 项目根；不传则不检查。
 * @returns {Promise<string[]>} 不合规的路径（去重）。
 */
export async function screenshotPathsOutsideProject(code, projectDir) {
  if (!projectDir) return []
  const found = new Set()
  for (const match of String(code ?? '').matchAll(/\bscreenshot\s*\(\s*\{[^}]*?\bpath\s*:\s*(['"`])([^'"`]+)\1/g)) {
    const path = match[2].trim()
    if (!path || path.includes('${')) continue
    // 相对路径按进程目录解析，同样不属于被测项目——一并要求写成项目内的绝对路径。
    if (!isAbsolute(path) || !(await isInsideProject(projectDir, path))) found.add(path)
  }
  return [...found]
}
