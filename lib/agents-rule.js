/**
 * 把「前端验证」规则写入项目的 AGENTS.md。
 *
 * 拆成三块纯逻辑，便于单测：
 *   1. {@link detectProject}  从项目文件推断技术栈、启动命令、dev 端口、凭据变量名
 *   2. {@link composeRule}    按推断结果生成规则正文
 *   3. {@link upsertRule}     幂等地插入或替换 AGENTS.md 里的规则段落
 *
 * 设计约束：**只读取凭据的变量名，绝不读值**。`.env` 里只取等号左边的键。
 * @module @jieay/dsh-tester/agents-rule
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 规则段落的起止标记，用于幂等更新。 */
export const RULE_BEGIN = '<!-- dsh-tester:begin -->'
export const RULE_END = '<!-- dsh-tester:end -->'

/** 常见 dev server 端口，按框架兜底推断。 */
const FRAMEWORK_PORTS = {
  vite: 5173,
  next: 3000,
  nuxt: 3000,
  remix: 3000,
  astro: 4321,
  angular: 4200,
  vue: 5173,
  react: 3000,
  svelte: 5173,
  sveltekit: 5173,
}

/** 依赖名 → 框架标识。顺序有意义：命中靠前的优先。 */
const FRAMEWORK_DEPS = [
  ['next', 'next'],
  ['nuxt', 'nuxt'],
  ['@remix-run/react', 'remix'],
  ['astro', 'astro'],
  ['@angular/core', 'angular'],
  ['@sveltejs/kit', 'sveltekit'],
  ['svelte', 'svelte'],
  ['vue', 'vue'],
  ['react', 'react'],
  ['vite', 'vite'],
]

/**
 * 判断 AGENTS.md 里是否已经有本规则。
 * @param {string} text 文件内容，空文件传空串。
 * @returns {boolean} 是否已存在。
 */
export function hasRule(text) {
  if (!text) return false
  if (text.includes(RULE_BEGIN)) return true
  // 老版本手写进去的规则没有标记，但提到了委派工具，也算已配置。
  return /\btester_subagent\b/.test(text)
}

/**
 * 读取 `.env` 系列文件里的**键名**，判断凭据可能叫什么。
 * 只返回键名，不返回任何值。
 * @param {string} dir 项目目录。
 * @returns {Promise<string[]>} 匹配到的键名。
 */
async function detectCredentialKeys(dir) {
  const names = []
  for (const file of ['.env', '.env.local', '.env.example', '.env.test']) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    try {
      const text = await readFile(path, 'utf8')
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)
        if (!match) continue
        const key = match[1]
        if (/(ACCOUNT|USER|USERNAME|LOGIN|PASSWORD|PASSWD|TOKEN|SECRET)/i.test(key)) {
          names.push(`${file}:${key}`)
        }
      }
    } catch {
      // 读不到就跳过，不影响其他推断。
    }
  }
  return [...new Set(names)]
}

/**
 * 从 package.json 判断包管理器。
 * @param {string} dir 项目目录。
 * @param {object | undefined} pkg package.json 内容。
 * @returns {string} 包管理器命令前缀。
 */
function detectPackageManager(dir, pkg) {
  const declared = pkg?.packageManager
  if (typeof declared === 'string' && declared.length > 0) return declared.split('@')[0]
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(dir, 'bun.lockb'))) return 'bun'
  return 'npm'
}

/**
 * 从 vite 配置里读 dev 端口。
 * @param {string} dir 项目目录。
 * @returns {Promise<number | undefined>} 配置里写死的端口。
 */
async function detectVitePort(dir) {
  for (const file of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    try {
      const text = await readFile(path, 'utf8')
      const match = /port\s*:\s*(\d{2,5})/.exec(text)
      if (match) return Number(match[1])
    } catch {
      // 配置读不到就用框架默认值。
    }
  }
  return undefined
}

/**
 * 推断项目信息。
 * @param {string} dir 项目目录。
 * @returns {Promise<{hasPackageJson: boolean, framework: string | null, devCommand: string | null, port: number | null, packageManager: string, credentialKeys: string[], hasAgentsFile: boolean}>} 推断结果。
 */
export async function detectProject(dir) {
  const facts = {
    hasPackageJson: false,
    framework: null,
    devCommand: null,
    port: null,
    packageManager: detectPackageManager(dir),
    credentialKeys: [],
    hasAgentsFile: existsSync(join(dir, 'AGENTS.md')),
  }

  let pkg
  const pkgPath = join(dir, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
      facts.hasPackageJson = true
    } catch {
      // package.json 坏了就当作没有。
    }
  }

  if (pkg) {
    facts.packageManager = detectPackageManager(dir, pkg)
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
    for (const [dep, framework] of FRAMEWORK_DEPS) {
      if (Object.hasOwn(deps, dep)) {
        facts.framework = framework
        break
      }
    }
    const scripts = pkg.scripts ?? {}
    const runner = facts.packageManager === 'npm' ? 'npm run' : facts.packageManager
    for (const script of ['dev', 'start', 'serve']) {
      if (typeof scripts[script] === 'string') {
        facts.devCommand = `${runner} ${script}`
        break
      }
    }
  }

  if (facts.framework === 'vite' || facts.framework === 'vue' || facts.framework === 'react') {
    facts.port = (await detectVitePort(dir)) ?? FRAMEWORK_PORTS[facts.framework] ?? null
  } else if (facts.framework) {
    facts.port = FRAMEWORK_PORTS[facts.framework] ?? null
  }

  facts.credentialKeys = await detectCredentialKeys(dir)
  return facts
}

/**
 * 生成规则正文（含起止标记）。
 * @param {object} facts {@link detectProject} 的结果。
 * @param {string} [urlOverride] 命令参数里给的地址，优先于推断值。
 * @returns {string} 可直接写入 AGENTS.md 的段落。
 */
export function composeRule(facts, urlOverride) {
  const url = urlOverride?.trim() || (facts.port ? `http://127.0.0.1:${facts.port}` : '<填写 dev server 地址>')
  const start = facts.devCommand ? `\`${facts.devCommand}\`` : '<填写项目启动命令>'
  const login = facts.credentialKeys.length > 0
    ? `凭据从环境变量读取：${facts.credentialKeys.map((key) => `\`${key.split(':')[1]}\``).join('、')}（见 ${facts.credentialKeys[0].split(':')[0]}），**不要把密码写进消息**`
    : '本项目是否需要登录：<需要时写清凭据来自哪个环境变量，不需要就删掉这行>'

  const frameworkHint = facts.framework ? `（识别到的技术栈：${facts.framework}）` : ''
  const routeHint = facts.framework === 'next' || facts.framework === 'remix' || facts.framework === 'nuxt'
    ? 'App Router / pages 下的主要路由'
    : '主要页面路由（如 `/`、`/orders`、`/orders/:id`）'

  return `${RULE_BEGIN}
## 前端验证

改动前端代码（组件、样式、路由、请求封装、构建配置），或后端接口变更会影响页面时，
**在宣布完成之前**，必须用 \`tester_subagent\` 在真实浏览器里验证。没有验证过就不算完成。

禁止用 curl、wget、httpx、fetch 之类的 HTTP 请求判断「前端正常」——服务端返回 200
而页面白屏、脚本报错、按钮无响应是常态，这些只有真实浏览器能发现。

### 委派时写清三件事

1. **目标地址**：\`${url}\`（启动命令 ${start}）${frameworkHint}
2. **覆盖范围**：<${routeHint}>，以及关键用户旅程（如 登录 → 进入列表 → 打开详情）
3. **登录方式**：${login}

### 验收标准

- 报告里出现「跳到登录页」→ 本次验证无效，说明登录没成功。修正 \`setupSteps\`
  （最后一步用 \`expectUrl\` 指向登录后的地址，不要用 \`waitFor\`）后重跑。
- 只接受**带截图路径 + 结论表格**的报告。没有截图路径的「通过」不算验证过。
- 白屏、未捕获异常、主文档 4xx/5xx、关键接口 5xx → 阻塞项，不能宣布完成。
- console.error 但页面可用 → 风险项，逐条列出影响。
- 报告结论与截图不一致时，以截图为准并说明。

### 产物位置

\`.dsh-tester/test-reports/<日期>_<时间>_<audit|flow>/\`，内含 \`report.md\`、\`audit.json\`
和逐页截图。这个目录已在 \`.gitignore\` 里，不要提交。
${RULE_END}
`
}

/**
 * 把规则段落幂等地并入现有 AGENTS.md 内容。
 *
 * 三种情况：
 *   - 已有标记 → 替换标记之间的内容（把 `--update` 想成刷新）
 *   - 无标记但已有规则（手写的老版本）→ 原样返回，不重复插入
 *   - 无规则 → 追加到末尾
 * @param {string} existing 现有内容，文件不存在时传空串。
 * @param {string} section {@link composeRule} 生成的段落。
 * @returns {{text: string, action: 'created' | 'updated' | 'appended' | 'unchanged'}} 结果与动作。
 */
export function upsertRule(existing, section) {
  const body = existing ?? ''
  const begin = body.indexOf(RULE_BEGIN)
  const end = body.indexOf(RULE_END)

  if (begin !== -1 && end > begin) {
    const next = (body.slice(0, begin) + section + body.slice(end + RULE_END.length + 1))
      .replace(/\n{3,}/g, '\n\n')
    // 内容一致就不要动文件：重复执行 `/tester-init` 应当是空操作，
    // 只有规则模板升级后（或显式 --update）才需要重写。
    const changed = next.trimEnd() !== body.trimEnd()
    return { text: changed ? next : body, action: changed ? 'updated' : 'unchanged' }
  }
  if (hasRule(body)) return { text: body, action: 'unchanged' }

  const trimmed = body.replace(/\s+$/, '')
  const next = trimmed.length === 0 ? section : `${trimmed}\n\n${section}`
  return { text: next, action: trimmed.length === 0 ? 'created' : 'appended' }
}