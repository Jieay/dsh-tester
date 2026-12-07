#!/usr/bin/env node
/**
 * 发布前的真实检查 + 发布 + 发布后的真实验证。
 *
 * 为什么不直接 `npm publish`：发布流程里最容易出错的不是命令长，而是
 * 「以为发成功了其实没有」。本项目实际踩过的坑：
 *   - token 过期时 npm 报的是 E404「包不存在」，不是 E401「未登录」，极具误导性
 *   - 元数据 dist-tags 对了，tarball 却 404
 *   - 命令退出码 0，PUT 202「正在处理」，几分钟后才可见
 * 所以这里每一步都用**真实请求**验证，不信退出码、不信缓存。
 *
 * 用法：
 *   node scripts/publish.mjs --check     只做发布前检查，不发布
 *   node scripts/publish.mjs             检查 → 发布 → 验证
 *   node scripts/publish.mjs --dry-run   只看会发布什么（npm pack --dry-run）
 *   node scripts/publish.mjs --fast      跳过测试套件（刚跑过测试时用）
 * @module dsh-tester/scripts/publish
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REGISTRY = 'https://registry.npmjs.org'
const ROOT = new URL('..', import.meta.url).pathname
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const NAME = pkg.name
const VERSION = pkg.version

/** 彩色输出，安静模式下也不影响。 */
const c = {
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
}
const fail = (msg) => { console.error(c.red(`✗ ${msg}`)); process.exit(1) }
const ok = (msg) => console.log(c.green(`✓ ${msg}`))
const step = (msg) => console.log(c.dim(`\n▸ ${msg}`))

/**
 * 跑一个命令，返回 stdout；非零退出直接失败。
 *
 * inherit=true 时把 stdio 直接交给子进程：npm publish 遇到 2FA 会打印一个链接
 * 等你在浏览器里确认，这时如果用管道捕获输出，npm 等你、脚本等 npm，直接死锁。
 * 交互式命令必须 inherit。
 */
function run(cmd, args, { cwd = ROOT, env = process.env, allowFail = false, inherit = false } = {}) {
  const r = spawnSync(cmd, args, cwd === ROOT && inherit
    ? { cwd, env, stdio: 'inherit' }
    : { cwd, env, encoding: 'utf8' })
  const status = r.status ?? 1
  if (status !== 0 && !allowFail) {
    fail(`${cmd} ${args.join(' ')} 失败（exit ${status}）${inherit ? '' : `\n${r.stderr || r.stdout}`}`)
  }
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', status }
}

/** 只对 npmjs.org 生效的 npm 调用，绕开默认的 npmmirror。 */
const npm = (args, opts = {}) => run('npm', [...args, `--registry=${REGISTRY}`], opts)

async function main() {
  const args = new Set(process.argv.slice(2))
  if (args.has('--dry-run')) {
    step('将发布的内容')
    npm(['pack', '--dry-run'])
    return
  }

  // ── 1. 版本号与 git 状态 ─────────────────────────────
  step(`版本 ${NAME}@${VERSION}`)
  if (!/^\d+\.\d+\.\d+$/.test(VERSION)) fail(`版本号不是 semver：${VERSION}`)
  const tag = `v${VERSION}`
  const localHead = run('git', ['rev-parse', 'HEAD']).stdout.trim()
  const tagCommit = run('git', ['rev-parse', '-q', '--verify', `${tag}^{commit}`], { allowFail: true }).stdout.trim()
  if (args.has('--check') || !args.has('--skip-git')) {
    const dirty = run('git', ['status', '--porcelain']).stdout.trim()
    if (dirty) fail(`工作区有未提交改动：\n${dirty}\n先提交再发布。`)
    if (tagCommit && tagCommit !== localHead) fail(`${tag} 指向 ${tagCommit.slice(0, 7)}，但 HEAD 是 ${localHead.slice(0, 7)}。`)
    if (!tagCommit) fail(`没有 tag ${tag}。先：git tag -a ${tag} -m "Release ${tag}"`)
    ok(`git 干净，${tag} 指向 HEAD`)
  }

  // ── 2. 登录态：用真实 whoami 验证，不信 ~/.npmrc 里有没有 token ──
  step('npm 登录态')
  const who = npm(['whoami'], { allowFail: true })
  if (who.status !== 0) {
    fail(`未登录或 token 已失效（whoami 返回 ${who.status}）。
  注意：token 过期时 publish 会报 E404「包不存在」而不是 E401，极具误导性。
  重新登录：npm login --registry=${REGISTRY}`)
  }
  const user = who.stdout.trim()
  ok(`已登录：${user}`)

  // ── 3. 线上版本：确认这个版本还没发过 ────────────────
  step('线上版本')
  const meta = await fetch(`${REGISTRY}/${encodeURIComponent(NAME)}`, { headers: { Accept: 'application/json' } })
  if (meta.status === 404) {
    console.log(c.dim('  包还不存在，这将是首次发布'))
  } else if (!meta.ok) {
    fail(`读取包元数据失败：HTTP ${meta.status}`)
  } else {
    const data = await meta.json()
    if (data.versions?.[VERSION]) fail(`${NAME}@${VERSION} 已经在 npm 上了（latest ${data['dist-tags']?.latest}）。要先升版本号。`)
    ok(`线上 latest ${data['dist-tags']?.latest}，${VERSION} 未发布`)
  }

  // ── 4. 发布内容：tarball 里必须有的文件 ─────────────
  step('发布内容')
  const pack = npm(['pack', '--dry-run', '--json'])
  const files = JSON.parse(pack.stdout)[0]?.files?.map((f) => f.path) ?? []
  if (files.length === 0) fail('npm pack 返回空')
  const mustHave = ['index.js', 'cordis.patch.yml', 'lib/run.js', 'skills/test-design-methods.md', 'skill.js', 'usage.js']
  const missing = mustHave.filter((f) => !files.includes(f))
  if (missing.length) fail(`tarball 缺少必需文件：${missing.join(', ')}`)
  const mustNot = files.filter((f) => f.startsWith('test/') || f.startsWith('scripts/') || f.includes('.test.'))
  if (mustNot.length) fail(`tarball 混入了不该发布的文件：${mustNot.join(', ')}`)
  ok(`${files.length} 个文件，必需项齐全，无测试/脚本泄漏`)

  // ── 5. 质量门 ────────────────────────────────────────
  // --fast 跳过测试套件：刚跑过测试、只想发的时候用。语法检查仍然做（很快）。
  if (args.has('--fast')) {
    step('check（--fast，跳过测试）')
    run('npm', ['run', 'check'])
  } else {
    step('check + test')
    run('npm', ['run', 'check'])
    run('npm', ['test'])
  }

  if (args.has('--check')) {
    console.log(c.green('\n✓ 检查全部通过，可以发布'))
    return
  }

  // ── 6. 发布 ──────────────────────────────────────────
  step('npm publish')
  console.log(c.dim('  账号开了 2FA 时 npm 会打印一个链接，在浏览器里确认即可；这里会等你。'))
  // 上面第 5 步已经跑过 check + test；npm 的 prepublishOnly 钩子看到这个变量就跳过，
  // 否则测试套件会跑两遍（实测 71 秒 × 2）。直接 npm publish 的人仍由钩子兜底。
  const pub = npm(['publish'], { allowFail: true, inherit: true, env: { ...process.env, PUBLISH_CHECKS_DONE: '1' } })
  if (pub.status !== 0) {
    fail(`publish 失败（exit ${pub.status}）。常见原因：浏览器里没完成 2FA 确认；或版本已存在。`)
  }
  // npm 返回 202「正在处理」时退出码也是 0，所以下面必须真实安装验证

  // ── 7. 真实验证：装得上才算成功 ─────────────────────
  step('真实安装验证')
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tester-verify-'))
  try {
    run('npm', ['init', '-y'], { cwd: tmp })
    let installed = null
    // 最多等 3 分钟：npm 的 202「正在处理」实测 40 秒到 7 分钟都见过
    for (let i = 0; i < 18; i += 1) {
      const r = run('npm', ['install', `${NAME}@${VERSION}`, '--no-audit', '--no-fund', '--prefer-online'], { cwd: tmp, allowFail: true })
      if (r.status === 0) {
        const installedPkg = JSON.parse(readFileSync(join(tmp, 'node_modules', NAME, 'package.json'), 'utf8'))
        installed = installedPkg.version
        break
      }
      process.stdout.write(c.dim(`  等待 npm 处理… ${30 * (i + 1)}s\n`))
      await new Promise((r) => setTimeout(r, 30000))
    }
    if (installed !== VERSION) fail(`发布后 ${3} 分钟内装不到 ${NAME}@${VERSION}。可能仍在处理，稍后用 npm view 确认。`)
    ok(`真实安装成功：${NAME}@${installed}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  console.log(c.green(`\n✓ ${NAME}@${VERSION} 发布完成并已验证`))
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)))
