package io.github.jackwener.dsh.engine

// 包名和类名必须与预编译的 libdshengine.so 导出的 JNI 符号一致
// （Java_io_github_jackwener_dsh_engine_NodeRuntime_nativeStart）。这个库来自 DSH-Android，
// 没有装 NDK 时不重新编译，所以保留原名。

/** 进入 libdshengine.so，在给定 fd 上执行 node::Start。`args` 不含 argv[0]。 */
object NodeRuntime {
    init {
        System.loadLibrary("c++_shared")
        System.loadLibrary("node")
        System.loadLibrary("dshengine")
    }

    @JvmStatic
    external fun nativeStart(args: Array<String>, stdinFd: Int, stdoutFd: Int, stderrFd: Int): Int
}
