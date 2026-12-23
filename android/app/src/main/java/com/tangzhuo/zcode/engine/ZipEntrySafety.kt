package com.tangzhuo.zcode.engine

import java.io.File

/** Pure-JVM zip entry containment checks (no Android imports; used by PythonHost asset extraction). */
internal object ZipEntrySafety {
    /**
     * True only if [entryName] resolves strictly inside [dir]'s canonical directory.
     * Prefix comparison always includes a trailing file separator, so an entry escaping into a
     * sibling directory with a shared name prefix (e.g. dir=.../site escaping to .../site-evil/x)
     * is rejected. Backslashes, absolute paths, NUL and symlink escapes are rejected too.
     */
    fun isInsideDirectory(dir: File, entryName: String): Boolean {
        if (entryName.isEmpty() || '\\' in entryName || '\u0000' in entryName || entryName.startsWith("/")) return false
        return runCatching {
            val baseCanonical = dir.canonicalPath
            if (baseCanonical == File.separator) return false
            val basePrefix = baseCanonical.trimEnd(File.separatorChar) + File.separator
            val outCanonical = File(dir, entryName).canonicalPath
            outCanonical.startsWith(basePrefix)
        }.getOrDefault(false)
    }
}
