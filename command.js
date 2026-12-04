/**
 * `/tester-init` 斜杠命令：把「前端验证」规则写进当前项目的 AGENTS.md。
 *
 * 为什么不交给模型做：这件事是机械的——检测技术栈、拼一段固定规则、幂等写文件。
 * 让模型每次重写一遍既慢又容易漏项（比如忘了「跳到登录页就算无效」那条）。
 * 做成命令后，任何项目里输入 `/tester-init` 都会得到同样结构、同样严格的一份规则。
 *
 * 用法：
 *   /tester-init                 按检测结果写入，已存在则不动
 *   /tester-init --check         只检查，不写文件
 *   /tester-init --update        已存在时刷新成最新版本规则
 *   /tester-init http://localhost:8080   手动指定目标地址
 * @module @jieay/dsh-tester/command
 */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { composeRule, detectProject, hasRule, upsertRule } from './lib/agents-rule.js'

export const name = 'tester-init-command'

export const inject = ['commands', 'workingDirectory']

/** 命令名（不含斜杠，必须小写）。 */
const COMMAND = 'tester-init'

/** 帮助文本。 */
const USAGE = [
  '用法：/tester-init [--check|--update] [目标地址]',
  '',
  '  /tester-init                         检测项目并写入 AGENTS.md（已存在则不改）',
  '  /tester-init --check                 只检查当前项目是否已有规则',
  '  /tester-init --update                已存在时刷新为最新规则',
  '  /tester-init http://localhost:8080   手动指定目标地址',
].join('\n')

/**
 * 解析命令参数。
 * @param {string} rawInput 命令名之后的原文。
 * @returns {{check: boolean, update: boolean, url: string | undefined, invalid: string | undefined}} 解析结果。
 */
export function parseArgs(rawInput) {
  const trimmed = (rawInput ?? '').trim()
  const parsed = { check: false, update: false, url: undefined, invalid: undefined }
  if (trimmed.length === 0) return parsed
  for (const token of trimmed.split(/\s+/)) {
    if (token === '--check') parsed.check = true
    else if (token === '--update') parsed.update = true
    else if (/^https?:\/\//i.test(token)) parsed.url = token
    else if (token.startsWith('-')) parsed.invalid = token
    else parsed.url = token
  }
  return parsed
}

/**
 * 取当前会话的工作目录。
 * @param {object} ctx 插件上下文。
 * @param {object} agent 发起命令的 agent。
 * @returns {string} 绝对路径。
 */
function projectDirOf(ctx, agent) {
  try {
    const dir = ctx.workingDirectory.get(agent.session)
    if (typeof dir === 'string' && dir.length > 0) return dir
  } catch {
    // 某些上下文里 agent 可能没有关联 session，回落到进程目录。
  }
  return process.cwd()
}

/**
 * 执行一次 `/tester-init`。
 * @param {object} ctx 插件上下文。
 * @param {object} invocation 命令调用信息。
 * @returns {Promise<{kind: 'success' | 'error', text: string}>} 命令结果。
 */
async function run(ctx, invocation) {
  const args = parseArgs(invocation.rawInput)
  if (args.invalid) return { kind: 'error', text: `不认识的参数 ${args.invalid}\n\n${USAGE}` }

  const dir = projectDirOf(ctx, invocation.agent)
  const agentsPath = join(dir, 'AGENTS.md')
  const facts = await detectProject(dir)
  const existing = existsSync(agentsPath) ? await readFile(agentsPath, 'utf8') : ''

  const summary = [
    `项目：${dir}`,
    `AGENTS.md：${facts.hasAgentsFile ? '已存在' : '不存在，将新建'}`,
    `技术栈：${facts.framework ?? '未识别（不是前端项目？）'}`,
    `启动命令：${facts.devCommand ?? '未找到 dev/start 脚本'}`,
    `目标地址：${args.url ?? (facts.port ? `http://127.0.0.1:${facts.port}（按端口推断）` : '未推断出，需要手填')}`,
    `凭据变量：${facts.credentialKeys.length > 0 ? facts.credentialKeys.join('、') : '未在 .env 里发现'}`,
  ].join('\n')

  if (args.check) {
    return {
      kind: 'success',
      text: hasRule(existing)
        ? `已有前端验证规则，无需添加。\n\n${summary}`
        : `缺少前端验证规则。运行 /tester-init 写入。\n\n${summary}`,
    }
  }

  const section = composeRule(facts, args.url)
  const { text, action } = upsertRule(existing, section)

  if (action === 'unchanged' && !args.update) {
    return {
      kind: 'success',
      text: `已有前端验证规则（无标记的手写版本），未改动。\n如需刷新为最新模板，运行 /tester-init --update\n\n${summary}`,
    }
  }

  await writeFile(agentsPath, text, 'utf8')

  const actionText = {
    created: '新建 AGENTS.md 并写入规则',
    appended: '在已有 AGENTS.md 末尾追加规则',
    updated: '已把 AGENTS.md 里的规则刷新为最新版本',
    unchanged: '规则已是最新，未改动',
  }[action]

  const todo = []
  if (!args.url && !facts.port) todo.push('把「目标地址」换成实际的 dev server 地址')
  if (facts.credentialKeys.length === 0) todo.push('如需登录，补上「登录方式」里凭据来自哪个环境变量')
  todo.push('把「覆盖范围」里的占位换成项目的真实路由与关键旅程')

  return {
    kind: 'success',
    text: [
      actionText,
      '',
      summary,
      '',
      '还需要你手填：',
      ...todo.map((item) => `- ${item}`),
      '',
      `文件：${agentsPath}`,
    ].join('\n'),
  }
}

/**
 * 注册命令。
 * @param {object} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(function* () {
    yield ctx.commands.register({
      name: COMMAND,
      description: '在当前项目添加/检查前端验证规则（写入 AGENTS.md）',
      handler: (invocation) => run(ctx, invocation),
    })
  }, 'tester-init command lifecycle')
}