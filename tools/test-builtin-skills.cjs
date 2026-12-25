#!/usr/bin/env node
// 验证内置技能（engine/builtin-skills.mjs 和 engine/skills/ 下的每一份 SKILL.md，名单见下面的 EXPECTED）。
//
//   node tools/test-builtin-skills.cjs
//
// 守住这些事：
//   1. 十五份技能都在，文件头的 name 和目录名一致，我们自己写的那些 description 不为空、不超过 250 字符、单个文件不超过 350 行。
//      从上游原样复制的 dynamic-workflows 不按这几条查（它本来就长、文件头多一项），只核对她和 NOTICE.md 里记的哈希一致。
//   2. 装到用户的技能目录之后和项目里的文件一字不差；已经一样时不重写；被改过或删掉会在下次启动时还原。
//   3. names 参数只装指定的那几份（browser-bridge.mjs 和 build-tools.mjs 各自只管自己那一份）。
//   4. 技能正文里不许再出现已经过时的说法（老毛病、1.5.9 之前的能力），写回去就是在教模型绕不存在的坑。
'use strict'
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const engineDir = path.resolve(__dirname, '..', 'engine')
const skillsRoot = path.join(engineDir, 'skills')
const { builtinSkills, installBuiltinSkills } = require(path.join(engineDir, 'builtin-skills.mjs'))

// 无线调试没有单独的一份（1.6.5 开发期间有过，后来退役）：规矩写在六个 adbw_ 工具自己的说明里。
const EXPECTED = ['c-go-projects', 'cli', 'java-projects', 'documents', 'dynamic-workflows', 'git', 'media', 'nas', 'npm-packages', 'protobuf', 'python-run', 'vault', 'yq', 'zcode-browser', '涂鸦zcode使用引导']
// 原样从上游复制来的技能（1.6.0 的 dynamic-workflows）：它很长、文件头比我们的多一项，是上游教模型写工作流的完整说明。
// 不按「我们自己写的技能」的规矩查它，只钉住「没人动过」——哈希记在它目录里的 NOTICE.md。
const VENDORED = ['dynamic-workflows']
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-skills-')))
let passed = 0
const test = (name, body) => { body(); passed++ }

/** engine/skills 下所有 .md 的绝对路径（SKILL.md、references、scenes、NOTICE 都算）。 */
const markdownFiles = fs.readdirSync(skillsRoot, { recursive: true })
  .map(name => path.join(skillsRoot, name))
  .filter(file => file.endsWith('.md') && fs.statSync(file).isFile())
const isVendored = file => VENDORED.some(name => path.relative(skillsRoot, file).split(path.sep)[0] === name)

try {
  const skills = builtinSkills(engineDir)
  const byName = Object.fromEntries(skills.map(skill => [skill.name, skill]))

  test('十五份内置技能都在；我们自己写的文件头规范、单个文件不超过 350 行', () => {
    assert.deepEqual(skills.map(skill => skill.name).sort((a, b) => a.localeCompare(b, 'en')), [...EXPECTED].sort((a, b) => a.localeCompare(b, 'en')))
    for (const skill of skills) {
      assert.match(skill.content, new RegExp('^---\\nname: ' + escape(skill.name) + '\\n'), `${skill.name}：name 要和目录名一致`)
      if (VENDORED.includes(skill.name)) continue
      const head = skill.content.match(/^---\n([\s\S]*?)\n---\n/)
      assert.ok(head, `${skill.name}：文件头要有 --- 包起来的一段`)
      const keys = head[1].split('\n').filter(line => line.trim()).map(line => line.slice(0, line.indexOf(':')))
      assert.deepEqual(keys, ['name', 'description'], `${skill.name}：文件头只能有 name 和 description`)
      const description = head[1].slice(head[1].indexOf('description:') + 'description:'.length).trim()
      assert.ok(description.length > 0, `${skill.name}：description 不能为空`)
      assert.ok(description.length <= 250, `${skill.name}：description 有 ${description.length} 字符，超过 250`)
      // 中英文触发词都要有：模型可能用中文说「写文档」，也可能说 docx / go build。
      assert.match(description, /[A-Za-z]{2,}/, `${skill.name}：description 要有英文触发词（库名、命令名这类）`)
    }
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const text = fs.readFileSync(file, 'utf8')
      const lines = text.split('\n').length
      assert.ok(lines <= 350, `${path.relative(skillsRoot, file)} 有 ${lines} 行，超过 350`)
      assert.ok(!text.includes('没有项目依赖目录'), `${path.relative(skillsRoot, file)} 还写着过时的「没有项目依赖目录」`)
    }
  })

  test('dynamic-workflows：正文是上游原样复制的那份、没被改过；文件头的说明是中文', () => {
    const dir = path.join(skillsRoot, 'dynamic-workflows')
    const notice = fs.readFileSync(path.join(dir, 'NOTICE.md'), 'utf8')
    const pinned = [...notice.matchAll(/^([0-9a-f]{64})  (\S+\.md)$/gm)]
    assert.equal(pinned.length, 3, 'NOTICE.md 里应当记着三个文件的哈希')
    for (const [, digest, name] of pinned) {
      assert.equal(sha256(path.join(dir, name)), digest, `${name} 和 NOTICE.md 里记的不一样了：要么是不小心改了，要么是升级了上游——后者要把 NOTICE.md 里的来源版本和哈希一起更新`)
    }
    const content = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
    // 文件头的两行说明是我们译成中文的（设置页「技能」显示的就是 description），可以改；文件头以下的正文必须和上游一字不差。
    const body = content.slice(content.indexOf('\n---\n', 4) + 5)
    const bodyDigest = notice.match(/^正文（文件头以下）的 sha256：`([0-9a-f]{64})`$/m)
    assert.ok(bodyDigest, 'NOTICE.md 里要记着 SKILL.md 正文的哈希')
    assert.equal(crypto.createHash('sha256').update(body, 'utf8').digest('hex'), bodyDigest[1], 'SKILL.md 的正文被改过：这一份要保持和上游一样')
    const head = content.match(/^---\n([\s\S]*?)\n---\n/)[1]
    for (const key of ['description', 'when_to_use']) {
      const line = head.split('\n').find((text) => text.startsWith(`${key}:`)) ?? ''
      assert.match(line, /[一-龥]{4,}/, `${key} 要是中文（其余几份内置技能的说明都是中文）`)
      assert.match(line, new RegExp(`^${key}: ".*"$`), `${key} 要保持单行的双引号串（上游按「每行一个键」读文件头）`)
    }
    // 那些工作流工具的「技能门」点名的就是这个名字，名字错了工具就永远不肯接受脚本。
    assert.match(content, /^---\nname: dynamic-workflows\n/)
    // 手机上没有定时自动化（docs/01 的 A47），上游这份说明里也不该让模型以为有。
    for (const [, , name] of pinned) assert.ok(!/cron|schedule/i.test(fs.readFileSync(path.join(dir, name), 'utf8')), `${name} 里出现了定时 / cron 的说法，和「手机上没有自动化」冲突，要来核对`)
  })

  test('涂鸦zcode使用引导：android-cli 的内容都并进来了；外置工具十七个（1.7.7 新增 Pandoc），子项、依赖、GDB 指路齐全', () => {
    const guide = byName['涂鸦zcode使用引导'].content
    for (const needed of ['$TMPDIR', 'Download', 'c-go-projects', 'java-projects', 'zcode-browser', '/system/bin', 'toybox', 'PATH', 'patch', 'make', 'jq', '/proc/version', 'fetch', 'busybox', '文件访问范围', '命令底线', 'chaquopy-ext', 'go-run', 'go build', '.zcode/artifacts/', 'Python（外置）', 'ffmpeg（外置）', 'curl（外置）', 'Rust（外置）', 'JDK（外置）', 'Dart（外置）', 'R工程（外置）', '设置 → CLI', 'cli-libtv', 'cli-python', 'cli-ffmpeg', 'cli-curl', 'cli-rust', 'cli-jdk', 'cli-dart', 'cli-r', '`r` / `r-script`', '科学计算（外置', '`octave`', 'cli-octave', 'PHP（外置）', 'cli-php', '`.php`', 'composer.json', '`php`', 'ImageMagick（外置）', 'cli-imagemagick', '`imagemagick`', 'C#（外置）', 'cli-dotnet', '`.csproj`', '`.sln`', 'SQLLine（外置）', 'cli-sqlline', 'sqlline', 'JDBC', 'SQLite', 'SSH（外置）', 'cli-ssh', '`ssh`', 'OpenSSH 10.0p2', 'OCR（外置）', 'LaTeX（外置）', 'cli-ocr', 'cli-latex', 'PP-OCRv6 small', '不联网', 'XeLaTeX', '项目管理', '十七个', 'Pandoc（外置）', 'cli-pandoc', '16 个 `gdb_*` 工具', 'zcode_pdb', 'zcode_jdb', '16 个 `pdb_*` 工具', '16 个 `jdb_*` 工具']) {
      assert.ok(guide.includes(needed), `使用引导里缺少「${needed}」`)
    }
    // 外置工具写死「七个 / 八个 / 九个 / 十个」的地方都要跟着改成十三个。
    for (const stale of ['`Dart（外置）` 七个', '`Dart（外置）` 八个', '`Dart（外置）` 十个', '`Dart（外置）`，安装、开关', '`cli-jdk` / `cli-dart`）', '`cli-dart` / `cli-r`）', '`Dart（外置）`、`R工程` 八个', '`科学计算` 九个', '`PHP（外置）` 十个', '`cli-octave`；外置 JDK', '**没有**：`wget`、`ssh`']) {
      assert.ok(!guide.includes(stale), `使用引导里外置工具的名单还没跟上：「${stale}」`)
    }
    assert.ok(!guide.includes('九个') && !guide.includes('十个') && !guide.includes('十一个') && !guide.includes('十二个') && !guide.includes('十三个') && !guide.includes('十四个'), '使用引导里还把外置工具写成九个、十个、十一个、十二个、十三个或十四个')
    // 命令底线那一段必须把「不许绕」说死：模型换个写法去试，比不拦还糟。
    assert.ok(guide.includes('不要换个写法、换个命令或换个工具去绕'), '使用引导里的命令底线要写明不要绕')
    // android-cli 已经删掉、内容并进来了，不能再指向那一份。
    assert.ok(!guide.includes('android-cli'), '使用引导还在提 android-cli，那一份已经删了')
    // 1.6.7：不再由模型调 cli_install，设置页直接安装。
    for (const stale of ['cli_install', '清单里现在只有', '没有安装按钮', '**没有**：`python3`']) {
      assert.ok(!guide.includes(stale), `使用引导里还有 1.6.6 过时说法：「${stale}」`)
    }
    assert.ok(guide.includes('默认只有内置 `python_run`'), '使用引导要写明默认只有内置 python_run，装了外置 Python 才有命令行 python')
    // 使用引导的目录名单必须跟着唯一护栏名单补齐；private 不能只被概括成“只读”。
    for (const needed of ['files/protoc', 'files/gdb', 'files/vault', 'files/run/private', '其中 `files/run/private` 连读都不许']) {
      assert.ok(guide.includes(needed), `使用引导的受保护 / 秘密目录名单缺少「${needed}」`)
    }
  })

  test('yq：内置命令不是外置 CLI、不在 builtin；固定安全限制、路径门禁、机器调用、分工和工作区交接齐全', () => {
    const yq = byName['yq'].content
    for (const needed of [
      '`yq`', '内置命令', '不是外置 CLI 工具', '不在「设置 → CLI」', '没有 `cli-yq` 随行技能', '不在 `zc-tool builtin` 白名单',
      '`zc-tool builtin yq` 会返回 126', '--security-disable-env-ops=true', '--security-disable-file-ops=true',
      '不能传任何 `--security-*` 参数', 'system', 'allow-write-any-path', 'unsafe shell',
      'Lua / shell / sh 输入输出已经在编译时移除', 'yq_nolua,yq_noshell,yq_nosh',
      '--from-file', '--split-exp-file', '--front-matter', '-f...', '.yq 表达式文件',
      '普通输入文件和 `-i` 目标', '当前项目目录', 'Download', '普通非符号链接文件', 'canonical path 不得越界',
      '`split-exp` 只能在当前目录内', '`-i` 仍由 YQ', '-p=...', '-o=...', '--no-colors', '不要随意加 `-e`',
      'stdout 放数据', 'stderr 放错误', 'jq', 'PyYAML', 'Node', 'js-yaml', 'read_document', '工作区', '模型转递', '.zcode/artifacts/',
      '--version', '--help', '项目管理 → 项目依赖', '没有运行期下载',
    ]) {
      assert.ok(yq.includes(needed), `yq 技能里缺少「${needed}」`)
    }
    // 危险能力必须明确写成禁止，而不是写成可用的做法。
    for (const needed of ['不得打开 system 操作', '不得放宽写路径', '不得使用 unsafe shell 输出', '都不可用']) {
      assert.ok(yq.includes(needed), `yq 技能里缺少禁止说明「${needed}」`)
    }
    // 不新增外置随行技能、不把 yq 混进内置名单的随行技能。
    assert.ok(!fs.existsSync(path.join(engineDir, 'cli', 'skills', 'cli-yq')), '不应新增 cli-yq 随行技能')
    assert.ok(!fs.existsSync(path.join(engineDir, 'cli', 'skills', 'yq')), '不应新增 yq 外置随行技能')
    // 使用引导和 cli 技能都要有真实路由：内置、不是外置 CLI、不是 builtin。
    const guide = byName['涂鸦zcode使用引导'].content
    for (const needed of ['内置 `yq`', '不是外置 CLI', '不在「设置 → CLI」', '不在 `zc-tool builtin` 名单', '`yq` 技能', 'yq -p=json -o=yaml']) {
      assert.ok(guide.includes(needed), `使用引导里缺少 yq 路由「${needed}」`)
    }
    const cli = byName['cli'].content
    for (const needed of ['内置 `yq` 不是外置 CLI', '不占这 17 个外置工具的名额', '不在 `zc-tool builtin` 名单里', '第一批 10 个', '工作区模型转递', '`zc-tool builtin yq` 返回 126']) {
      assert.ok(cli.includes(needed), `cli 技能里缺少 yq 路由「${needed}」`)
    }
  })

  test('内置 Poppler（pdftotext / pdftoppm / pdfinfo）：不占外置、不进 builtin、无专用 MCP、工作区交接与环境/缓存契约一致', () => {
    const { BUILTIN_COMMANDS } = require(path.join(engineDir, 'cli', 'builtin-tools.mjs'))
    assert.deepEqual(BUILTIN_COMMANDS, ['make', 'git', 'node', 'jq', 'rg', 'tree', 'patch', 'zip', 'xz', '7zz'], 'builtin 白名单不得加入 Poppler 命令')
    assert.ok(!fs.existsSync(path.join(engineDir, 'cli', 'skills', 'cli-poppler')), '不得新增 cli-poppler 外置随行技能')

    const docs = byName['documents'].content
    for (const needed of ['pdftotext', 'pdftoppm', 'pdfinfo', 'libzcpdftotext.so', 'libzcpdftoppm.so', 'libzcpdfinfo.so', 'bionic', '不是外置 CLI', '不在 `zc-tool builtin` 名单', '返回 126', '防误操作与资源预算，不是对抗性沙箱', '-upw', '-opw', '50 页', 'DPI', 'RSS 512 MiB', 'RSS 768 MiB', '暂存后发布', '不碰目标目录里未列名的 siblings', 'ZCODE_POPPLER_DATA', 'FONTCONFIG_FILE', '只由 wrapper 在 exec 前给子进程设置', 'PythonHost', 'cache/poppler-fontconfig', '不是项目级构建依赖', 'files/poppler', '不是秘密目录', '模型转递工作区文件', 'read_document']) {
      assert.ok(docs.includes(needed), `documents 的 Poppler 契约缺少「${needed}」`)
    }
    const guide = byName['涂鸦zcode使用引导'].content
    for (const needed of ['pdftotext', 'pdftoppm', 'pdfinfo', '不在 `zc-tool builtin` 名单', '`files/poppler`']) {
      assert.ok(guide.includes(needed), `使用引导缺少 Poppler 路由「${needed}」`)
    }
    const cli = byName['cli'].content
    for (const needed of ['`pdftotext` / `pdftoppm` / `pdfinfo`', 'zc-tool builtin pdftotext', '模型转递', 'FONTCONFIG_*']) {
      assert.ok(cli.includes(needed), `cli 缺少 Poppler 边界「${needed}」`)
    }
    const py = byName['python-run'].content
    for (const needed of ['`pdftotext` / `pdftoppm` / `pdfinfo`', 'PythonHost', '没有**注入 `ZCODE_POPPLER_DATA`', 'cwd=<工作区绝对路径>', 'cache/poppler-fontconfig', '而非项目依赖']) {
      assert.ok(py.includes(needed), `python-run 缺少 Poppler 交接说明「${needed}」`)
    }
    const cgo = byName['c-go-projects'].content
    for (const needed of ['pdftotext', 'PDFTOTEXT_EXE', 'command -v pdftotext', 'add_custom_command', 'make_directory', 'BYPRODUCTS', '返回 126']) {
      assert.ok(cgo.includes(needed), `c-go-projects 缺少 Poppler CMake 入口说明「${needed}」`)
    }
    for (const [name, needles] of [
      ['cli-ocr', ['pdftoppm', 'zc-tool builtin pdftotext', '工作区', '$TMPDIR', '不在 `zc-tool builtin` 名单']],
      ['cli-latex', ['pdftotext -layout', 'pdfinfo', 'pdftoppm', '不在 `zc-tool builtin`', '模型转递']],
      ['cli-imagemagick', ['pdftoppm', 'pdftotext', 'pdfinfo', 'zc-tool builtin pdftotext', '返回 126', '不在 `zc-tool builtin`']],
    ]) {
      const text = fs.readFileSync(path.join(engineDir, 'cli', 'skills', name, 'SKILL.md'), 'utf8')
      for (const needle of needles) assert.ok(text.includes(needle), `${name} 缺少 Poppler 联动「${needle}」`)
    }
    const server = fs.readFileSync(path.join(engineDir, 'documents', 'server.mjs'), 'utf8')
    assert.ok(server.includes('pdftoppm'), 'read_document 工具说明要包含内置 pdftoppm 栅格化路径')

    // 1.7.7 外置工具是 17 个：内置技能与随行技能里旧「16 个外置工具名额」负向清零（历史版本段落不在这些技能里）。
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const text = fs.readFileSync(file, 'utf8')
      for (const stale of ['16 个外置工具', '16个外置工具', '十六个外置工具', '16 external tool slots']) {
        assert.ok(!text.includes(stale), `${path.relative(skillsRoot, file)} 还写着旧外置工具名额：「${stale}」`)
      }
    }
    const cliSkillsDir = path.join(engineDir, 'cli', 'skills')
    for (const dir of fs.readdirSync(cliSkillsDir)) {
      const file = path.join(cliSkillsDir, dir, 'SKILL.md')
      if (!fs.existsSync(file)) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const stale of ['16 个外置工具', '16个外置工具', '十六个外置工具']) {
        assert.ok(!text.includes(stale), `${dir}/SKILL.md 还写着旧外置工具名额：「${stale}」`)
      }
    }
    const builtinMcpKt = fs.readFileSync(path.join(engineDir, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'data', 'BuiltinMcp.kt'), 'utf8')
    assert.ok(!builtinMcpKt.includes('16 个外置工具名额'), 'BuiltinMcp.kt 注释还写 16 个外置工具名额')
    assert.ok(builtinMcpKt.includes('17 个外置工具名额'), 'BuiltinMcp.kt 注释应写 17 个外置工具名额')
    for (const name of ['documents', 'java-projects', 'python-run']) {
      assert.ok(byName[name].content.includes('17 个外置工具名额'), `${name} 应写「不占 17 个外置工具名额」`)
    }

    // 统一 PDF 路由：直接看页 document_screenshot；工作区 PNG/JPEG/PPM 优先 pdftoppm；文字/页数用 pdftotext/pdfinfo/read_document；ImageMagick 只接 PS/EPS 与复杂后处理。
    const cliIm = fs.readFileSync(path.join(cliSkillsDir, 'cli-imagemagick', 'SKILL.md'), 'utf8')
    assert.ok(cliIm.includes('17 个外置工具名额'), 'cli-imagemagick 的 Poppler 说明应写 17 个外置工具名额')
    const browserMcp = fs.readFileSync(path.join(engineDir, 'browser-mcp.mjs'), 'utf8')
    const mediaMcp = fs.readFileSync(path.join(engineDir, 'media-mcp.mjs'), 'utf8')
    const pdfRouteNeedles = ['document_screenshot', 'pdftoppm', 'pdftotext', 'pdfinfo', 'read_document', 'PNG/JPEG/PPM', 'PS / EPS', '复杂后处理']
    for (const [label, text] of [['documents', docs], ['media', byName['media'].content], ['python-run', py], ['cli-imagemagick', cliIm]]) {
      for (const needle of [...pdfRouteNeedles, 'Pandoc（外置）', 'LaTeX（外置）', '--template=zcode', 'latex build']) {
        assert.ok(text.includes(needle), `${label} 的统一 PDF / 可选文字 PDF 路由缺少「${needle}」`)
      }
      for (const stale of ['读 PDF / PS / EPS', 'SVG / PDF 转换', '读 PDF 等内置图像工具', '需要把 PDF 页面或 PS / EPS 转成图片时']) {
        assert.ok(!text.includes(stale), `${label} 还把普通 PDF 路由推给外置 ImageMagick：「${stale}」`)
      }
    }
    for (const [label, text] of [['browser-mcp.mjs', browserMcp], ['media-mcp.mjs', mediaMcp], ['documents/server.mjs', server]]) {
      for (const needle of pdfRouteNeedles) assert.ok(text.includes(needle), `${label} 缺少 PDF 路由「${needle}」`)
      assert.ok(!text.includes('需要把 PDF 页面或 PS / EPS 转成图片时'), `${label} 还把 PDF 转图直接推给外置 ImageMagick`)
      assert.ok(!text.includes('读 PDF / PS / EPS'), `${label} 还把「读 PDF / PS / EPS」写成 ImageMagick 补位`)
    }
    for (const needle of ['Pandoc', 'latex build', '--template=zcode']) assert.ok(browserMcp.includes(needle), `browser-mcp.mjs 丢了可选文字 PDF 路径「${needle}」`)

    const kotlinIntros = fs.readFileSync(path.join(engineDir, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'ui', 'composer', 'EngineBuiltinSkills.kt'), 'utf8')
    for (const name of ['media', 'python-run', 'documents']) {
      const match = kotlinIntros.match(new RegExp('"' + name + '" to "([^"]*)"'))
      assert.ok(match, `EngineBuiltinSkills.kt 找不到 ${name} 英文介绍`)
      for (const needle of ['document_screenshot', 'pdftoppm', 'pdftotext', 'pdfinfo', 'read_document', 'PS / EPS', 'Pandoc (external)', 'LaTeX (external)', 'latex build']) {
        assert.ok(match[1].includes(needle), `EngineBuiltinSkills ${name} 英文介绍缺少「${needle}」`)
      }
      for (const stale of ['camera RAW, SVG, PDF', 'SVG / PDF)', 'TIFF, PSD, camera RAW, SVG, PDF']) {
        assert.ok(!match[1].includes(stale), `EngineBuiltinSkills ${name} 英文介绍还把 PDF 归给 ImageMagick：「${stale}」`)
      }
    }
  })

  test('cli：17 个外置工具、显示名、统一入口/转递/builtin/cc/serve、1.7.5 项目依赖与 OCR/LaTeX 限制；1.7.7 新增 Pandoc', () => {
    const cli = byName['cli'].content
    // 1.7.7：17 个工具；显示名带（外置）的按清单，libtv 不动；项目依赖按项目隔离并在项目管理清理。
    // 保留 OCR / LaTeX：它们是 Python 卡片下的子项，先装并开 Python；serve 只支持 php / python。Godot 撤下。
    for (const needed of ['cli_list', 'cli_run', 'cli_serve', 'cli_stop', 'cli_services', 'zc-tool', 'builtin', '转递', 'libtv', 'Python（外置）', 'ffmpeg（外置）', 'curl（外置）', 'Rust（外置）', 'JDK（外置）', 'Dart（外置）', 'R工程（外置）', '科学计算（外置）', 'OCR（外置）', 'LaTeX（外置）', 'cli-libtv', 'cli-python', 'cli-ffmpeg', 'cli-curl', 'cli-rust', 'cli-jdk', 'cli-dart', 'cli-r', 'cli-ocr', 'cli-latex', 'jdk-javac', 'jdk-cache', 'GRADLE_USER_HOME', 'MAVEN_OPTS', 'ANDROID_USER_HOME', '"program": "cargo"', 'dart <子命令>', 'dart compile exe', 'PUB_CACHE', '"program": "r-script"', '`r-script`', 'R_LIBS_USER', 'r-lib', '纯 R 包安装未真机验证', '设置 → CLI', '没有安装', 'Download', '整个存储', '已停用', '126', 'SSL_CERT_FILE', '不主动劝装', '`octave`', 'cli-octave', 'PHP（外置）', 'cli-php', '`php`', 'php --version', 'PHP 8.4.29', 'Debian 13 官方包', '8 GB', '35 MB', '111 MB', 'COMPOSER_CACHE_DIR', 'composer-cache', '第二套 glibc', '不会编译', 'ImageMagick（外置）', '`imagemagick`', 'cli-imagemagick', 'imagemagick -version', 'Ghostscript', 'C#（外置）', '`dotnet`', 'cli-dotnet', 'dotnet --version', '.NET 10', '只有微软', 'NuGet', 'NUGET_PACKAGES', 'NUGET_HTTP_CACHE_PATH', 'nuget', 'SQLLine（外置）', '`sqlline`', 'cli-sqlline', 'JDBC', 'SQLite', 'sqlite-jdbc 3.55.0.0', '19 MB', '20 MB', '12 GB', '256 MB', '1 GB', '可选子项', '借了运行时的工具', 'SSH（外置）', '`ssh`', 'cli-ssh', 'OpenSSH 10.0p2', 'passwd', '5 MB', '15 MB', '只能密钥认证', '只能连 IPv4', 'PP-OCRv6 small', '不联网', 'ocr-site', 'LaTeX', 'XeLaTeX', 'TeX Live 2020', 'latex-texmf', '项目管理', '没有专属依赖子目录', 'cc ocr', 'cc latex', 'cmake', 'ctest', 'ninja', '不是新增的 `builtin`', 'cmake/fetchcontent', 'cmake/cpm', '17 个外置工具', 'Pandoc（外置）', 'cli-pandoc', 'pandoc --version', 'Debian 13 官方包', 'FandolSong-Regular.otf', '--template=zcode', 'docx_lint', 'read_document', 'latex build', '<App>/files/bin:/system/bin:/system/xbin', '`files/bin` 里有 `git` / `node` / `protoc` 等', 'PATH 可见不等于跨 bionic/glibc 或权限都能直接调', '`builtin` **不是自动拦截器**', '15 个处理工具', 'media_status', 'media_cancel', '17 个 MCP 工具', '受控调试不是外置 CLI', 'zcode_pdb', 'zcode_jdb', 'cli-pdb', 'cli-jdb', '不自动回退']) {
      assert.ok(cli.includes(needed), `cli 技能里缺少「${needed}」`)
    }
    // 1.7.6：cmake / ctest / ninja 是内置 shell 函数、不是新增 builtin；外置需要时走模型转递，项目依赖按项目管理。
    const shellOnlyLine = cli.split('\n').find(line => line.startsWith('- **只有 shell 函数的**')) ?? ''
    for (const needed of ['`cmake`', '`ctest`', '`ninja`']) {
      assert.ok(shellOnlyLine.includes(needed), `cli 的只有 shell 函数名单缺少 ${needed}`)
    }
    const builtinLine = cli.split('\n').find(line => line.includes('只放行**第一批 10 个**')) ?? ''
    assert.ok(builtinLine.length > 0, 'cli 里找不到 builtin 第一批十个的说明')
    assert.ok(!/(?:`cmake`|`ctest`|`ninja`)/.test(builtinLine), 'cli 的 builtin 白名单还是第一批十个，不能把 cmake / ctest / ninja 写进去')
    // 写死「七个 / 八个 / 九个 / 十个」的地方要跟着改成十三个。
    assert.ok(!/(?<!十)(七个|八个|九个|十个|十一个|十二个|十三个|十四个)/.test(cli), 'cli 技能里还写着「七个 / 八个 / 九个 / 十个 / 十一个 / 十二个 / 十三个 / 十四个」工具')
    // 模型不再有 cli_install；libtv 专属内容已迁到随行技能 cli-libtv。
    for (const stale of ['cli_install', '清单里现在只有', 'libtv login', 'libtv download', '.libtv/project.json', '--watermark', 'libtv-login.log', '没有项目依赖目录', '装不了新的 CRAN 包', 'Dart 的 pub 缓存在它自己的家里', 'R 的 `R_LIBS_USER` 在它家里', '`go-run`、`go-test`）。', 'PATH 只有系统目录', 'PATH 里没有 `git`', '已由第一批 `builtin` 覆盖', '15 个媒体工具', '它不改工具进程的 PATH']) {
      assert.ok(!cli.includes(stale), `cli 技能里不该再出现：「${stale}」`)
    }
    // 随行技能在 engine/cli/skills/，不该混进内置 12 份名单。
    for (const companion of ['cli-libtv', 'cli-python', 'cli-ffmpeg', 'cli-curl', 'cli-rust', 'cli-jdk', 'cli-dart', 'cli-r', 'cli-octave', 'cli-php', 'cli-imagemagick', 'cli-dotnet', 'cli-sqlline', 'cli-ssh', 'cli-ocr', 'cli-latex']) {
      assert.ok(!skills.some(skill => skill.name === companion), `随行技能 ${companion} 不该出现在 builtinSkills() 里`)
    }
  })

  test('media：做不到的部分加上外置 ffmpeg 和 ImageMagick 补位指路（不主动劝装）；PHP 的 gd 不改变媒体的能力边界，不该提 PHP', () => {
    const media = byName['media'].content
    for (const needed of ['cli-ffmpeg', 'ffmpeg（外置）', 'ImageMagick（外置）', 'cli-imagemagick', '设置 → CLI', '不要主动劝装']) {
      assert.ok(media.includes(needed), `media 技能里缺少「${needed}」`)
    }
    assert.ok(!/PHP|cli-php|\.php/.test(media), 'media 技能里不该出现 PHP 指路（PHP 的 gd 不是媒体工具）')
  })

  test('c-go-projects：C 和 Go 的能力都是这一版的（1.5.9）；builtin make 注入同源 ZCODE_GCC_FLAGS、PATH 有 files/bin，但仍整机护栏 / bionic / 不放行 gcc 全家；C# 工程指到外置 C#', () => {
    const cgo = byName['c-go-projects'].content
    for (const needed of ['cc', 'tcc', 'Makefile', 'CMake', 'ctest', 'ninja', 'cmake/fetchcontent', 'cmake/cpm', 'go build', 'gofmt', 'go vet', 'go-run', 'go-test', 'wasm', 'cgo', '项目管理', 'C#', '`.csproj`', 'cli-dotnet', 'guard-rules 会把同一套 `ZCODE_GCC_FLAGS` 注入它的固定规则环境', '`PATH` 有 `files/bin`', '整机护栏', 'bionic 安卓产物', '外置 glibc 库仍走 `zc-tool cc`', '永久不放行', '引擎启动时把与函数同源的 `ZCODE_GCC_FLAGS` 放进进程环境', '`~/.zcode/gcc-tools.sh` 也同源导出', '普通外置工具进程的环境过白名单', '-mandroid-version-min=29', 'zcode_enable_sanitizer', 'undefined-trap', 'zcode_add_trap_test', '-fsanitize-trap=undefined', 'SIGTRAP', 'WILL_FAIL', 'FAILED_TO_RUN', 'vptr', 'T3']) {
      assert.ok(cgo.includes(needed), `c-go-projects 里缺少「${needed}」`)
    }
    // 编出来的原生程序不能运行，这条必须如实写。
    assert.ok(/不能运行|Permission denied/.test(cgo), 'c-go-projects 没写「编出来的原生程序不能运行」')
    // 过时的说法不许写回来：Go 不是只能借 NAS，手机上能编 Go；手机上也已经有 CMake / Ninja / CTest；builtin make 不是被剥掉 GCC 参数；sanitizer 不是一刀切全没有也不是全开放。
    for (const stale of ['Go 只能借 NAS', '手机上不能编 Go', '没有 numpy', '没有 CMake', '不支持 CMake', '而且 **`ZCODE_GCC_FLAGS` 在工具进程里会被剥掉**', '不要指望 `make` / `builtin`', '不要塞进 `zc-tool builtin make`', '函数文件里已经导出', '没有 LTO、OpenMP、sanitizer']) {
      assert.ok(!cgo.includes(stale), `c-go-projects 里出现了过时的说法：「${stale}」`)
    }
    // 1.7.5：受控 GDB 并进这一份，16 个工具和真实限制要写全。
    for (const needed of ['gdb_start', 'gdb_stop', 'gdb_restart', 'gdb_break', 'gdb_breakpoint_list', 'gdb_breakpoint_delete', 'gdb_continue', 'gdb_step', 'gdb_next', 'gdb_finish', 'gdb_backtrace', 'gdb_locals', 'gdb_print', 'gdb_memory', 'gdb_source', 'gdb_state', '-g -O0', '不要 strip', '内置 bionic', 'attach', '任意 GDB', 'Python', 'Guile', '外置 glibc 工具', '每次调用', 'zcode_pdb', 'zcode_jdb', '16 个 `pdb_*` 工具', '16 个 `jdb_*` 工具']) {
      assert.ok(cgo.includes(needed), `c-go-projects 的 GDB 说明缺少「${needed}」`)
    }
  })

  test('documents：写文档走随 App 带的 CommonJS 库（1.5.9）', () => {
    const docs = byName['documents'].content
    for (const needed of ['require("docx")', 'require("pptxgenjs")', 'NODE_PATH', '.cjs', 'docx_lint', 'xlsx_lint', 'pptx_lint', 'document_screenshot']) {
      assert.ok(docs.includes(needed), `documents 里缺少「${needed}」`)
    }
    // 读的那一节要原样保留。
    for (const needed of ['read_document', 'GB18030', 'mode="outline"']) {
      assert.ok(docs.includes(needed), `documents 的读文档部分缺少「${needed}」`)
    }
    // 1.6.8：公式用内置的 xlsx_calc 核对；「不会有人重算」这类旧说法不许再有。
    for (const needed of ['xlsx_calc', 'xlsx_calc_write', '主目录、不是工作区', '不画图表', '不要主动劝装', 'PHP（外置）', 'cli-php', 'ImageMagick（外置）', 'cli-imagemagick', 'OCR（外置）', 'cli-ocr', 'LaTeX（外置）', 'cli-latex']) {
      assert.ok(docs.includes(needed), `documents 里缺少「${needed}」`)
    }
    // read_document / lint / calc 按继承 file-guard 与秘密/受保护规则判路径、无固定四根；固定四根只属于 document_screenshot / document_pdf。
    for (const needed of ['file-guard', '秘密/受保护目录规则', '没有固定四根限制', '固定四个可读根', '只属于 `document_screenshot` / `document_pdf`']) {
      assert.ok(docs.includes(needed), `documents 的路径范围说明缺少「${needed}」`)
    }
    for (const needed of ['present_file', 'mcp__zcode_documents__present_file', 'paths', '最多 6 个', '只认当前工作区', '不写文件', '用户主动要文件卡片']) {
      assert.ok(docs.includes(needed), `documents 的主动交付说明缺少「${needed}」`)
    }
    for (const [name, needed] of [
      ['media', 'result.out'],
      ['python-run', 'present_file'],
      ['zcode-browser', 'truncated: true'],
      ['cli', '白名单外'],
      ['涂鸦zcode使用引导', '只有「存到下载文件夹」'],
    ]) {
      assert.ok(byName[name].content.includes('present_file') && byName[name].content.includes(needed), `${name} 的最终成品交付说明不完整`)
    }
    assert.ok(!docs.includes('必须先落工作区 / `Download`，再 `read_document`'), 'documents 不能把 read_document 写成只收工作区 / Download 产物')
    for (const line of docs.split('\n')) {
      if (line.includes('read_document') || line.includes('_lint')) {
        assert.ok(!line.includes('不认 `$TMPDIR`') && !line.includes('不认 $TMPDIR'), `不能把 read_document/lint 写成不认 $TMPDIR：${line}`)
      }
    }
    const engineSkillsKt = fs.readFileSync(path.join(engineDir, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'ui', 'composer', 'EngineBuiltinSkills.kt'), 'utf8')
    const docsIntroMatch = engineSkillsKt.match(/"documents" to "([^"]*)"/)
    assert.ok(docsIntroMatch, 'EngineBuiltinSkills.kt 找不到 documents 英文介绍')
    for (const needle of ['no fixed four-root allowlist', 'file-guard', 'secret and protected directory rules', 'belong only to document_screenshot / document_pdf', 'present_file', 'never writes files']) {
      assert.ok(docsIntroMatch[1].includes(needle), `documents 英文介绍缺少「${needle}」`)
    }
    assert.ok(!docsIntroMatch[1].includes('must land in the workspace or Download first (not'), 'documents 英文介绍仍有把 read_document 排除 $TMPDIR 的旧句')
    assert.ok(
      fs.readFileSync(path.join(skillsRoot, 'documents', 'references', 'common-rules.md'), 'utf8').includes('cli-php'),
      'documents/references/common-rules.md 要补上外置 PHP 的指路',
    )
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      for (const stale of ['不会有人重算', '没有人会重算公式', '这里不做重算', '这台手机不重算', '图是空的', '不一定能看到图', '不保证图落在可见范围里']) {
        assert.ok(!text.includes(stale), `${name} 里出现了过时的说法：「${stale}」`)
      }
    }
    // 旧的 ESM 引用写法一条都不许留（references / scenes 一起查）。
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      for (const stale of ['office/docx.mjs', 'office/pptxgenjs.mjs', 'process.env.ZCODE_ENGINE_DIR}/office']) {
        assert.ok(!text.includes(stale), `${name} 里还有旧的 ESM 写法：「${stale}」`)
      }
      assert.ok(!/await import\(/.test(text), `${name} 里还有 await import(`)
    }
    // 1.6.2 起能转 PDF、能看任意一页、能用 matplotlib 画图：这些旧话在 references / scenes 里也不许再出现。
    const documentsFiles = markdownFiles.filter(file => path.relative(skillsRoot, file).split(path.sep)[0] === 'documents')
    for (const file of documentsFiles) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      for (const stale of ['不能把文档转成 PDF', '不能把文档转成图片', '不能把 Excel 转 PDF', '没有绘图库', '没装绘图库', '这台手机不能画图', '只给第一页', '看不到第二页以后', '只能看第一张表', '只能看第一页', '只能 document_screenshot 看第一', '只能 `document_screenshot` 看第一', '只看第一页']) {
        assert.ok(!text.includes(stale), `${name} 里出现了过时的说法：「${stale}」`)
      }
    }
  })

  test('npm-packages：写文档的两个库不用装（1.5.9）；脚本里外置工具 PATH 写实际值、不写没有 files/bin', () => {
    const npm = byName['npm-packages'].content
    for (const needed of ['vite@7', 'vitest@3', 'pnpm add -D typescript', 'wasm', 'lightningcss', '6.x', 'http://127.0.0.1', 'pnpm dlx', 'pnpm exec', 'require("docx")', 'require("pptxgenjs")', '不要 `pnpm add`', '<App>/files/bin:/system/bin:/system/xbin', 'PATH 可见不等于跨 bionic/glibc 或权限都能直接调']) {
      assert.ok(npm.includes(needed), `npm-packages 里缺少「${needed}」`)
    }
    // esbuild 已经由 App 自带，不许再把它列进「装不了」的那一串里。
    assert.ok(!/常见的：[^。]*\besbuild\b/.test(npm), 'npm-packages 里还把 esbuild 列成装不了的包')
    for (const stale of ['`cli_run` 那条路的 PATH 里没有 `files/bin`', 'PATH 里没有', 'PATH 没有 `files/bin`']) {
      assert.ok(!npm.includes(stale), `npm-packages 里还有错误 PATH 说法：「${stale}」`)
    }
  })

  test('git：工具进程 PATH 里有 files/bin/git；builtin git 只否认继承用户凭据 / ~/.gitconfig，不否认 PATH', () => {
    const git = byName['git'].content
    for (const needed of ['<App>/files/bin:/system/bin:/system/xbin', '`files/bin` 里有 `git`', 'PATH 可见不等于跨 bionic/glibc 或权限都能直接调', '`builtin` **不是自动拦截器**', '`builtin git`', '隔离空家', '`~/.gitconfig` / `~/.git-credentials`']) {
      assert.ok(git.includes(needed), `git 技能里缺少「${needed}」`)
    }
    for (const stale of ['不会自动继承你的 PATH', '不改工具进程的 PATH', 'PATH 里没有 `git`', 'PATH 没有 `files/bin`']) {
      assert.ok(!git.includes(stale), `git 技能里还有错误 PATH 说法：「${stale}」`)
    }
  })

  test('python-run：numpy / pandas / matplotlib 的说法是对的（1.6.1）', () => {
    const py = byName['python-run'].content
    for (const needed of ['Pillow', 'WebP', 'chaquopy-ext', 'numpy 1.26.2', 'pandas 2.1.3', 'zc_dep_ensure py-data', 'Agg', 'fontManager.addfont', 'files/cmake', 'files/share']) {
      assert.ok(py.includes(needed), `python-run 里缺少「${needed}」`)
    }
    // 这版唯一的硬冲突：以前写着「没有 numpy / pandas / matplotlib」，现在必须没有这句话。
    assert.ok(!/没有 numpy/.test(py), 'python-run 里还在说没有 numpy')
    assert.ok(!/matplotlib[^。\n]{0,20}也没有|没有[^。\n]{0,10}matplotlib/.test(py), 'python-run 里还在说没有 matplotlib')
    // lxml 和 python-docx 确实没有，这条要继续留着。
    // 1.6.4 起 lxml / python-docx 可以通过 py-office 装（护栏开着时可用），技能里要讲清新的前提。
    assert.ok(py.includes('py-office') && py.includes('python-docx'), 'python-run 里要写 py-office（lxml / python-docx / python-pptx）的用法和前提')
    // 1.6.7：内置没有 pip 处指路外置 Python 与 cli-python（不主动劝装）。
    // 1.7.x：同一段再补外置 PHP（.php / composer.json 项目走 cli-php）。
    for (const needed of ['cli-python', 'Python（外置）', '设置 → CLI', '不要主动劝装', 'cli-php', 'PHP（外置）', '`.php`', 'composer.json', 'ImageMagick（外置）', 'cli-imagemagick', 'C#（外置）', 'cli-dotnet', '`.csproj`', '`.sln`', 'SQLLine（外置）', 'cli-sqlline', '!tables', 'CSV 导入', 'R工程（外置）', '科学计算（外置）', 'OCR（外置）', 'cli-ocr', 'LaTeX（外置）', 'cli-latex', 'Python 卡片子项', 'zcode_pdb', 'pdb_start', 'pdb_break', 'pdb_continue', 'pdb_locals', 'pdb_print', 'runtime="builtin"', 'runtime="external"', '不自动切换', '默认需要审批', '始终允许']) {
      assert.ok(py.includes(needed), `python-run 里缺少外置工具指路「${needed}」`)
    }
    assert.ok(!py.includes('cli_install'), 'python-run 里不该提 cli_install')
    assert.ok(py.split('\n').length <= 350, `python-run 太长了（${py.split('\n').length} 行）`)
  })

  test('java-projects：受控 JDB 双 JDK、编译、主类、反向连接、预算与 broker 边界', () => {
    const java = byName['java-projects'].content
    for (const needed of ['zcode_jdb', 'jdb_start', 'jdb_stop', 'jdb_restart', 'jdb_break', 'jdb_continue', 'jdb_step', 'jdb_next', 'jdb_finish', 'jdb_backtrace', 'jdb_locals', 'jdb_print', 'jdb_threads', 'jdb_output', 'jdb_state', 'runtime="project"', 'runtime="external"', '-g', 'server=n', 'breakpointWarnings', 'breakpointReplayErrors', 'lib/libjdwp.so', '默认需要审批', '不自动回退', '不能调 APK']) {
      assert.ok(java.includes(needed), `java-projects 的 JDB 说明缺少「${needed}」`)
    }
  })

  test('vault：密码箱只有存 / 列 / 删、没有读密码的工具；每次弹窗输密码、不让复述或写进别处', () => {
    const vault = byName['vault'].content
    for (const needed of ['vault_save', 'vault_list', 'vault_delete', '没有读取密码值的工具', '弹窗里输入密码箱密码', '不要复述', '不要写进文件、记忆', '10 秒', '500 条', 'vault_use', '没有 `vault_use`']) {
      assert.ok(vault.includes(needed), `vault 技能里缺少「${needed}」`)
    }
    assert.ok(!vault.includes('vault_read') && !vault.includes('vault_get'), 'vault 技能里不能出现读密码的工具名')
  })

  test('zcode-browser：十七个工具，含调试三件套 / browser_eval（1.7.4）和 document_screenshot（1.5.9）；本地服务走 cli_serve（php / python，绑 127.0.0.1），PHP / ASP.NET Core 页面按各自随行技能起服务', () => {
    const browser = byName['zcode-browser'].content
    for (const needed of ['document_screenshot', '十七个', 'browser_open', 'browser_read', 'browser_pdf', 'browser_screenshot', 'browser_tabs', 'browser_wait', 'browser_console', 'browser_network', 'browser_dom', 'browser_eval', '第一页', 'captureMethod', '面板显示着的时候截', 'cli_serve', '127.0.0.1', 'cli-php', 'ASP.NET Core', 'C#（外置）', 'cli-dotnet', 'OCR（外置）', 'cli-ocr']) {
      assert.ok(browser.includes(needed), `zcode-browser 里缺少「${needed}」`)
    }
    assert.ok(!browser.includes('十三个'), 'zcode-browser 里还写着「十三个」工具')
    assert.ok(!browser.includes('十一个'), 'zcode-browser 里还写着「十一个」工具')
    // 调试工具的两条硬限制和 eval 的审批警告要写清楚。
    for (const needed of ['拿不到请求体', '不要为了拿响应体去重发请求', '每次调用 ZCode 都会弹确认', '能读到 `document.cookie`', '不可信数据']) {
      assert.ok(browser.includes(needed), `zcode-browser 里缺少「${needed}」`)
    }
    // 标签页的归属规则（只能动自己开的）要保留。
    assert.ok(browser.includes('你只能动自己开的标签'), 'zcode-browser 要把「只能动自己的标签」说清楚')
    // 中间产物在会话自己的工作区里（2026-12-10）：写进公共下载文件夹会被相册收进去。
    assert.ok(browser.includes('.zcode/artifacts/'), 'zcode-browser 要把产物的位置写成工作区的 .zcode/artifacts/<会话ID>/')
    assert.ok(!browser.includes('/storage/emulated/0/Download/涂鸦zcode浏览器'), 'zcode-browser 里还写着旧位置 /storage/emulated/0/Download/涂鸦zcode浏览器')
  })

  test('nas：什么时候该上 NAS 是按这一版的能力分的；手机上的 PHP / ImageMagick / C# 也属于不要推给 NAS 的那一类', () => {
    const nas = byName['nas'].content
    for (const needed of ['apt-get', 'cgo', 'ffmpeg', 'Playwright', 'pandas', 'go build', 'CMake', 'Ninja', 'CTest', 'Ninja 生成器', 'bionic', 'PHP（外置）', 'cli-php', 'composer.json', 'ImageMagick（外置）', 'cli-imagemagick', 'C#（外置）', 'cli-dotnet', 'SQLLine（外置）', 'cli-sqlline', 'SQLite', 'OCR（外置）', 'cli-ocr', 'LaTeX（外置）', 'cli-latex', '不联网', 'composer-cache', '项目依赖', 'zcode_pdb', 'zcode_jdb', 'GDB', '不随「必要配合 / 强配合」档改变', '交互式下断点、单步、看变量仍在手机本地 MCP 做']) {
      assert.ok(nas.includes(needed), `nas 里缺少「${needed}」`)
    }
    // NAS 两份服务端说明书与按模板生成的 generated-guide 都要带手机本地 PDB/JDB/GDB 规则，且 generated-guide 不手改漂移。
    const repoRoot = path.join(engineDir, '..')
    const nasDir = path.join(repoRoot, 'nas')
    const templateGuide = (fileName) => fs.readFileSync(path.join(nasDir, 'skill', fileName), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim()
    const necessaryMd = fs.readFileSync(path.join(nasDir, 'skill', 'SKILL-必要配合.md'), 'utf8')
    const strongMd = fs.readFileSync(path.join(nasDir, 'skill', 'SKILL-强配合.md'), 'utf8')
    for (const [label, text] of [['必要配合', necessaryMd], ['强配合', strongMd]]) {
      for (const needle of ['zcode_pdb', 'zcode_jdb', 'GDB', '手机本地 MCP', 'nas_run']) {
        assert.ok(text.includes(needle), `NAS ${label}说明书缺少本地调试规则「${needle}」`)
      }
    }
    const expectedGenerated = [
      '// 由 build.mjs 从 skill/SKILL-必要配合.md、skill/SKILL-强配合.md 生成；不要手改这个文件。',
      `export const GUIDE_NECESSARY = ${JSON.stringify(templateGuide('SKILL-必要配合.md'))};`,
      `export const GUIDE_STRONG = ${JSON.stringify(templateGuide('SKILL-强配合.md'))};`,
      '',
    ].join('\n')
    assert.equal(fs.readFileSync(path.join(nasDir, 'src', 'generated-guide.mjs'), 'utf8'), expectedGenerated, 'generated-guide.mjs 没有按两份模板生成或内容漂移')
    // 手机能做的事不许再推给 NAS；CMake / Ninja / CTest 已经是手机内置能力（只支持 bionic / Ninja 工程）。
    for (const stale of ['Go 只能借 NAS', 'pandas 只能', '手机上做不了 pandas', '没有 CMake', '手机上装不了 CMake', 'CMake 只能借 NAS']) {
      assert.ok(!nas.includes(stale), `nas 里出现了过时的说法：「${stale}」`)
    }
    // 手机上现在有 TinyCC 和 GCC 16.2；文档截图也能用 page 看任意一页。
    const nasFiles = markdownFiles.filter(file => path.relative(skillsRoot, file).split(path.sep)[0] === 'nas')
    for (const file of nasFiles) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      for (const stale of ['看第一页', '手机上装不了编译工具链']) {
        assert.ok(!text.includes(stale), `${name} 里出现了过时的说法：「${stale}」`)
      }
    }
  })

  test('没有把过时的说法当成规矩', () => {
    const stale = ['必须写绝对路径', 'type -a 不能用', '不要用裸名 `bash`', '不要用 `type -a`', '退出码 159']
    // 除使用引导的 SKILL.md 外，技能目录下所有 .md（含 references / scenes / NOTICE）都不许出现（上游那份不查）。
    const guideSkill = path.join(skillsRoot, '涂鸦zcode使用引导', 'SKILL.md')
    for (const file of markdownFiles.filter(file => !isVendored(file) && file !== guideSkill)) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      for (const item of stale) assert.ok(!text.includes(item), `${name} 里出现了过时的说法：「${item}」`)
    }
    // 使用引导里有一张「以前的说法 → 现在」的对照表：旧说法只能出现在那一张表里，不能当成规矩写在别处。
    const guide = byName['涂鸦zcode使用引导'].content
    const start = guide.indexOf('## 这些「老毛病」已经修好了')
    const end = guide.indexOf('## 专门的技能')
    assert.ok(start !== -1 && end > start, '使用引导里要有那张对照表')
    const elsewhere = guide.slice(0, start) + guide.slice(end)
    for (const text of stale) assert.ok(!elsewhere.includes(text), `使用引导把「${text}」写成了规矩`)
  })

  test('外置 PHP 的指路只出现在该出现的几份技能里（cli / 使用引导 / python-run / nas / documents / zcode-browser / protobuf）', () => {
    const allowed = new Set(['cli', '涂鸦zcode使用引导', 'python-run', 'nas', 'documents', 'zcode-browser', 'protobuf'])
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const rel = path.relative(skillsRoot, file)
      const top = rel.split(path.sep)[0]
      if (allowed.has(top)) continue
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!/PHP|cli-php|\.php/.test(text), `${rel} 里出现了不该有的 PHP 指路`)
    }
  })

  test('外置 ImageMagick 的指路只出现在该出现的几份技能里（cli / 使用引导 / media / python-run / nas / documents / protobuf）', () => {
    const allowed = new Set(['cli', '涂鸦zcode使用引导', 'media', 'python-run', 'nas', 'documents', 'protobuf'])
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const rel = path.relative(skillsRoot, file)
      const top = rel.split(path.sep)[0]
      if (allowed.has(top)) continue
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!/ImageMagick|imagemagick|cli-imagemagick|Ghostscript/.test(text), `${rel} 里出现了不该有的 ImageMagick 指路`)
    }
  })

  test('外置 C# 的指路只出现在该出现的几份技能里（cli / 使用引导 / python-run / c-go-projects / nas / zcode-browser / protobuf）', () => {
    const allowed = new Set(['cli', '涂鸦zcode使用引导', 'python-run', 'c-go-projects', 'nas', 'zcode-browser', 'protobuf'])
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const rel = path.relative(skillsRoot, file)
      const top = rel.split(path.sep)[0]
      if (allowed.has(top)) continue
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!/C#|cli-dotnet|dotnet|ASP\.NET/.test(text), `${rel} 里出现了不该有的 C# 指路`)
    }
  })

  test('外置 SQLLine 的指路只出现在该出现的几份技能里（cli / 使用引导 / python-run / nas）', () => {
    const allowed = new Set(['cli', '涂鸦zcode使用引导', 'python-run', 'nas'])
    for (const file of markdownFiles.filter(file => !isVendored(file))) {
      const rel = path.relative(skillsRoot, file)
      const top = rel.split(path.sep)[0]
      if (allowed.has(top)) continue
      const text = fs.readFileSync(file, 'utf8')
      assert.ok(!/SQLLine|sqlline|cli-sqlline|sqlite-jdbc/.test(text), `${rel} 里出现了不该有的 SQLLine 指路`)
    }
  })

  test('技能里没有本机路径、设备型号，也不提还没定的东西', () => {
    for (const file of markdownFiles) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.relative(skillsRoot, file)
      assert.ok(!text.includes('/Users/'), `${name} 里有本机路径`)
      assert.ok(!/P26|Redmi|HyperOS/.test(text), `${name} 里有设备型号`)
      // 「还没定的东西」只查我们自己写的：上游那份说明提不提什么是上游的事。
      // 1.6.8 起外置 Rust 已经落地（docs/01 的 A123）：会指路到外置 Rust 的那几份技能允许提；
      // 其余技能里出现 Rust / cargo 仍然是不该有的承诺。
      const rustOk = /^(c-go-projects|java-projects|nas|cli|protobuf|涂鸦zcode使用引导)\//.test(name)
      if (!isVendored(file) && !rustOk) assert.ok(!/Rust|\bcargo\b|build\.rs/.test(text), `${name} 里提了还没定的事`)
    }
  })

  /**
   * 技能目录里的每一个文件（SKILL.md 和 references/、scenes/ 这些子目录）都要装进用户目录。
   * 1.5.9 之前安装器只写 SKILL.md，documents 的 23 个参考和场景文件从来没装进去过（真机上发现的）。
   */
  test('技能里的子目录也一起装（references / scenes 不能丢）', () => {
    // 用自己的 home，免得影响下面那条「第一次应当每一份都是新装的」。
    const home = path.join(root, 'home-children')
    installBuiltinSkills({ home, engineDir, log: () => {} })
    const dirs = fs.readdirSync(path.join(engineDir, 'skills'), { withFileTypes: true }).filter(entry => entry.isDirectory())
    let withChildren = 0
    for (const dir of dirs) {
      const source = path.join(engineDir, 'skills', dir.name)
      const files = []
      const walk = (folder, relative) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          const here = path.join(folder, entry.name)
          const rel = relative === '' ? entry.name : `${relative}/${entry.name}`
          if (entry.isDirectory()) walk(here, rel)
          else files.push(rel)
        }
      }
      walk(source, '')
      if (files.length > 1) withChildren++
      for (const rel of files) {
        const installed = path.join(home, '.zcode', 'skills', dir.name, rel)
        assert.ok(fs.existsSync(installed), `${dir.name}/${rel} 没被装进用户的技能目录`)
        assert.equal(fs.readFileSync(installed, 'utf8'), fs.readFileSync(path.join(source, rel), 'utf8'), `${dir.name}/${rel} 装出来的内容不一致`)
      }
    }
    assert.ok(withChildren >= 1, '至少应该有一份技能带子目录（documents 的 references / scenes），否则这条测试等于没测')
    // documents 这一份具体点名：它有 references 和 scenes 两个子目录，装进去的数量要和源里一致。
    const documents = path.join(home, '.zcode', 'skills', 'documents')
    const sourceDocuments = path.join(engineDir, 'skills', 'documents')
    for (const folder of ['references', 'scenes']) {
      const want = fs.readdirSync(path.join(sourceDocuments, folder)).length
      const got = fs.readdirSync(path.join(documents, folder)).length
      assert.ok(want > 0, `documents/${folder} 在源里就是空的，这条测试没有意义`)
      assert.equal(got, want, `documents 的 ${folder} 没装全（源里 ${want} 个，装进去 ${got} 个）`)
    }
    // 用户删掉一份参考文件：下次启动还原；源里删掉的文件，用户那边也跟着消失。
    const reference = fs.readdirSync(path.join(documents, 'references'))[0]
    fs.rmSync(path.join(documents, 'references', reference))
    const restored = installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.ok(restored.some(skill => skill.name === 'documents' && skill.changed), '删掉的参考文件应当被还原')
    assert.ok(fs.existsSync(path.join(documents, 'references', reference)), '参考文件没还原')
  })

  test('退役的内置技能：启动时从用户的技能目录里清掉（升级之后不该再留着旧拷贝）', () => {
    const home = path.join(root, 'home-retired')
    const stale = path.join(home, '.zcode', 'skills', 'android-cli')
    fs.mkdirSync(path.join(stale, 'references'), { recursive: true })
    fs.writeFileSync(path.join(stale, 'SKILL.md'), '---\nname: android-cli\ndescription: 旧的内置技能\n')
    fs.writeFileSync(path.join(stale, 'references', 'old.md'), '旧资料')
    // 「无线调试」那份在 1.6.5 的测试包里装到过设备上：升级之后也要清掉。
    const staleAdbw = path.join(home, '.zcode', 'skills', '无线调试')
    fs.mkdirSync(staleAdbw, { recursive: true })
    fs.writeFileSync(path.join(staleAdbw, 'SKILL.md'), '---\nname: 无线调试\ndescription: 旧的一份\n')
    const mine = path.join(home, '.zcode', 'skills', 'my-own')
    fs.mkdirSync(mine, { recursive: true })
    fs.writeFileSync(path.join(mine, 'SKILL.md'), 'mine')
    // 只补装某一份的时候不碰别的目录（浏览器桥、Python 桥就是这么调的）。
    installBuiltinSkills({ home, engineDir, names: ['git'] })
    assert.ok(fs.existsSync(stale), '只装指定的技能时不该顺手删东西')
    assert.ok(fs.existsSync(staleAdbw), '只装指定的技能时不该顺手删东西')
    installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.ok(!fs.existsSync(stale), '退役的 android-cli 还留在用户的技能目录里')
    assert.ok(!fs.existsSync(staleAdbw), '退役的「无线调试」还留在用户的技能目录里')
    assert.ok(fs.existsSync(path.join(mine, 'SKILL.md')), '用户自己的技能不该被动')
    for (const name of ['android-cli', 'c-projects', '无线调试']) {
      assert.ok(!builtinSkills(engineDir).some(skill => skill.name === name), `${name} 还在内置技能里，不该列在退役名单里`)
    }
  })

  test('新增 yq 技能第一次接管名字：旧版用户的同名目录原样保留到扫描根外，之后正常更新内置版本', () => {
    const home = path.join(root, 'home-yq-existing-user')
    const skills = path.join(home, '.zcode', 'skills')
    const backupRoot = path.join(home, '.zcode', 'skill-backups')
    const custom = path.join(skills, 'yq')
    fs.mkdirSync(path.join(custom, 'references'), { recursive: true })
    fs.writeFileSync(path.join(custom, 'SKILL.md'), '用户自己的 yq 技能')
    fs.writeFileSync(path.join(custom, 'references', 'mine.md'), '不能丢的用户内容')
    // 备份根里已经有一个备份名时也必须避让，不能覆盖上一次保留的内容。
    const existingBackup = path.join(backupRoot, 'yq-user')
    fs.mkdirSync(existingBackup, { recursive: true })
    fs.writeFileSync(path.join(existingBackup, 'SKILL.md'), '上一次保留的内容')
    // 旧版遗留在扫描根里的 yq-user 不自动删、不覆盖；新备份也不放进扫描根。
    const legacyBackup = path.join(skills, 'yq-user')
    fs.mkdirSync(legacyBackup)
    fs.writeFileSync(path.join(legacyBackup, 'SKILL.md'), '旧版扫描根遗留备份')

    const first = installBuiltinSkills({ home, engineDir, names: ['yq'], log: () => {} })
    assert.equal(first.length, 1)
    assert.ok(first[0].changed)
    const preserved = path.join(backupRoot, 'yq-user-2')
    assert.equal(fs.readFileSync(path.join(preserved, 'SKILL.md'), 'utf8'), '用户自己的 yq 技能')
    assert.equal(fs.readFileSync(path.join(preserved, 'references', 'mine.md'), 'utf8'), '不能丢的用户内容')
    assert.equal(fs.readFileSync(path.join(existingBackup, 'SKILL.md'), 'utf8'), '上一次保留的内容')
    assert.equal(fs.readFileSync(path.join(legacyBackup, 'SKILL.md'), 'utf8'), '旧版扫描根遗留备份')
    assert.ok(!preserved.startsWith(skills + path.sep), '新备份必须在技能扫描根之外')
    assert.deepEqual(fs.readdirSync(skills).sort(), ['yq', 'yq-user'], '扫描根里不能新增备份目录，旧遗留备份原样保留')
    assert.equal(fs.readFileSync(path.join(custom, 'SKILL.md'), 'utf8'), byName.yq.content)
    assert.ok(fs.existsSync(path.join(custom, '.zcode-builtin-owner')), '内置 yq 要带来源标记，下次才能和旧版用户内容区分')

    const before = fs.readdirSync(skills).sort()
    const backupsBefore = fs.readdirSync(backupRoot).sort()
    const second = installBuiltinSkills({ home, engineDir, names: ['yq'], log: () => {} })
    assert.ok(!second[0].changed, '内置版本已经装过后，第二次启动不该再备份或重写')
    assert.deepEqual(fs.readdirSync(skills).sort(), before, '第二次启动不能新增重复的用户备份')
    assert.deepEqual(fs.readdirSync(backupRoot).sort(), backupsBefore, '第二次启动不能在备份根新增重复备份')
  })

  test('yq 首次接管也保护普通文件、符号链接和内容不符的同名标记，备份都在扫描根外', () => {
    const install = home => installBuiltinSkills({ home, engineDir, names: ['yq'], log: () => {} })
    for (const kind of ['file', 'symlink', 'wrong-marker']) {
      const home = path.join(root, `home-yq-${kind}`)
      const skills = path.join(home, '.zcode', 'skills')
      const target = path.join(skills, 'yq')
      const external = path.join(home, 'external')
      fs.mkdirSync(skills, { recursive: true })
      fs.mkdirSync(external)
      fs.writeFileSync(path.join(external, 'SKILL.md'), `用户内容-${kind}`)
      if (kind === 'file') {
        fs.writeFileSync(target, '用户内容-file')
      } else if (kind === 'symlink') {
        fs.symlinkSync(external, target, 'dir')
      } else {
        fs.mkdirSync(target)
        fs.writeFileSync(path.join(target, 'SKILL.md'), '用户内容-wrong-marker')
        fs.writeFileSync(path.join(target, '.zcode-builtin-owner'), '这不是 App 的所有权标记')
      }

      install(home)
      const preserved = path.join(home, '.zcode', 'skill-backups', 'yq-user')
      if (kind === 'symlink') {
        assert.equal(fs.readlinkSync(preserved), external, '软链备份必须保留链接本身，不能跟随或改写目标')
      } else if (kind === 'file') {
        assert.equal(fs.readFileSync(preserved, 'utf8'), '用户内容-file')
      } else {
        assert.equal(fs.readFileSync(path.join(preserved, 'SKILL.md'), 'utf8'), '用户内容-wrong-marker')
        assert.equal(fs.readFileSync(path.join(preserved, '.zcode-builtin-owner'), 'utf8'), '这不是 App 的所有权标记')
      }
      assert.equal(fs.readFileSync(path.join(external, 'SKILL.md'), 'utf8'), `用户内容-${kind}`)
      assert.equal(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'), byName.yq.content)
      assert.deepEqual(fs.readdirSync(skills), ['yq'], '备份不能留在技能扫描根里')
    }
  })

  test('装进用户的技能目录：一字不差、再装不重写、改坏了会还原', () => {
    const home = path.join(root, 'home')
    const first = installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.equal(first.length, EXPECTED.length)
    assert.ok(first.every(skill => skill.changed), '第一次应当每一份都是新装的')
    for (const skill of skills) {
      const installed = path.join(home, '.zcode', 'skills', skill.name, 'SKILL.md')
      assert.equal(fs.readFileSync(installed, 'utf8'), skill.content, `${skill.name}：装出来的要和项目里的文件一字不差`)
    }
    const second = installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.ok(second.every(skill => !skill.changed), '第二次启动不该重写')
    // 用户改了其中一份、删了另一份：下次启动都还原。
    const cgo = path.join(home, '.zcode', 'skills', 'c-go-projects', 'SKILL.md')
    fs.writeFileSync(cgo, '# 我自己改的\n')
    fs.rmSync(path.join(home, '.zcode', 'skills', 'java-projects', 'SKILL.md'))
    const third = installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.deepEqual(third.filter(skill => skill.changed).map(skill => skill.name).sort(), ['c-go-projects', 'java-projects'])
    assert.equal(fs.readFileSync(cgo, 'utf8'), byName['c-go-projects'].content)
  })

  test('只装指定的那几份', () => {
    const home = path.join(root, 'home-partial')
    const result = installBuiltinSkills({ home, engineDir, names: ['zcode-browser'], log: () => {} })
    assert.deepEqual(result.map(skill => skill.name), ['zcode-browser'])
    assert.deepEqual(fs.readdirSync(path.join(home, '.zcode', 'skills')), ['zcode-browser'])
  })
  test('1.7.8 受控 JS 调试器：19 工具、审批、无端口与只读 AST 说明一致', () => {
    const npm = fs.readFileSync(path.join(engineDir, 'skills', 'npm-packages', 'SKILL.md'), 'utf8')
    for (const needle of ['zcode_js', 'packageScript', 'js_start', 'js_verify', 'Dumpable==0', 'connectToMainThread', 'libzcjshard.so', 'evaluate', 'Worker fd3', 'js_print']) {
      assert.ok(npm.includes(needle), `npm-packages 技能缺少 ${needle}`)
    }
    const cli = fs.readFileSync(path.join(engineDir, 'skills', 'cli', 'SKILL.md'), 'utf8')
    for (const needle of ['zcode_js', '19 个', '默认每次审批', 'zc-tool builtin', 'Dumpable==0', 'js_verify']) {
      assert.ok(cli.includes(needle), `cli 技能缺少 ${needle}`)
    }
    const intros = fs.readFileSync(path.join(engineDir, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'tangzhuo', 'zcode', 'ui', 'composer', 'EngineBuiltinSkills.kt'), 'utf8')
    for (const needle of ['zcode_js', '19 js_* tools', 'Worker fd3', 'no HTTP broker', 'TCP listener']) {
      assert.ok(intros.includes(needle), `内置技能英文介绍缺少 ${needle}`)
    }
  })
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

console.log(`ok：${passed} 组检查全部通过`)
