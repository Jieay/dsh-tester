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

/** 正文所在目录，作为技能相对资源的基准。 */
const RESOURCE_DIR = fileURLToPath(new URL('./skills/', import.meta.url))

/**
 * 本插件提供的技能。每个技能是一个 markdown 文件，放在 skills/ 下。
 *
 * 为什么用技能而不是把内容全塞进人设：人设每次会话都进上下文，写长了浪费；
 * 技能按需加载，可以写得很详细（用例设计方法、计划模板、报告格式）。
 * 测试角色的人设只写「必须走四阶段」这条规则，具体怎么想在这里。
 */
const SKILLS = [
  {
    name: 'frontend-verify-rules',
    file: 'frontend-verify-rules.md',
    description: '为当前项目检查并补写 AGENTS.md 里的前端验证约定：改完前端必须用真实浏览器'
      + '（tester_subagent）验证、禁止用 curl 判断页面正常、必须留截图。当项目缺少这类约定、'
      + '或已有的约定不完整时使用；会先调查项目的技术栈、启动命令、端口、路由与登录方式，'
      + '再按项目实际情况写，不套模板。',
    whenToUse: '用户要求「给这个项目配好前端测试规则」「补一份 AGENTS.md 约定」；'
      + '或你准备在一个前端项目里声明改动完成、但不确定该项目是否有前端验证要求时。',
  },
  {
    name: 'test-design-methods',
    file: 'test-design-methods.md',
    description: '专业测试工程师的思考方法：接到测试任务后先理解（读需求/代码推功能点）、'
      + '再出测试计划（功能点/用例/优先级/预期/风险点）、按计划执行（一条用例一个 web_flow、'
      + '风险点才加边界用例、连续失败 2 次必停）、最后出报告（功能点结果表 + 预期 vs 实际的 Bug 段）。'
      + '当你要测试一个页面或模块、或要写测试计划、或要判断「测到什么程度算够」时使用。',
    whenToUse: '接到任何「测一下 X」的任务；或主 agent 委派你做测试；或你准备直接打开页面开始点之前——'
      + '先加载这个，它会让你先想清楚「这个模块应该做什么」再动手。',
  },
]

/** 兼容旧引用。 */
export const SKILL_NAME = 'frontend-verify-rules'

/**
 * 读取一个技能的正文。
 * @param {string} file skills/ 下的文件名。
 * @returns {string} markdown 正文。
 */
function readContent(file) {
  return readFileSync(new URL(`./skills/${file}`, import.meta.url), 'utf8')
}

/**
 * 注册全部技能。
 * @param {object} ctx 插件上下文。
 */
export function apply(ctx) {
  for (const skill of SKILLS) {
    ctx.effect(() => ctx.skills.register({
      name: skill.name,
      description: skill.description,
      whenToUse: skill.whenToUse,
      // `source` 是必填项：`SkillRegistration` 只省略了 invocation 与 provider。
      // 它是字符串 union（'project-dsh' | 'runtime' | 'bundled' | …），漏掉会让读取时报
      // `loaded skill source must be a string`。
      source: 'bundled',
      resourceBase: { kind: 'directory', path: RESOURCE_DIR },
      content: readContent(skill.file),
    }), `tester ${skill.name} skill`)
  }
}