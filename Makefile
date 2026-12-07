# dsh-tester 开发入口。每个目标都是「真实检查」，不信退出码。
#
#   make help       列出所有命令
#   make check      语法 + 测试 + 发布前检查（不发布）
#   make test       只跑测试
#   make pack       看会发布什么（不发布）
#   make release    检查 → 发 npm → 真实安装验证（内部已含 check，不要先 make check）
#   make release-fast  同上但跳过测试套件（刚跑过测试、只想发的时候用）
#   make tag        给当前版本打 tag 并推送（不发 npm）
#   make install    重装到本机 DSH（link 安装，改了 patch 文件后用）

.PHONY: help check test pack release release-fast tag install

help:
	@echo "make check     语法 + 测试 + 发布前检查"
	@echo "make test      只跑测试"
	@echo "make pack      看会发布什么"
	@echo "make release      检查 → 发 npm → 真实安装验证"
	@echo "make release-fast 同上但跳过测试套件"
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

# publish.mjs 自己已经包含全部检查，这里不要再依赖 check，否则测试套件跑两遍。
release:
	node scripts/publish.mjs

tag:
	@git diff --quiet || (echo "✗ 工作区有未提交改动，先提交" && exit 1)
	@git diff --cached --quiet || (echo "✗ 有未提交的暂存" && exit 1)
	@v=$$(node -p "require('./package.json').version"); \
	head=$$(git rev-parse HEAD); \
	existing=$$(git rev-parse -q --verify "v$$v^{commit}" 2>/dev/null || true); \
	if [ -n "$$existing" ] && [ "$$existing" != "$$head" ]; then \
	  echo "✗ v$$v 已存在且指向 $${existing:0:7}，HEAD 是 $${head:0:7}"; \
	  echo "  要么先升版本号，要么确认该版本未发布后重打："; \
	  echo "  git tag -d v$$v && git push origin :refs/tags/v$$v && make tag"; exit 1; \
	fi; \
	if [ -n "$$existing" ]; then echo "✓ v$$v 已指向 HEAD"; \
	else git tag -a "v$$v" -m "Release v$$v" && git push origin "v$$v" && echo "✓ 已推送 v$$v"; fi

install:
	npm run check >/dev/null
	@echo "重装后需要重启 DSH 才能加载新代码"
	@dsh plugin remove @jieay/dsh-tester 2>/dev/null || true
	@dsh plugin install "$(pwd)" 2>/dev/null || \
	  echo "请手动：在 DSH 插件管理器里 remove_bundle 再 install_bundle $(pwd)"

release-fast:
	node scripts/publish.mjs --fast
