// 另存新文件的纯 Node 原子发布器：O_EXCL/O_NOFOLLOW 临时文件 → 写全 + fsync → 关闭后从临时文件回读校验 →
// 源 dev/ino/size/mtimeNs/SHA 复核 → 不覆盖发布（优先 link(2) 原子不占名；FUSE 禁硬链时用 O_EXCL 占位 + inode 核对 + 同目录 rename）→ 失败只清理自己 inode 的临时文件。

import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fsyncSync, linkSync, lstatSync, openSync, readSync, realpathSync,
  renameSync, unlinkSync, writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { O_NOFOLLOW_FLAG, bigintStat, sameFileIdentity, sha256Hex } from "./review-paths.mjs";

const fail = (message, code = "safe_write_error", extra = null) => {
  const error = new Error(message);
  error.code = code;
  if (extra && typeof extra === "object") Object.assign(error, extra);
  throw error;
};

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const n = writeSync(fd, buffer, offset, buffer.length - offset, offset);
    if (n <= 0) fail("写入临时文件时 write 返回 0，已中止");
    offset += n;
  }
}

function readFdFully(fd, expectedSize) {
  const out = Buffer.alloc(expectedSize);
  let offset = 0;
  while (offset < expectedSize) {
    const n = readSync(fd, out, offset, expectedSize - offset, offset);
    if (n <= 0) fail("回读临时文件时提前 EOF");
    offset += n;
  }
  const extra = Buffer.alloc(1);
  if (readSync(fd, extra, 0, 1, expectedSize) > 0) fail("回读临时文件时发现尾部多出字节");
  return out;
}

function unlinkIfOwnInode(path, identity) {
  if (!identity) return;
  try {
    const st = lstatSync(path, { bigint: true, throwIfNoEntry: true });
    if (st.dev === identity.dev && st.ino === identity.ino) unlinkSync(path);
  } catch {
    // 已不存在或被换成别的 inode：绝不删不属于我们的文件。
  }
}

function fsyncDirBestEffort(dir) {
  let dfd = null;
  try {
    dfd = openSync(dir, constants.O_RDONLY | O_NOFOLLOW_FLAG);
    fsyncSync(dfd);
  } catch {
    // 某些文件系统不允许 fsync 目录；文件自身已 fsync 且发布原子完成。
  } finally {
    if (dfd !== null) { try { closeSync(dfd); } catch {} }
  }
}

/**
 * options:
 *   sourcePath, sourceIdentity (bigintStat), sourceSha256, expectedSourceSha256,
 *   outputPath (已判路径，不存在), bytes (Buffer), maxBytes, mode (可选整数权限),
 *   validate (async (tempPath, readbackBytes) => void，抛错即整次失败清理),
 *   hooks (仅编程接口测试注入：afterWrite / afterValidate / beforePublish / beforeFallbackRename)
 */
export async function atomicWriteNewFile(options) {
  const {
    sourcePath, sourceIdentity, sourceSha256, expectedSourceSha256, outputPath, bytes,
    maxBytes = 128 * 1024 * 1024, mode = null, validate = null, hooks = {},
  } = options;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > maxBytes) fail("待发布字节为空或超过预算", "bad_output_size");
  if (!outputPath || typeof outputPath !== "string") fail("缺少已判定的 outputPath", "bad_output_path");

  const beforeExisting = lstatSync(outputPath, { throwIfNoEntry: false });
  if (beforeExisting) fail(`outputPath 已存在，拒绝覆盖：${outputPath}`, "EEXIST");

  const dir = dirname(outputPath);
  const tempPath = join(dir, `.${basename(outputPath)}.${process.pid}.${randomBytes(10).toString("hex")}.tmp`);
  let fd = null;
  let tempIdentity = null;
  let placeholderIdentity = null;
  let committed = false;
  const expectedOutSha = sha256Hex(bytes);

  try {
    // 1. O_EXCL + O_NOFOLLOW 创建临时文件，独占写、chmod、fsync。
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW_FLAG;
    fd = openSync(tempPath, flags, 0o600);
    const stTemp = bigintStat(fd, true);
    tempIdentity = { dev: stTemp.dev, ino: stTemp.ino };
    writeAll(fd, bytes);
    if (mode !== null && Number.isInteger(mode)) {
      try { fchmodSync(fd, mode & 0o666); } catch {}
    } else {
      try { fchmodSync(fd, 0o600); } catch {}
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;

    if (typeof hooks.afterWrite === "function") await hooks.afterWrite(tempPath);

    // 2. 关闭后从临时文件回读（O_NOFOLLOW + inode 核对），核对字节与 SHA，再跑完整结构/语义校验。
    let rfd = openSync(tempPath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
    let diskBytes;
    try {
      const stRead = bigintStat(rfd, true);
      if (!stRead.isFile || stRead.dev !== tempIdentity.dev || stRead.ino !== tempIdentity.ino || stRead.nlink !== 1n) {
        fail("临时文件在写后回读前被替换或硬链接数异常");
      }
      diskBytes = readFdFully(rfd, Number(stRead.size));
    } finally {
      closeSync(rfd);
      rfd = null;
    }
    if (sha256Hex(diskBytes) !== expectedOutSha || !diskBytes.equals(bytes)) {
      fail("临时文件回读字节与生成结果不一致（落盘损坏）");
    }
    if (typeof validate === "function") await validate(tempPath, diskBytes);
    if (typeof hooks.afterValidate === "function") await hooks.afterValidate(tempPath);

    // 3. 源文件在发布前最后复核：dev/ino/size/mtimeNs 与全量 SHA-256 都必须仍是原快照。
    let sfd = openSync(sourcePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
    try {
      const stNow = bigintStat(sfd, true);
      if (!stNow.isFile || stNow.dev !== sourceIdentity.dev || stNow.ino !== sourceIdentity.ino ||
          stNow.size !== sourceIdentity.size || stNow.mtimeNs !== sourceIdentity.mtimeNs) {
        fail("源文件在编辑期间被改动或替换（dev/ino/size/mtime 变化），放弃发布", "source_changed");
      }
      const sourceBytesNow = readFdFully(sfd, Number(stNow.size));
      const nowSha = sha256Hex(sourceBytesNow);
      if (nowSha !== sourceSha256 || nowSha !== expectedSourceSha256) {
        fail("源文件在编辑期间 SHA-256 变化，放弃发布", "source_changed");
      }
    } finally {
      closeSync(sfd);
      sfd = null;
    }
    const stPathNow = bigintStat(sourcePath, false);
    if (stPathNow.dev !== sourceIdentity.dev || stPathNow.ino !== sourceIdentity.ino || stPathNow.mtimeNs !== sourceIdentity.mtimeNs) {
      fail("源文件路径在编辑期间被原子替换，放弃发布", "source_changed");
    }
    if (lstatSync(outputPath, { throwIfNoEntry: false })) fail("outputPath 在发布前已被他人创建，拒绝覆盖", "EEXIST");
    if (typeof hooks.beforePublish === "function") await hooks.beforePublish(tempPath);

    // 4. 原子发布新文件，绝不覆盖已有目标。
    let usedLink = false;
    if (hooks.forceFallbackPublish !== true) {
      try {
        // 同目录硬链接：link(2) 对不存在的目标名是单步原子的，目标一旦存在就 EEXIST，绝不覆盖。
        linkSync(tempPath, outputPath);
        usedLink = true;
      } catch (linkError) {
        const code = linkError && linkError.code;
        if (code !== "EPERM" && code !== "EACCES" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") throw linkError;
      }
    }
    if (usedLink) {
      unlinkSync(tempPath);
      committed = true;
    } else {

      // FUSE / Download 等不支持普通用户 hardlink 的文件系统：O_EXCL 先独占建一个属于我们的空占位（不覆盖任何已有文件），
      // 核对占位 inode 未被人换走后，同目录 rename 原子替换我们自己的占位；失败时也只按 inode 清理自己的占位。
      let rfd = openSync(outputPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW_FLAG, 0o600);
      try {
        const rst = bigintStat(rfd, true);
        placeholderIdentity = { dev: rst.dev, ino: rst.ino };
      } finally {
        closeSync(rfd);
        rfd = null;
      }
      if (typeof hooks.beforeFallbackRename === "function") await hooks.beforeFallbackRename(outputPath);
      const current = lstatSync(outputPath, { bigint: true, throwIfNoEntry: true });
      if (current.dev !== placeholderIdentity.dev || current.ino !== placeholderIdentity.ino) {
        placeholderIdentity = null; // 不再是我们的占位：绝不覆盖、绝不删
        fail("输出占位文件被并发替换，放弃发布", "EEXIST");
      }
      renameSync(tempPath, outputPath);
      committed = true;
      placeholderIdentity = null; // 占位已被我们的临时 inode 原子替换，临时路径已不存在
      // 清掉可能仍叫 tempPath 的目录项（rename 成功后 tempPath 已不存在，这里是防御性按 inode 清理）。
      unlinkIfOwnInode(tempPath, tempIdentity);
    }
    fsyncDirBestEffort(dir);
    try {
      if (typeof hooks.afterPublish === "function") await hooks.afterPublish(outputPath);
    } catch (error) {
      if (error && typeof error === "object") {
        error.committed = true;
        error.outputPath = outputPath;
      }
      throw error;
    }

    const finalStat = bigintStat(outputPath, false);
    if (!finalStat.isFile || finalStat.nlink !== 1n || finalStat.dev !== tempIdentity.dev || finalStat.ino !== tempIdentity.ino) {
      fail("发布后核对最终文件 inode/链接数异常（文件内容已完整落盘，请检查目标）", "post_publish_inode", { committed: true, outputPath });
    }
    return {
      ok: true,
      outputPath: realpathSync(outputPath),
      bytesWritten: bytes.length,
      outputSha256: expectedOutSha,
      publishMethod: usedLink ? "link-no-replace" : "excl-placeholder-rename",
    };
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch {} }
    // 任何未提交失败：只删我们自己 inode 的临时文件和（尚未被 rename 的）空占位，绝不碰目标已有的他人文件。
    unlinkIfOwnInode(tempPath, tempIdentity);
    if (!committed && placeholderIdentity) unlinkIfOwnInode(outputPath, placeholderIdentity);
  }
}
