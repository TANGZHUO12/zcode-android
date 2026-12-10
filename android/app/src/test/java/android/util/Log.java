package android.util;

/**
 * 单元测试里用的假日志（只在这个工程的 JVM 测试里生效，不进安装包）。
 *
 * 电脑上跑单元测试时，android.jar 里的方法都是空壳，一调用就抛「not mocked」。要测的几条路径
 * （命令被拒、超时、发送失败）会写一行日志，所以这里给一份只往标准输出打的实现。
 * 写到 System.out 而不是 System.err：失败路径的日志不该在测试报告里看起来像错误输出。
 */
public final class Log {
    private Log() {}

    public static int v(String tag, String message) {
        return println("V", tag, message, null);
    }

    public static int v(String tag, String message, Throwable error) {
        return println("V", tag, message, error);
    }

    public static int d(String tag, String message) {
        return println("D", tag, message, null);
    }

    public static int d(String tag, String message, Throwable error) {
        return println("D", tag, message, error);
    }

    public static int i(String tag, String message) {
        return println("I", tag, message, null);
    }

    public static int i(String tag, String message, Throwable error) {
        return println("I", tag, message, error);
    }

    public static int w(String tag, String message) {
        return println("W", tag, message, null);
    }

    public static int w(String tag, String message, Throwable error) {
        return println("W", tag, message, error);
    }

    public static int w(String tag, Throwable error) {
        return println("W", tag, "", error);
    }

    public static int e(String tag, String message) {
        return println("E", tag, message, null);
    }

    public static int e(String tag, String message, Throwable error) {
        return println("E", tag, message, error);
    }

    private static int println(String level, String tag, String message, Throwable error) {
        System.out.println(level + "/" + tag + ": " + message + (error == null ? "" : " (" + error + ")"));
        return 0;
    }
}
