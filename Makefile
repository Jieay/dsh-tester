# dsh-tester 开发入口。每个目标都是「真实检查」，不信退出码。
#
#   make help       列出所有命令
#   make check      语法 + 测试 + 发布前检查（不发布）
#   make test       只跑测试
#   make pack       看会发布什么（不发布）
#   make release    检查 → 发 npm → 真实安装验证
#   make tag        给当前版本打 tag 并推送（不发 npm）
#   make install    重装到本机 DSH（link 安装，改了 patch 文件后用）

.PHONY: help check test pack release tag install

help:
	@echo "make check     语法 + 测试 + 发布前检查"
	@echo "make test      只跑测试"
	@echo "make pack      看会发布什么"
	@echo "make release   检查 → 发 npm → 真实安装验证"
	@echo "make tag       打 tag 并推送"
	@echo "make install   重装到本机 DSH"

check:
	npm run check
	npm test
	node scripts/publish.mjs --check

test:
	npm test

pack:
	node scripts/publish.mjs --dry-run

release: check
	node scripts/publish.mjs

tag:
	@git diff --quiet || (echo "工作区有未提交改动" && exit 1)
	@git diff --cached --quiet || (echo "有未提交的暂存" && exit 1)
	@v=$$(node -p "require('./package.json').version"); \
	git rev-parse -q --verify "v$$v^{commit}" >/dev/null 2>&1 && echo "v$$v 已存在" || \
	(git tag -a "v$$v" -m "Release v$$v" && git push origin "v$$v" && echo "已推送 v$$v")

install:
	npm run check >/dev/null
	@echo "重装后需要重启 DSH 才能加载新代码"
	@dsh plugin remove @jieay/dsh-tester 2>/dev/null || true
	@dsh plugin install "$(pwd)" 2>/dev/null || \
	  echo "请手动：在 DSH 插件管理器里 remove_bundle 再 install_bundle $(pwd)"
