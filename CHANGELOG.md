# 更新日志

本文件记录所有值得说明的变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

## [0.1.1] - 2026-12-04

首个发布到 npm 的版本。

### 变更

- 文档、包描述、以及模型可见的工具说明（`web_audit` / `web_flow` 及其参数）全部改为中文。
  工具名、参数名和枚举值保持不变，因此现有调用和配置无需改动。
- 发布说明的提取逻辑不再把 CHANGELOG 底部的链接定义带进 Release 正文。

## [0.1.0] - 2026-12-04

### 新增

- `tester` 预设角色：测试工程师人设、浏览器工具、证据先行的汇报规范。
- `tester_subagent` 工具：任意会话都能把测试任务委派给测试角色。
- `web_audit` 工具：审计一组页面的白屏渲染、未捕获异常、console 错误、失败请求、
  HTTP ≥ 400 响应、框架错误覆盖层，并逐页截图。`setupSteps` 可只登录一次，
  之后所有审计页面复用同一个浏览器会话。
- `web_flow` 工具：执行一条声明的用户旅程（`goto`、`click`、`fill`、`press`、`select`、
  `hover`、`wait`、`waitFor`、`expectVisible`、`expectHidden`、`expectText`、`expectValue`、
  `expectUrl`、`expectNoErrors`、`screenshot`），并报告是哪一步断的。
- 浏览器解析优先使用本机已安装的 Google Chrome 或 Microsoft Edge，因此安装本插件不会下载浏览器。
- 每次运行都会在 `.dsh-tester/` 下留下截图和一份 JSON 证据副本。

[未发布]: https://github.com/Jieay/dsh-tester/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.1
[0.1.0]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.0