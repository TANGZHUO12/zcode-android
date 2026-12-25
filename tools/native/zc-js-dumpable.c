/*
 * JS 调试目标专用加固：在动态链接器装载本库时立即把当前进程设为不可 dumpable。
 * 只做这一件事；不改变原生护栏、seccomp、文件访问规则或其它进程。
 * 放在目标 LD_PRELOAD 最前，确保 Worker fd3 不能被同 UID 的 pidfd_getfd 复制。
 */
#include <sys/prctl.h>

__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;

__attribute__((constructor)) static void zc_js_set_non_dumpable(void) {
    (void)prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
}
