/**
 * 只注册 `web_knowledge` 的独立入口。
 *
 * 为什么要单独一个文件：`@jieay/dsh-tester` 整包只在 `tester` 预设下加载，
 * 但「确认经验并写入」的是主 agent（standard 预设）——它没有这个工具，
 * 只能用 bash `cat >>` 手拼，格式没保障。把这一个工具放到 host 层，standard 也能用。
 * @module @jieay/dsh-tester/knowledge
 */

import { readFileSync } from 'node:fs'
import { knowledgeTarget, losslessJson } from './lib/run.js'
import { renderInbox, renderKnowledge, renderKnowledgeSearch, workingDirectoryOf } from './lib/shared.js'

const SCHEMAS = JSON.parse(readFileSync(new URL('./lib/schemas.json', import.meta.url), 'utf8'))

export const name = 'tester-knowledge'
export const inject = ['tools', 'workingDirectory']

/**
 * Register only the knowledge tool.
 * @param {object} ctx the plugin context.
 */
export function apply(ctx) {
  const kSchema = SCHEMAS.web_knowledge
  ctx.effect(() => ctx.tools.register({
    name: 'web_knowledge',
    description: kSchema.description,
    parameters: kSchema.parameters,
    timeoutMs: kSchema.timeoutMs,
    output: {
      schema: kSchema.outputSchema,
      render: (_a, v) => [{
        type: 'text',
        text: v.mode === 'inbox' ? renderInbox(v) : v.mode === 'search' ? renderKnowledgeSearch(v) : (v.mode === 'write' || v.mode === 'propose' || v.mode === 'resolve') ? v.message : renderKnowledge(v),
      }],
    },
    execute: async (args, exec) => {
      const wd = workingDirectoryOf(ctx, exec.agent)
      const out = await knowledgeTarget({ ...args, workingDirectory: args.projectDir ?? wd })
      return losslessJson(out)
    },
    isConcurrencySafe: () => true,
  }))
}
