#!/usr/bin/env node
import assert from "node:assert/strict";
import { parseXmlSafe } from "../engine/documents/xml-safe.mjs";

for (const xml of [
  '<a x="1"y="2"/>',
  '<a x="1" y="2"z="3"/>',
  '<?xml version="1.0"encoding="UTF-8"?><a/>',
  '<?xml version="1.0" encoding="UTF-8"standalone="yes"?><a/>',
]) {
  assert.throws(() => parseXmlSafe(xml), /空白|space|XML|属性/, `缺少属性间空白必须拒绝：${xml}`);
}
for (const xml of [
  '<a x="1" y="2"/>',
  '<a x="1"\n y="2"\t z="3"/>',
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a/>',
  '<a x="1"/>',
]) {
  assert.doesNotThrow(() => parseXmlSafe(xml), `合法 XML 不能误伤：${xml}`);
}
console.log("ok：XML 属性间空白 6 组正反检查通过");
