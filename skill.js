/**
 * 把「为当前项目配置前端验证规则」注册成一个 **Skill**（教程提示词）。
 *
 * 为什么是 Skill 而不是斜杠命令：
 *   DSH 的命令 handler 只能返回 `{kind, text}` 给人看，既不会进入模型上下文，
 *   也不会开启新一轮对话。所以命令无法让 Agent「读一段教程然后自己去做事」。
 *   `/goal`、`/compact` 这类命令之所以有效，是因为它们直接操作领域服务
 *   （`ctx.goals.create`、`ctx.compaction.compactNow`），而不是给模型发提示词。
 *
 *   Skill 正是「模型加载后照着做」的机制：`description` 负责路由（什么时候该用），
 *   `content` 是教程正文，模型自己读项目、自己决定规则内容——这正是需要的能力，
 *   因为每个项目的技术栈、端口、路由、登录方式都不同，套模板只会写出错的约定。
 *
 * 正文放在 `skills/frontend-verify-rules.md`，用真实文件而不是内联字符串：
 * 便于阅读、便于 diff、也便于使用者直接改。
 * @module @jieay/dsh-tester/skill
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const name = 'tester-verify-skill'

export const inject = ['skills']

/** 技能名（kebab-case，用于 `skill` 工具寻址）。 */
export const SKILL_NAME = 'frontend-verify-rules'

/** 正文文件路径：相对于本模块，打包后仍在包内。 */
const CONTENT_URL = new URL('./skills/frontend-verify-rules.md', import.meta.url)

/** 正文所在目录，作为技能相对资源的基准。 */
const RESOURCE_DIR = fileURLToPath(new URL('./skills/', import.meta.url))

/** 路由描述：模型据此判断何时加载，必须写清「什么情况下用」。 */
const DESCRIPTION = '为当前项目检查并补写 AGENTS.md 里的前端验证约定：改完前端必须用真实浏览器'
  + '（tester_subagent）验证、禁止用 curl 判断页面正常、必须留截图。当项目缺少这类约定、'
  + '或已有的约定不完整时使用；会先调查项目的技术栈、启动命令、端口、路由与登录方式，'
  + '再按项目实际情况写，不套模板。'

/** 额外的路由提示。 */
const WHEN_TO_USE = '用户要求「给这个项目配好前端测试规则」「补一份 AGENTS.md 约定」；'
  + '或你准备在一个前端项目里声明改动完成、但不确定该项目是否有前端验证要求时。'

/**
 * 读取技能正文。
 * @returns {string} markdown 正文。
 */
function readContent() {
  return readFileSync(CONTENT_URL, 'utf8')
}

/**
 * 注册技能。
 * @param {object} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => ctx.skills.register({
    name: SKILL_NAME,
    description: DESCRIPTION,
    whenToUse: WHEN_TO_USE,
    // `source` 是必填项：`SkillRegistration` 只省略了 invocation 与 provider。
    // 它是字符串 union（'project-dsh' | 'runtime' | 'bundled' | …），漏掉会让读取时报
    // `loaded skill source must be a string`。
    source: 'bundled',
    resourceBase: { kind: 'directory', path: RESOURCE_DIR },
    content: readContent(),
  }), 'tester frontend-verify-rules skill')
}