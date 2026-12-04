# 更新日志

本文件记录所有值得说明的变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

## [0.1.3] - 2026-12-04

### 修复

- **iframe 应用的渲染判定错误。** 之前只统计顶层文档的正文，服务端渲染应用（如禅道）把正文装在
  iframe 里，顶层只剩导航文字，导致 `textLength` 恒为一个很小的值；外壳文字少于 20 字时会误判白屏。
  现在汇总所有子 frame 的文本，并新增 `topTextLength`、`frameCount` 两个字段便于分辨。
  实测禅道「地盘」页：修复前恒为 49 字，修复后 1547 字（顶层 49 + iframe 1498）。
- **截图互相覆盖。** 截图文件名只取 URL 的 host+path、丢掉了 query，而 `index.php?m=my&f=index`
  这类页面完全靠 query 区分，导致多个页面写到同一张截图。现在文件名包含完整路由加短哈希。

### 变更

- 证据目录默认改为 `test-reports`，每次运行在其下新建 `<日期>_<时间>_<audit|flow>/` 文件夹，
  历史结果不再被覆盖。
- 角色约束新增两条硬规则：前端必须用真实浏览器验证（禁止用 curl 等 HTTP 请求代替）；
  每次前端测试必须留截图。

## [0.1.2] - 2026-12-04

### 修复

- 插件列表不显示图标。原因有两个：`package.json` 缺少顶层 `icon` 字段（插件管理器读的是
  这个字段，`exports["./icon"]` 不够），且 `icon.svg` 使用 `currentColor`，在以 `<img>`
  方式加载时会退化成黑色，深色主题下等于隐形。改为显式配色的蓝底白窗加对勾。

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

[未发布]: https://github.com/Jieay/dsh-tester/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.2
[0.1.1]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.1
[0.1.0]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.0