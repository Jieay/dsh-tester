#!/usr/bin/env node
/**
 * 静态扫描：lib/*.js 和入口文件里「调用了但既没 import 也没定义」的标识符。
 *
 * 为什么要这个：`readFile`（0.8.1）和 `hintKnowledgeUpdate`（0.11.3）两次都是函数体内引用了
 * 没 import 的名字，`node --check` 和真实加载都查不出来（顶层没引用就不报错），只有跑到那条路径才炸。
 * 这里不解析 AST，用正则做近似：收集所有 import 名 + 顶层 function/const/class 声明名，
 * 再找「xxx(」形式的调用，不在集合里的就报。会有少量误报（对象方法、可选链），所以只报「看起来像本地 helper」的：
 * 以大写字母或 camelCase 开头、不在全局白名单、且文件里有同名的 export 在别的文件。
 * 简化版：只检查「本仓库其他文件 export 了、但本文件没 import」的名字——这正是两次踩坑的形态。
 * @module dsh-tester/scripts/check-undef
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const files = [...readdirSync(ROOT).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, f)),
  ...readdirSync(join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, 'lib', f))]

// 1) 收集本仓库所有 export 的名字 → 哪个文件导出的
const exported = new Map() // name -> [files]
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    if (!exported.has(m[1])) exported.set(m[1], [])
    exported.get(m[1]).push(f)
  }
}

// 2) 每个文件：import 了什么、自己声明了什么
let bad = 0
// 去掉注释和字符串，避免把注释里的 `capture(` 当成调用。不追求精确，够用即可。
const stripComments = (src) => src
  // 块注释：保留内部换行，行号不变
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
for (const f of files) {
  const src = stripComments(readFileSync(f, 'utf8'))
  const have = new Set()
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from/g)) for (const n of m[1].split(',')) have.add(n.trim().split(/\s+as\s+/).pop())
  for (const m of src.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) have.add(m[1])
  // 调用：identifier( —— 排除前面是 . 或 $? 的（方法/可选链）
  for (const m of src.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1]
    if (have.has(name) || !exported.has(name)) continue
    if (exported.get(name).includes(f)) continue // 自己导出的
    // 找到行号
    const line = src.slice(0, m.index).split('\n').length
    console.error(`${f.replace(ROOT, '')}:${line}  调用了 ${name}() 但没 import（${exported.get(name).map((x) => x.replace(ROOT, '')).join(', ')} 有导出）`)
    bad += 1
  }
}
if (bad) process.exit(1)
console.log(`no undefined helper calls in ${files.length} files`)
