import com.sun.jdi.VMDisconnectedException;
import com.sun.jdi.VirtualMachine;
import com.sun.jdi.event.Event;
import com.sun.jdi.event.EventQueue;
import com.sun.jdi.event.EventSet;
import com.sun.jdi.event.VMStartEvent;
import com.sun.jdi.request.EventRequest;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicInteger;

/** 确定性钉住 eventLoop 对遗留 VM_START 集合的所有权：不得再次 resume。 */
public class JdbVmStartResumeHarness {
  public static void main(String[] args) throws Exception {
    Class<?> driver = Class.forName("ZcodeJdbDriver");
    Object instance = driver.getDeclaredConstructor().newInstance();
    Field vmField = driver.getDeclaredField("vm");
    Field stateField = driver.getDeclaredField("state");
    Field vmClosedField = driver.getDeclaredField("vmClosed");
    vmField.setAccessible(true);
    stateField.setAccessible(true);
    vmClosedField.setAccessible(true);
    stateField.set(instance, "ready");

    AtomicInteger setResumes = new AtomicInteger();
    AtomicInteger removes = new AtomicInteger();
    Object vmStart = Proxy.newProxyInstance(
        JdbVmStartResumeHarness.class.getClassLoader(),
        new Class<?>[] {VMStartEvent.class},
        (proxy, method, arguments) -> {
          if (method.getName().equals("toString")) return "VMStartEvent";
          throw new UnsupportedOperationException(method.getName());
        });
    Object eventSet = Proxy.newProxyInstance(
        JdbVmStartResumeHarness.class.getClassLoader(),
        new Class<?>[] {EventSet.class},
        (proxy, method, arguments) -> {
          switch (method.getName()) {
            case "iterator":
              return Collections.singletonList((Event) vmStart).iterator();
            case "resume":
              setResumes.incrementAndGet();
              return null;
            case "suspendPolicy":
              return EventRequest.SUSPEND_ALL;
            case "size":
              return 1;
            case "toString":
              return "VMStartEventSet";
            default:
              throw new UnsupportedOperationException(method.getName());
          }
        });
    Object queue = Proxy.newProxyInstance(
        JdbVmStartResumeHarness.class.getClassLoader(),
        new Class<?>[] {EventQueue.class},
        (proxy, method, arguments) -> {
          if (!method.getName().equals("remove")) {
            throw new UnsupportedOperationException(method.getName());
          }
          if (removes.getAndIncrement() == 0) return eventSet;
          vmClosedField.set(instance, true);
          throw new VMDisconnectedException();
        });
    Object vm = Proxy.newProxyInstance(
        JdbVmStartResumeHarness.class.getClassLoader(),
        new Class<?>[] {VirtualMachine.class},
        (proxy, method, arguments) -> {
          switch (method.getName()) {
            case "eventQueue":
              return queue;
            case "resume":
              throw new AssertionError("eventLoop 不得直接 resume VM");
            case "toString":
              return "FakeVirtualMachine";
            default:
              throw new UnsupportedOperationException(method.getName());
          }
        });
    vmField.set(instance, vm);
    Method eventLoop = driver.getDeclaredMethod("eventLoop");
    eventLoop.setAccessible(true);
    try {
      eventLoop.invoke(instance);
    } catch (InvocationTargetException error) {
      throw new AssertionError(error.getCause());
    }
    System.out.println("VMStartEvent set.resume calls=" + setResumes.get());
    if (setResumes.get() != 0) {
      throw new AssertionError("遗留 VMStartEvent 被事件泵额外 resume");
    }
  }
}
