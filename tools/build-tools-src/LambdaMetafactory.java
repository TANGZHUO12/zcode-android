package java.lang.invoke;

/**
 * 编译期的占位类：安卓的 android.jar 里没有 java.lang.invoke.LambdaMetafactory（被藏起来了），
 * 而 ECJ 编译 lambda 时要能看到它的签名。这个类只在 -bootclasspath 里出现，不参与运行——
 * d8 会把 lambda 转成普通的类/调用。方法签名照 Java 8。
 */
public final class LambdaMetafactory {
    public static final int FLAG_SERIALIZABLE = 1;
    public static final int FLAG_MARKERS = 2;

    public static CallSite metafactory(MethodHandles.Lookup caller, String invokedName, MethodType invokedType,
            String samMethodType, MethodHandle implMethod, MethodType instantiatedMethodType) {
        throw new UnsupportedOperationException();
    }

    public static CallSite altMetafactory(MethodHandles.Lookup caller, String invokedName, MethodType invokedType, Object... args) {
        throw new UnsupportedOperationException();
    }
}
