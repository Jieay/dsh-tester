#!/usr/bin/env node
/**
 * 会话复用 + 并行的基准测试：同一组 URL，三种跑法对比耗时与登录次数。
 *
 *   A 不复用（老行为）：每个 flow 都登录
 *   B 复用：keepSession，登录一次
 *   C 并行：3 个「账号」各跑 4 个 flow，同时进行
 *
 * 用法：
 *   ZT_ACCOUNT=xiaozhong ZT_PASSWORD=*** node scripts/bench-session.mjs
 *   ZT_BASE=http://192.168.192.25 ZT_URLS=url1,url2 node scripts/bench-session.mjs
 * @module dsh-tester/scripts/bench-session
 */
import { runFlow } from '../lib/run.js'
import { releaseSession } from '../lib/session.js'

const BASE = (process.env.ZT_BASE || 'http://192.168.192.25').replace(/\/+$/, '')
const ACCOUNT = process.env.ZT_ACCOUNT || 'xiaozhong'
const PASSWORD = process.env.ZT_PASSWORD
if (!PASSWORD) { process.stderr.write('需要 ZT_PASSWORD\n'); process.exit(2) }

const URLS = (process.env.ZT_URLS ?? [
  '/index.php?m=my&f=index',
  '/index.php?m=qa&f=index',
  '/index.php?m=project&f=browse',
  '/index.php?m=doc&f=lastViewedSpace',
].join(',')).split(',').map((u) => (u.startsWith('http') ? u : BASE + u))

const login = [
  { action: 'goto', url: `${BASE}/index.php?m=user&f=login` },
  { action: 'fill', target: '#account', value: ACCOUNT },
  { action: 'fill', target: '#password', value: PASSWORD },
  { action: 'click', target: '#submit' },
  { action: 'expectUrl', contains: 'm=my' },
]
const stepsFor = (u) => [{ action: 'expectUrl', contains: u.split('?')[1]?.split('&')[0] ?? '' }]
const stamp = Date.now()
const artifacts = `/tmp/bench-${stamp}`

async function runSequential(keep, tag) {
  const agent = { session: `bench-${tag}-${stamp}` }
  const t = Date.now()
  let logins = 0
  for (const u of URLS) {
    const r = await runFlow({ url: u, setupSteps: login, steps: stepsFor(u), keepSession: keep, artifactsDir: `${artifacts}/${tag}`, agent })
    if (!r.setup.detail.startsWith('skipped')) logins += 1
  }
  if (keep) await releaseSession(agent)
  return { ms: Date.now() - t, logins }
}

const A = await runSequential(false, 'a')
const B = await runSequential(true, 'b')

const agents = [1, 2, 3].map((i) => ({ session: `bench-p${i}-${stamp}` }))
const tC = Date.now()
await Promise.all(agents.map(async (agent, i) => {
  for (const u of URLS) {
    await runFlow({ url: u, setupSteps: login, steps: stepsFor(u), keepSession: true, artifactsDir: `${artifacts}/c${i}`, agent })
  }
}))
for (const a of agents) await releaseSession(a)
const C = { ms: Date.now() - tC }

const pct = (a, b) => ((1 - a / b) * 100).toFixed(0)
console.log(`A 不复用  ${URLS.length} flow: ${(A.ms / 1000).toFixed(0)}s | 登录 ${A.logins} 次`)
console.log(`B 复用    ${URLS.length} flow: ${(B.ms / 1000).toFixed(0)}s | 登录 ${B.logins} 次`)
console.log(`C 并行  3×${URLS.length} flow: ${(C.ms / 1000).toFixed(0)}s | 相当于 B×3 的 ${((C.ms / (B.ms * 3)) * 100).toFixed(0)}%`)
console.log(`会话复用省 ${pct(B.ms, A.ms)}% | 并行省 ${pct(C.ms, B.ms * 3)}%`)
