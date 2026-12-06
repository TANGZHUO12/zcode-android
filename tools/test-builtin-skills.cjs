#!/usr/bin/env node
// 验证内置技能（engine/builtin-skills.mjs 和 engine/skills/ 下的每一份 SKILL.md，名单见下面的 EXPECTED）。
//
//   node tools/test-builtin-skills.cjs
//
// 守住这些事：
//   1. 每一份技能都在，文件头的 name 和目录名一致，description 不为空——ZCode 靠这两个字段把技能列给模型。
//   2. 装到用户的技能目录之后和项目里的文件一字不差；已经一样时不重写；被改过或删掉会在下次启动时还原。
//   3. names 参数只装指定的那几份（browser-bridge.mjs 和 build-tools.mjs 各自只管自己那一份）。
//   4. 技能正文里不许再出现已经过时的说法（这些是 1.3.6、1.3.7 修掉的毛病，写回去就是在教模型绕不存在的坑）。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const engineDir = path.resolve(__dirname, '..', 'engine')
const { builtinSkills, installBuiltinSkills } = require(path.join(engineDir, 'builtin-skills.mjs'))

const EXPECTED = ['android-build', 'android-cli', 'documents', 'git', 'npm-packages', 'python-run', 'zcode-browser', '涂鸦zcode使用引导']
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-p26-skills-')))
let passed = 0
const test = (name, body) => { body(); passed++ }

try {
  const skills = builtinSkills(engineDir)
  const byName = Object.fromEntries(skills.map(skill => [skill.name, skill]))

  test('每一份内置技能都在，文件头规范', () => {
    assert.deepEqual(skills.map(skill => skill.name).sort((a, b) => a.localeCompare(b, 'en')), [...EXPECTED].sort((a, b) => a.localeCompare(b, 'en')))
    for (const skill of skills) {
      assert.match(skill.content, new RegExp('^---\\nname: ' + escape(skill.name) + '\\ndescription: \\S'), `${skill.name}：文件头要有和目录名一致的 name，以及 description`)
    }
  })

  test('涂鸦zcode使用引导：该讲到的都要讲到', () => {
    const guide = byName['涂鸦zcode使用引导'].content
    for (const needed of ['$TMPDIR', 'Download', 'android-cli', 'android-build', 'zcode-browser', 'fetch', 'busybox', '文件访问范围']) {
      assert.ok(guide.includes(needed), `使用引导里缺少「${needed}」`)
    }
  })

  test('没有把过时的说法当成规矩', () => {
    const stale = ['必须写绝对路径', 'type -a 不能用', '不要用裸名 `bash`', '不要用 `type -a`', '退出码 159']
    // 三个专门技能里一律不许出现。
    for (const skill of skills.filter(item => item.name !== '涂鸦zcode使用引导')) {
      for (const text of stale) assert.ok(!skill.content.includes(text), `${skill.name} 里出现了过时的说法：「${text}」`)
    }
    // 使用引导里有一张「以前的说法 → 现在」的对照表：旧说法只能出现在那一张表里，不能当成规矩写在别处。
    const guide = byName['涂鸦zcode使用引导'].content
    const start = guide.indexOf('## 这些「老毛病」已经修好了')
    const end = guide.indexOf('## 专门的技能')
    assert.ok(start !== -1 && end > start, '使用引导里要有那张对照表')
    const elsewhere = guide.slice(0, start) + guide.slice(end)
    for (const text of stale) assert.ok(!elsewhere.includes(text), `使用引导把「${text}」写成了规矩`)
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
    const cli = path.join(home, '.zcode', 'skills', 'android-cli', 'SKILL.md')
    fs.writeFileSync(cli, '# 我自己改的\n')
    fs.rmSync(path.join(home, '.zcode', 'skills', 'android-build', 'SKILL.md'))
    const third = installBuiltinSkills({ home, engineDir, log: () => {} })
    assert.deepEqual(third.filter(skill => skill.changed).map(skill => skill.name).sort(), ['android-build', 'android-cli'])
    assert.equal(fs.readFileSync(cli, 'utf8'), byName['android-cli'].content)
  })

  test('只装指定的那几份', () => {
    const home = path.join(root, 'home-partial')
    const result = installBuiltinSkills({ home, engineDir, names: ['zcode-browser'], log: () => {} })
    assert.deepEqual(result.map(skill => skill.name), ['zcode-browser'])
    assert.deepEqual(fs.readdirSync(path.join(home, '.zcode', 'skills')), ['zcode-browser'])
  })
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

console.log(`ok：${passed} 组检查全部通过`)
