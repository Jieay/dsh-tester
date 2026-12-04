# 贡献指南

感谢你考虑为本项目做贡献。项目不大，流程也保持轻量。

## 报告 Bug

1. 先在[已有 Issue](../../issues) 里搜一下是否已经有人提过。
2. 用 Bug 模板新建 Issue。
3. 写清楚：你执行了什么、期望什么、实际发生了什么、DSH 版本（`dsh --version`）、
   操作系统，以及它用的是哪个浏览器（工具结果里会写，例如 `chrome`）。

**把工具结果原样贴过来**比文字描述有用得多——它带着证据：页面状态、console 报错、截图路径。

## 提功能建议

请描述你想解决的**问题**，而不只是你想要的 API。这里的测试覆盖决策取决于你在追哪一类故障。

## 提交代码

1. Fork 本仓库。
2. 建分支：`git checkout -b feat/your-feature`。
3. 用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 提交：
   `feat(audit): 识别 hydration 不一致的错误覆盖层`、`fix(flow): 等待文本出现而不是只读一次`。
4. 开 Pull Request，说明行为变化。

### 开发环境

```bash
git clone https://github.com/Jieay/dsh-tester.git
cd dsh-tester
pnpm install
pnpm check   # 语法检查每个模块
pnpm test    # 针对本地夹具应用的真实浏览器测试
```

测试会启动 `test/fixture.mjs`——一个故意做坏的迷你应用——并通过 `lib/run.js` 驱动它。
需要本机装有 Google Chrome 或 Microsoft Edge，否则先执行 `npx playwright install chromium`。

### CI 跑什么

每次推送和每个 PR 都会跑 `pnpm check` 和 `pnpm test`，矩阵是 Node 20 与 22、Linux 与 macOS。
改动行为的 PR 应该带上 `test/` 里能失败的测试——即改动前失败、改动后通过。

### 改动渲染/交互相关逻辑后，跑一次真实项目冒烟

`test/` 里的夹具覆盖了白屏、接口 500、登录、iframe、登录态失效等场景，
但它测不出「真实系统里正文在 iframe、路由靠 query、登录后被重定向」这类组合问题。

改动 `lib/audit.js`（渲染判定）、`lib/flow.js`（交互）、`lib/report.js`（报告）后，建议跑：

```bash
ZENTAO_ACCOUNT=<测试账号> ZENTAO_PASSWORD=<密码> pnpm smoke:zentao
```

历史上三个高危缺陷（iframe 正文不计入、截图互相覆盖、登录态失效仍报通过）都是这么发现的，
夹具测试当时全绿。

### 两条必须遵守的约束

1. **不要从 `@deepseek-ai/*` 导入任何东西。** 以 `link:` 方式从工作区安装的 bundle，
   Node 会按真实路径解析，这些标识符无法解析，激活时会报 `tester-tools ...: never started`。
   工具 schema 因此预编译在 `lib/schemas.json`。
2. **改 `cordis.patch.yml` 后必须在运行中的 profile 里重装**：`plugin_manager` 的
   `remove_bundle` 再 `install_bundle`。重复 `install_bundle` 会返回 `already-installed`，
   不会重新应用补丁。

### 发布（维护者）

```bash
# 1. 更新 CHANGELOG.md，并改 package.json 里的版本号
pnpm check && pnpm test
git commit -am "chore(release): v0.x.0"
git tag -a v0.x.0 -m "Release v0.x.0"
git push origin main --tags          # 推 tag 会创建 GitHub Release
npm publish --registry=https://registry.npmjs.org   # scoped 包发布会自动公开
```

npm 仓库必须是公共源。像 `registry.npmmirror.com` 这样的镜像可以读，但**不能接受发布**，
所以要显式传 `--registry`。

版本号含义：`MAJOR.MINOR.PATCH`。破坏兼容的改动（例如工具名、参数、补丁结构变化）才动 MAJOR；
新增能力动 MINOR；修 Bug 动 PATCH。工具名和 `cordis.patch.yml` 里的行 id 属于对外契约，
改动时要在 CHANGELOG 里显式标注。