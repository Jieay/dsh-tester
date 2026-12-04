/**
 * 面向所有会话的使用规则：让普通编码会话知道「改完前端要交给测试角色验」。
 *
 * 为什么需要这个插件：`tester_subagent` 这个工具的描述来自通用的委派工具文案
 * （"Delegate a self-contained task to a subagent…"），看不出它挂着测试角色。
 * 实测发现模型只会把它当成「又一个子代理」，不会主动用于前端验证。
 *
 * 这里用官方的 `systemPrompt.section()` 补一条简短规则。它挂在 **Host** 层，
 * 所以每个会话都会看到；测试角色自己的 persona 里另有一套更严格的纪律。
 * @module @jieay/dsh-tester/usage
 */

export const name = 'tester-usage'

export const inject = ['systemPrompt']

/** 提示词正文：只讲「什么时候用」，具体怎么用由工具说明和测试角色的人设负责。 */
const RULES = `## 前端验证

改动前端代码、或后端接口变更会影响页面时，收尾前必须用 \`tester_subagent\` 委派一次真实浏览器验证。
不要用 curl 或任何 HTTP 请求判断「前端正常」——服务端返回 200 而页面白屏、脚本报错、按钮无响应是常态。

委派时在任务里写清三件事：

1. 目标地址（例如 \`http://127.0.0.1:5173\`）；
2. 要覆盖的页面或用户旅程，尽量给出真实路由，不要凭模块名猜 URL；
3. 登录方式——说明用哪个环境变量或配置文件读取凭据，**不要在消息里粘贴真实密码**。

委派时给 \`name\` 起个有意义的名字，不要留默认的 \`agent-1\`：用 \`tester-\` 加用途，
例如 \`tester-login\`、\`tester-orders\`。子代理名字只在自己创建的子代理里唯一
（完整名是从 \`lead\` 开始的路径），所以不存在跨会话冲突；起名字纯粹是为了在子代理列表
和对话记录里一眼分清「哪个是浏览器测试」。名字只能用 1–32 个小写字母/数字/连字符、
以字母开头；**同名会报 DUPLICATE_AGENT_NAME**，重跑时换个后缀或加编号即可。

判读结果时注意：

- 报告里出现「跳到登录页」，说明委派时登录没成功，本次结果无效，修正 setupSteps（最后一步用 \`expectUrl\` 而不是 \`waitFor\`）后重跑；
- 只信「有截图路径 + 结论表格」的报告，没有截图路径的「通过」不算验证过。`

/**
 * 注册提示词段落。
 * @param {object} ctx 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'tester-usage',
    // 排在多数段落之后，作为收尾前的检查项。
    order: 900,
    text: RULES,
  }))
}