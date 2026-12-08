#!/usr/bin/env node
// 检查模型写文档用的 CommonJS 包真的能按包名 require、能生成合法文件：
//   1. engine/vendor/office/node_modules/docx 和 pptxgenjs 的 package.json 正确（name、version、main=index.js、没有 type）
//   2. 用子进程 node + NODE_PATH=<engine/vendor/office/node_modules>（不设别的路径）跑：
//        const docx = require("docx"); const pptxgen = require("pptxgenjs");
//      断言 docx.Document / docx.Packer.toBuffer 是函数，pptxgen 本身是构造函数
//   3. 用 docx 生成一个最小 .docx，写到临时目录，是合法 zip，里面有 word/document.xml
//   4. 用 pptxgenjs 生成一个最小 .pptx，写到临时目录，是合法 zip，里面有 ppt/presentation.xml
//   5. 项目自己的 node_modules 优先：临时项目里放一份假的 node_modules/docx，同样的 NODE_PATH 下必须拿到假的
//   6. SOURCES.txt / LICENSES.txt 在，版本、许可证、sha256 都有记录
//   7. node tools/build-office-bundles.mjs --check 能过（重新打包后逐字节一致）
//
//   source tools/env.sh
//   node tools/test-office-bundles.cjs
//
// 不碰手机、不跑 Gradle；临时文件用完就删。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const office = path.join(root, 'engine', 'vendor', 'office')
const officeNodeModules = path.join(office, 'node_modules')
const docxDir = path.join(officeNodeModules, 'docx')
const pptxDir = path.join(officeNodeModules, 'pptxgenjs')

/** 读 zip 的中央目录，返回条目名；顺便检查每个本地文件头的签名。不是合法 zip 会断言失败。 */
function zipEntries(bytes) {
  const eocdSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const eocd = bytes.lastIndexOf(eocdSignature)
  assert.ok(eocd >= 0, '不是 zip：找不到中央目录结尾（EOCD）')
  const count = bytes.readUInt16LE(eocd + 10)
  const directoryOffset = bytes.readUInt32LE(eocd + 16)
  assert.ok(count > 0, 'zip 里没有任何文件')
  assert.ok(directoryOffset < eocd, 'zip 的中央目录偏移不对')
  const entries = []
  let at = directoryOffset
  for (let index = 0; index < count; index += 1) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50, `第 ${index + 1} 个中央目录项签名不对`)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extraLength = bytes.readUInt16LE(at + 30)
    const commentLength = bytes.readUInt16LE(at + 32)
    const localOffset = bytes.readUInt32LE(at + 42)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    assert.equal(bytes.readUInt32LE(localOffset), 0x04034b50, `${name} 的本地文件头签名不对`)
    entries.push(name)
    at += 46 + nameLength + extraLength + commentLength
  }
  assert.ok(at <= eocd, 'zip 的中央目录越界')
  return entries
}

/** 子进程环境只给 NODE_PATH，不塞开发机的其他路径。 */
function childEnv() {
  return { NODE_PATH: officeNodeModules }
}

/**
 * 在临时目录里跑一段 require("docx") / require("pptxgenjs") 的脚本。
 * 脚本里只能按包名引用，不能出现仓库路径。
 */
const GENERATE_SCRIPT = `'use strict'
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const docx = require("docx");
const pptxgen = require("pptxgenjs");
assert.equal(typeof docx.Document, "function", "docx.Document 不是函数");
assert.equal(typeof docx.Packer.toBuffer, "function", "docx.Packer.toBuffer 不是函数");
assert.equal(typeof docx.Paragraph, "function", "docx.Paragraph 不是函数");
assert.equal(typeof pptxgen, "function", "pptxgen 不是构造函数");
(async () => {
  const out = process.argv[2];
  const doc = new docx.Document({
    sections: [{ children: [
      new docx.Paragraph({ text: "ZCode 最小 Word 测试" }),
      new docx.Paragraph({ children: [new docx.TextRun({ text: "中文正文", bold: true })] })
    ] }]
  });
  const docxBytes = await docx.Packer.toBuffer(doc);
  fs.writeFileSync(path.join(out, "minimal.docx"), docxBytes);

  const pptx = new pptxgen();
  pptx.layout = "LAYOUT_16x9";
  const slide = pptx.addSlide();
  slide.addText("ZCode 最小 PPT 测试", { x: 0.5, y: 0.5, w: 8, h: 0.8, fontSize: 24 });
  const pptxBytes = await pptx.write({ outputType: "nodebuffer" });
  fs.writeFileSync(path.join(out, "minimal.pptx"), pptxBytes);

  console.log(JSON.stringify({ docxBytes: docxBytes.length, pptxBytes: pptxBytes.length, docxExports: Object.keys(docx).length }));
})().catch((error) => { console.error(error); process.exit(1); });
`

try {
  assert.ok(Number(process.versions.node.split('.')[0]) >= 24, `需要 Node 24（当前 ${process.versions.node}，先 source tools/env.sh）`)
  let passed = 0

  // 1. 包结构。
  for (const [dir, name, version] of [
    [docxDir, 'docx', '9.16.2'],
    [pptxDir, 'pptxgenjs', '4.0.1'],
  ]) {
    const manifestPath = path.join(dir, 'package.json')
    assert.ok(fs.existsSync(manifestPath), `缺少 ${path.relative(root, manifestPath)}`)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    assert.equal(manifest.name, name, `${name}/package.json 的 name 不对`)
    assert.equal(manifest.version, version, `${name}/package.json 的 version 不对`)
    assert.equal(manifest.main, 'index.js', `${name}/package.json 的 main 必须是 index.js`)
    assert.ok(!('type' in manifest), `${name}/package.json 不能有 type 字段（有就按 ESM 解释了）`)
    assert.ok(fs.existsSync(path.join(dir, 'index.js')), `缺少 ${name}/index.js`)
    assert.ok(fs.statSync(path.join(dir, 'index.js')).size > 0, `${name}/index.js 是空文件`)
  }
  assert.ok(!fs.existsSync(path.join(office, 'docx.mjs')), '旧的 docx.mjs 还在（新约定是 CommonJS 包，不要 ESM 单文件）')
  assert.ok(!fs.existsSync(path.join(office, 'pptxgenjs.mjs')), '旧的 pptxgenjs.mjs 还在（新约定是 CommonJS 包，不要 ESM 单文件）')
  passed += 1

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-office-test-'))
  try {
    // 2. 用子进程 + NODE_PATH 真的 require，并生成两份最小文档。
    const project = path.join(work, 'plain-project')
    const out = path.join(work, 'out')
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(out, { recursive: true })
    const script = path.join(project, 'generate.cjs')
    fs.writeFileSync(script, GENERATE_SCRIPT)
    const generated = spawnSync(process.execPath, [script, out], { cwd: project, env: childEnv(), encoding: 'utf8' })
    assert.equal(generated.status, 0, `子进程 require("docx")/require("pptxgenjs") 失败：${generated.stderr || generated.stdout}`)
    const summary = JSON.parse(generated.stdout.trim().split('\n').pop())
    assert.ok(summary.docxExports >= 100, `docx 只拿到 ${summary.docxExports} 个导出，require 没有把库全部交出来`)
    passed += 1

    // 3. docx 是合法 zip，里面有 word/document.xml。
    const docxPath = path.join(out, 'minimal.docx')
    assert.ok(fs.existsSync(docxPath), '没有生成 minimal.docx')
    const docxBytes = fs.readFileSync(docxPath)
    assert.ok(docxBytes.length > 0, '生成的 .docx 是空文件')
    const docxEntries = zipEntries(docxBytes)
    assert.ok(docxEntries.includes('word/document.xml'), `生成的 .docx 里没有 word/document.xml（条目：${docxEntries.join('、')}）`)
    passed += 1

    // 4. pptx 是合法 zip，里面有 ppt/presentation.xml。
    const pptxPath = path.join(out, 'minimal.pptx')
    assert.ok(fs.existsSync(pptxPath), '没有生成 minimal.pptx')
    const pptxBytes = fs.readFileSync(pptxPath)
    assert.ok(pptxBytes.length > 0, '生成的 .pptx 是空文件')
    const pptxEntries = zipEntries(pptxBytes)
    assert.ok(pptxEntries.includes('ppt/presentation.xml'), `生成的 .pptx 里没有 ppt/presentation.xml（条目：${pptxEntries.join('、')}）`)
    passed += 1

    // 5. 项目自己的 node_modules 优先：临时项目里放一份假的 docx，必须拿到它。
    const localProject = path.join(work, 'local-project')
    const fakeDocx = path.join(localProject, 'node_modules', 'docx')
    fs.mkdirSync(fakeDocx, { recursive: true })
    fs.writeFileSync(path.join(fakeDocx, 'package.json'), JSON.stringify({ name: 'docx', version: '0.0.0-local', main: 'index.js' }))
    fs.writeFileSync(path.join(fakeDocx, 'index.js'), 'module.exports = { marker: "local-docx" };\n')
    const priorityScript = path.join(localProject, 'priority.cjs')
    fs.writeFileSync(priorityScript, 'console.log(JSON.stringify({ marker: require("docx").marker }));\n')
    const priority = spawnSync(process.execPath, [priorityScript], { cwd: localProject, env: childEnv(), encoding: 'utf8' })
    assert.equal(priority.status, 0, `优先级测试失败：${priority.stderr || priority.stdout}`)
    const priorityResult = JSON.parse(priority.stdout.trim().split('\n').pop())
    assert.equal(priorityResult.marker, 'local-docx', '项目自己的 node_modules 没有优先，NODE_PATH 把同名包抢了')
    passed += 1

    // 6. 来源和许可证。
    const sources = fs.readFileSync(path.join(office, 'SOURCES.txt'), 'utf8')
    const licenses = fs.readFileSync(path.join(office, 'LICENSES.txt'), 'utf8')
    for (const fact of ['docx 9.16.2', 'pptxgenjs 4.0.1', 'node_modules/docx/index.js', 'node_modules/pptxgenjs/index.js', 'MIT', 'sha256']) {
      assert.ok(sources.includes(fact), `SOURCES.txt 里缺少 ${fact}`)
    }
    assert.ok(/[0-9a-f]{64}/.test(sources), 'SOURCES.txt 里没有 sha256 值')
    assert.ok(licenses.includes('Permission is hereby granted'), 'LICENSES.txt 里没有 MIT 许可证全文')
    passed += 1

    // 7. 重新打包，和仓库里的逐字节比对。
    const check = spawnSync(process.execPath, [path.join(root, 'tools', 'build-office-bundles.mjs'), '--check'], { cwd: root, stdio: 'inherit' })
    assert.equal(check.status, 0, 'tools/build-office-bundles.mjs --check 没有通过')
    passed += 1

    console.log(
      `ok：${passed} 组检查全部通过（require("docx") 拿到 ${summary.docxExports} 个导出，docx ${(docxBytes.length / 1024).toFixed(0)} KB 含 word/document.xml，` +
        `pptx ${(pptxBytes.length / 1024).toFixed(0)} KB 含 ppt/presentation.xml，项目自己的 node_modules 优先，来源和许可证齐全，--check 逐字节一致）`,
    )
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
