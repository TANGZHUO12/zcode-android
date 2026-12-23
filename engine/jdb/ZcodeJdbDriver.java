import com.sun.jdi.AbsentInformationException;
import com.sun.jdi.ArrayReference;
import com.sun.jdi.BooleanValue;
import com.sun.jdi.Bootstrap;
import com.sun.jdi.ByteValue;
import com.sun.jdi.ClassType;
import com.sun.jdi.CharValue;
import com.sun.jdi.DoubleValue;
import com.sun.jdi.Field;
import com.sun.jdi.FloatValue;
import com.sun.jdi.IntegerValue;
import com.sun.jdi.LocalVariable;
import com.sun.jdi.Location;
import com.sun.jdi.LongValue;
import com.sun.jdi.ObjectReference;
import com.sun.jdi.ReferenceType;
import com.sun.jdi.ShortValue;
import com.sun.jdi.StackFrame;
import com.sun.jdi.StringReference;
import com.sun.jdi.ThreadReference;
import com.sun.jdi.Value;
import com.sun.jdi.VirtualMachine;
import com.sun.jdi.connect.Connector;
import com.sun.jdi.connect.ListeningConnector;
import com.sun.jdi.event.BreakpointEvent;
import com.sun.jdi.event.ClassPrepareEvent;
import com.sun.jdi.event.Event;
import com.sun.jdi.event.EventSet;
import com.sun.jdi.event.StepEvent;
import com.sun.jdi.event.VMDeathEvent;
import com.sun.jdi.event.VMDisconnectEvent;
import com.sun.jdi.event.VMStartEvent;
import com.sun.jdi.request.BreakpointRequest;
import com.sun.jdi.request.ClassPrepareRequest;
import com.sun.jdi.request.EventRequest;
import com.sun.jdi.request.StepRequest;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 单进程 JDI 助手（只依赖导出的 jdk.jdi API）：
 * - 反向 JDWP：强制 localAddress=127.0.0.1 回环监听，校验地址/端口；
 * - 目标身份挑战：每次会话 256 位随机 nonce 由目标以系统属性 -Dzcode.jdb.nonce 启动，JDI 接入后用
 *   VirtualMachine.getProperty 核对，一致才 ready 并桥接；不匹配/查询失败关闭本次连接继续有界等待。
 *   不依赖任何系统网络表或文件描述符表查询，nonce 只走本进程控制管道与目标命令行，绝不写入日志或回包错误；
 * - 只收自有 Node 控制器启动的目标；不 attach、不调用目标方法、不实例化新对象、不重定义类、不改值；
 * - stdout 走有界队列 + 独立 daemon 写线程，不在持锁状态下写 stdout；队列满/写失败直接有界回收并 halt；
 * - 输入行、JSON 嵌套深度、整数范围、表达式长度、栈深、线程数、局部变量数、断点数与值展开均有硬上限；
 * - stdin EOF、stop、shutdown hook、空闲超时都会触发 closeVm（vm.exit(137) + dispose + stopListening），
 *   并保证在有限时间内结束 helper 进程。
 */
public final class ZcodeJdbDriver {
  private static final String NONCE_PROPERTY = "zcode.jdb.nonce";
  private static final byte[] JDWP_HANDSHAKE_BYTES = "JDWP-Handshake".getBytes(StandardCharsets.US_ASCII);
  private static final int MAX_JDWP_FRAME_BYTES = 65536;
  private static final int MAX_PRE_NONCE_COUNT = 4096;
  private static final int MAX_PENDING_REQUESTS = 512;
  private static final String UNAVAILABLE_STRING = "string unavailable";
  private static final long MAX_FRAME_ASSEMBLY_NS = 3_000_000_000L;
  private static final int MAX_STACK = 32;
  private static final int MAX_ITEMS = 16;
  private static final int MAX_DEPTH = 4;
  private static final int MAX_TEXT = 2048;
  private static final int MAX_LOCALS = 64;
  private static final int MAX_THREADS = 128;
  private static final int MAX_BREAKPOINTS = 128;
  private static final int MAX_JSON_DEPTH = 32;
  private static final int MAX_INPUT_LINE_BYTES = 256 * 1024;
  private static final int MAX_EXPRESSION = 512;
  private static final int OUTPUT_QUEUE_CAPACITY = 256;
  private static final long EMIT_OFFER_TIMEOUT_MS = 2000L;
  private static final long IDLE_LIMIT_MS = idleLimitFromEnv();

  private final Map<Integer, BreakpointRequest> breakpoints = new LinkedHashMap<>();
  private final Map<Integer, PendingBreakpoint> pending = new LinkedHashMap<>();
  private final ArrayBlockingQueue<String> outQueue = new ArrayBlockingQueue<>(OUTPUT_QUEUE_CAPACITY);
  private final BufferedOutputStream outStream =
      new BufferedOutputStream(new FileOutputStream(FileDescriptor.out));
  private int nextBreakpoint = 1;
  private volatile VirtualMachine vm;
  private volatile String state = "starting";
  private volatile ThreadReference currentThread;
  private volatile boolean closing;
  private volatile boolean vmClosed;
  private volatile boolean exitedEmitted;
  private volatile boolean eventsStarted;
  private volatile boolean acceptInProgress;
  private volatile boolean acceptDone;
  private volatile long lastRequestAt = System.currentTimeMillis();
  private volatile int listenPort = 0;
  private ServerSocket frontServer;
  private volatile Socket gateSocket;
  private volatile Socket jdiPipeSocket;
  private volatile ListeningConnector internalConnector;
  private volatile Map<String, Connector.Argument> internalListenArguments;

  public static void main(String[] args) {
    new ZcodeJdbDriver().serve();
  }

  private static long idleLimitFromEnv() {
    try {
      String raw = System.getenv("ZCODE_JDI_IDLE_MS");
      if (raw != null && raw.matches("[0-9]{3,9}")) {
        long value = Long.parseLong(raw);
        if (value >= 500) return value;
      }
    } catch (Exception ignored) {
      // 用默认 30 分钟
    }
    return 30L * 60L * 1000L;
  }

  private void serve() {
    startWriter();
    Thread watchdog = new Thread(this::idleWatchdogLoop, "zcode-jdi-watchdog");
    watchdog.setDaemon(true);
    watchdog.start();
    Runtime.getRuntime().addShutdownHook(new Thread(this::closeVmQuietly, "zcode-jdi-shutdown"));

    PushbackInputStream input = new PushbackInputStream(new BufferedInputStream(System.in, 65536), 4096);
    int exitCode = 0;
    try {
      while (true) {
        String line;
        try {
          line = readLineBounded(input, MAX_INPUT_LINE_BYTES);
        } catch (LineTooLongException tooLong) {
          emit(errorReply(null, "输入行超过 " + MAX_INPUT_LINE_BYTES + " 字节上限，已丢弃该行"));
          continue;
        }
        if (line == null) break;
        lastRequestAt = System.currentTimeMillis();
        Object replyId = null;
        String action = null;
        Map<String, Object> reply;
        try {
          Map<String, Object> request = Json.object(Json.parse(line));
          Object rawId = request.get("requestId");
          if (rawId != null && !(rawId instanceof Number) && !(rawId instanceof String)) {
            throw new Exception("requestId 必须是数字或字符串");
          }
          replyId = rawId;
          Object rawAction = request.get("action");
          if (!(rawAction instanceof String) || ((String) rawAction).isEmpty()) {
            throw new Exception("action 必须是非空字符串");
          }
          action = (String) rawAction;
          reply = handle(action, request);
        } catch (Exception error) {
          reply = errorReply(replyId, errorMessage(error));
        }
        if (reply != null) emit(reply);
        if (action != null && action.equals("stop")) {
          break;
        }
      }
    } catch (Throwable fatal) {
      exitCode = 2;
    } finally {
      closeVmBounded(1800);
      drainOutput(800);
    }
    System.exit(exitCode);
  }

  private static String errorMessage(Throwable error) {
    String msg = error == null ? null : error.getMessage();
    if (msg == null || msg.isEmpty()) msg = error == null ? "error" : error.getClass().getSimpleName();
    if (msg.length() > 2000) msg = msg.substring(0, 2000);
    return msg;
  }

  private static Map<String, Object> errorReply(Object id, String message) {
    Map<String, Object> reply = new LinkedHashMap<>();
    reply.put("kind", "result");
    reply.put("id", id);
    reply.put("ok", false);
    reply.put("error", message);
    return reply;
  }

  private void startWriter() {
    Thread writer = new Thread(() -> {
      try {
        while (true) {
          String line = outQueue.poll(1, TimeUnit.SECONDS);
          if (line == null) continue;
          byte[] bytes = line.getBytes(StandardCharsets.UTF_8);
          synchronized (outStream) {
            outStream.write(bytes, 0, bytes.length);
            outStream.write('\n');
            outStream.flush();
          }
        }
      } catch (Throwable error) {
        // stdout 写不出去（控制器不在/管道堵死）：不带着目标悬挂，直接有界退出。
        fatalExit(4);
      }
    }, "zcode-jdi-writer");
    writer.setDaemon(true);
    writer.start();
  }

  private void emit(Map<String, Object> value) {
    String json;
    try {
      json = Json.write(value);
    } catch (Throwable error) {
      return;
    }
    try {
      boolean offered = outQueue.offer(json, EMIT_OFFER_TIMEOUT_MS, TimeUnit.MILLISECONDS);
      if (!offered) fatalExit(3);
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
      fatalExit(3);
    }
  }

  private void drainOutput(long maxMs) {
    long deadline = System.currentTimeMillis() + maxMs;
    while (!outQueue.isEmpty() && System.currentTimeMillis() < deadline) {
      try {
        Thread.sleep(10);
      } catch (InterruptedException error) {
        Thread.currentThread().interrupt();
        return;
      }
    }
    synchronized (outStream) {
      try {
        outStream.flush();
      } catch (Exception ignored) {
        // 忽略
      }
    }
  }

  private void fatalExit(int code) {
    try {
      closeVmQuietly();
    } catch (Throwable ignored) {
      // 忽略
    }
    Runtime.getRuntime().halt(code);
  }

  private void idleWatchdogLoop() {
    try {
      while (true) {
        Thread.sleep(2000);
        if (System.currentTimeMillis() - lastRequestAt > IDLE_LIMIT_MS) {
          fatalExit(0);
        }
      }
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
    }
  }

  private static String readLineBounded(InputStream input, int maxBytes) throws Exception {
    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
    boolean overflow = false;
    byte[] one = new byte[1];
    while (true) {
      int read = input.read(one, 0, 1);
      if (read < 0) {
        if (overflow) throw new LineTooLongException();
        if (buffer.size() == 0) return null;
        return new String(buffer.toByteArray(), StandardCharsets.UTF_8);
      }
      byte b = one[0];
      if (b == (byte) '\n') {
        if (overflow) throw new LineTooLongException();
        byte[] raw = buffer.toByteArray();
        int len = raw.length;
        if (len > 0 && raw[len - 1] == '\r') len--;
        return new String(raw, 0, len, StandardCharsets.UTF_8);
      }
      if (overflow) continue;
      buffer.write(b);
      if (buffer.size() > maxBytes) {
        overflow = true;
        buffer.reset();
      }
    }
  }

  private static final class LineTooLongException extends Exception {
    private static final long serialVersionUID = 1L;
  }

  private Map<String, Object> handle(String action, Map<String, Object> request) throws Exception {
    switch (action) {
      case "listen":
        listen();
        return resultReply(request, listeningInfo());
      case "accept":
        // 异步在专用门岗线程跑（stdin 主循环仍能收 stop）；完成后用同一个 requestId 回 result。
        startAcceptAsync(request);
        return null;
      case "stop": {
        lastRequestAt = System.currentTimeMillis();
        closeVmBounded(1500);
        state = "exited";
        return resultReply(request, state());
      }
      case "state":
        return resultReply(request, stateSnapshot());
      default:
        break;
    }
    synchronized (this) {
      if (vm == null) throw new Exception("目标 JVM 尚未连接");
      switch (action) {
        case "break":
          return resultReply(request, addBreakpoint(request));
        case "breakpoint_list":
          return resultReply(request, breakpointList());
        case "breakpoint_delete":
          return resultReply(request, deleteBreakpoint(request));
        case "continue":
          resume(0);
          return resultReply(request, stateSnapshot());
        case "step":
          resume(StepRequest.STEP_INTO);
          return resultReply(request, stateSnapshot());
        case "next":
          resume(StepRequest.STEP_OVER);
          return resultReply(request, stateSnapshot());
        case "finish":
          resume(StepRequest.STEP_OUT);
          return resultReply(request, stateSnapshot());
        case "backtrace":
          return resultReply(request, backtrace());
        case "locals":
          return resultReply(request, locals());
        case "print":
          return resultReply(request, print(strField(request, "expression")));
        case "threads":
          return resultReply(request, threads());
        default:
          throw new Exception("未知调试动作 " + action);
      }
    }
  }

  /** listen 只开回环原始 TCP 门岗监听，不启动 accept；目标 JVM 的 server=n 连到这里，凭会话 nonce 过 JDI 属性挑战核验。 */
  private void listen() throws Exception {
    synchronized (this) {
      if (frontServer != null || vm != null) throw new Exception("已经有一个调试监听或连接");
      ServerSocket server = new ServerSocket();
      try {
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        server.setSoTimeout(500);
        if (!(server.getLocalSocketAddress() instanceof InetSocketAddress)) {
          throw new Exception("门岗监听地址类型不对");
        }
        InetSocketAddress bound = (InetSocketAddress) server.getLocalSocketAddress();
        if (bound.getAddress() == null || !bound.getAddress().isLoopbackAddress()) {
          throw new Exception("门岗监听没有绑定在回环地址");
        }
        int port = bound.getPort();
        if (port <= 0 || port > 65535) throw new Exception("门岗监听端口越界：" + port);
        frontServer = server;
        listenPort = port;
        state = "listening";
      } catch (Exception error) {
        try { server.close(); } catch (Exception ignored) {}
        throw error;
      }
    }
  }

  private static int parseAndVerifyLoopbackAddress(String rawAddress) throws Exception {
    if (rawAddress == null) throw new Exception("JDI 没有返回监听地址");
    String text = rawAddress.trim();
    String host;
    String portText;
    if (text.matches("[0-9]+")) {
      host = "127.0.0.1";
      portText = text;
    } else {
      int colon = text.lastIndexOf(':');
      if (colon < 0 || colon == text.length() - 1) throw new Exception("JDI 监听地址格式不对：" + text);
      host = text.substring(0, colon);
      portText = text.substring(colon + 1);
    }
    if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
    if (!portText.matches("[0-9]+") || portText.length() > 5) throw new Exception("JDI 端口不是合法整数：" + portText);
    int port = Integer.parseInt(portText);
    if (port <= 0 || port > 65535) throw new Exception("JDI 端口越界：" + port);
    if (!host.equalsIgnoreCase("localhost")) {
      InetAddress address = InetAddress.getByName(host);
      if (!address.isLoopbackAddress()) throw new Exception("JDI 监听地址不是回环地址：" + host);
    } else if (!InetAddress.getByName("localhost").isLoopbackAddress()) {
      throw new Exception("localhost 未解析到回环地址");
    }
    return port;
  }

  private Map<String, Object> listeningInfo() {
    Map<String, Object> info = new LinkedHashMap<>();
    info.put("address", "127.0.0.1:" + listenPort);
    info.put("port", listenPort);
    return info;
  }

  private static Connector.Argument requireArgument(Map<String, Connector.Argument> arguments, String name) throws Exception {
    Connector.Argument argument = arguments.get(name);
    if (argument == null) throw new Exception("JDI 连接器缺少参数 " + name);
    return argument;
  }

  private void startAcceptAsync(Map<String, Object> request) throws Exception {
    int targetPid = Json.integer(request.get("targetPid"));
    if (targetPid <= 1) throw new Exception("targetPid 必须是大于 1 的整数");
    if (!(request.get("nonce") instanceof String)) throw new Exception("accept 需要 64 位十六进制字符串 nonce");
    String nonce = (String) request.get("nonce");
    if (!nonce.matches("[0-9a-f]{64}")) throw new Exception("accept nonce 必须是 64 位小写十六进制（256 位随机值）");
    long timeoutMs = 20000;
    if (request.get("timeoutMs") != null) {
      timeoutMs = Json.integer(request.get("timeoutMs"));
    }
    if (timeoutMs < 1000 || timeoutMs > 30000) throw new Exception("accept timeoutMs 必须在 1000–30000 之间");

    synchronized (this) {
      if (frontServer == null || frontServer.isClosed()) throw new Exception("监听尚未启动或已关闭（先调用 listen）");
      if (acceptInProgress) throw new Exception("accept 已在进行中");
      if (vm != null || acceptDone) throw new Exception("已经完成过一次目标接受，不能重复 accept");
      acceptInProgress = true;
    }
    final long fTargetPid = targetPid;
    final byte[] expectedNonceBytes = nonce.getBytes(StandardCharsets.UTF_8);
    final long fTimeout = timeoutMs;
    Object rawReqId = request.get("requestId");
    Thread worker = new Thread(() -> runAccept(rawReqId, fTargetPid, expectedNonceBytes, fTimeout), "zcode-jdi-gated-accept");
    worker.setDaemon(true);
    worker.start();
  }

  /**
   * 有界挑战-应答循环：先用纯 socket SO_TIMEOUT 校验传输握手与 VM_INIT 首包（不碰 JDI 类，静默/假握手秒拒），
   * 再桥到内部 JDI 监听并用只读字段 API 读目标系统属性 nonce。
   * - 单个候选最多约 2 秒（看门狗直接关本次 socket 打断静默握手或卡住的属性查询），不会拖死后续候选；
   * - nonce 缺失、不符、查询异常或连接中途断开：关闭本次连接（绝不 exit 对方进程）、计入 rejected 后继续等真目标；
   * - 中间拒绝一律不向控制管道回包（避免把调用方在途的 accept 请求提前拒掉），只在 ready、目标退出/关闭或总超时时回一次；
   * - nonce 与对端返回的属性内容都不进入任何日志、事件或错误消息。
   */
  /**
   * 有界挑战-应答循环（两段握手终结 + 全程逐 JDWP 帧转发 + 绝对时间截止）：
   * - 预过滤：在原始 candidate 上用绝对 deadlineNanos 读握手与首个 VM_INIT 帧（SO_TIMEOUT 只作单次 recv 兜底），不碰 JDI 类；
   * - 转发：candidate -> pipe 的所有后续字节都由专用 relay 线程按帧读取——11 字节头必须 11<=len<=65536、flags 合法，
   *   且完整读齐 body 后才写入 pipe；任何 len<11、len>65536、坏 flags、截断 EOF、慢滴灌超期都立即关闭 candidate 与 pipe，
   *   让内部 JDI reader 看到 EOF 而绝不是半个坏帧，绝不让超大长度进 JDI 或触发分配；
   * - 超时看门狗：JDI accept 阶段与 nonce 属性读取阶段各有独立绝对截止和关闭 socket 路径；nonce 一致安装 ready 后
   *   relay 解除 accept 总截止（保留每帧组装上限），调试会话停在断点上不会被看门狗误杀；
   * - 中间拒绝一律不向控制管道回包；nonce 与对端属性内容绝不写入日志、回包或错误消息。
   */
  // 支持边界说明：本门岗明确只支持 suspend=y 启动挂起 + 后续 SUSPEND_ALL 步进/断点恢复模型下的 pre-nonce 静默期；
  // pre-nonce 禁止异步事件/非 reply 帧是有意 fail-closed 约束（见 PreNonceGuard 注释），不要放开为任意事件。
  private void runAccept(Object reqId, long targetPid, byte[] expectedNonceBytes, long timeoutMs) {
    final int gatePort = listenPort; // 局部保存门岗端口：ready 回包用它，不受 closeFrontListener 清 listenPort 影响
    long overallDeadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
    int rejected = 0;
    String lastReject = "";
    boolean readyOk = false;
    ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
      Thread t = new Thread(r, "zcode-jdi-accept-timer");
      t.setDaemon(true);
      return t;
    });
    try {
      while (true) {
        long remainingNanos = overallDeadlineNanos - System.nanoTime();
        if (remainingNanos <= 0) break;
        if (closing || vmClosed) {
          emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
          return;
        }
        String aliveErr = targetAliveError(targetPid);
        if (aliveErr != null) {
          emit(errorReply(reqId, aliveErr));
          return;
        }
        Socket candidate;
        try {
          candidate = frontServer.accept();
        } catch (SocketTimeoutException timeout) {
          continue;
        } catch (Exception acceptError) {
          emit(errorReply(reqId, closing || vmClosed ? "accept 已取消" : "门岗 accept 失败（监听已关闭）"));
          return;
        }
        if (closing || vmClosed) {
          closeQuiet(candidate);
          emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
          return;
        }
        try { candidate.setTcpNoDelay(true); } catch (Exception ignored) {}
        boolean rejectedCounted = false;

        byte[] firstPacket = null;
        long precheckDeadline = System.nanoTime() + Math.min(TimeUnit.MILLISECONDS.toNanos(2000L), remainingNanos);
        try {
          candidate.getOutputStream().write(JDWP_HANDSHAKE_BYTES);
          candidate.getOutputStream().flush();
          byte[] hs = readExactUntil(candidate.getInputStream(), candidate, JDWP_HANDSHAKE_BYTES.length, precheckDeadline);
          if (!Arrays.equals(hs, JDWP_HANDSHAKE_BYTES)) {
            closeQuiet(candidate);
            if (!rejectedCounted) { rejectedCounted = true; rejected++; }
            lastReject = "transport_handshake_invalid";
            continue;
          }
          firstPacket = readJdiFrame(candidate.getInputStream(), candidate, precheckDeadline);
          int pktLen = firstPacket.length;
          int suspendPolicy = pktLen > 11 ? (firstPacket[11] & 0xff) : -1;
          int eventCount = pktLen >= 16
              ? ((firstPacket[12] & 0xff) << 24) | ((firstPacket[13] & 0xff) << 16) | ((firstPacket[14] & 0xff) << 8) | (firstPacket[15] & 0xff)
              : 0;
          if (pktLen < 20 || firstPacket[8] != 0 || (firstPacket[9] & 0xff) != 64 || (firstPacket[10] & 0xff) != 100
              || suspendPolicy < 0 || suspendPolicy > 2 || eventCount < 1 || eventCount > 16) {
            closeQuiet(candidate);
            if (!rejectedCounted) { rejectedCounted = true; rejected++; }
            lastReject = "vm_init_frame_invalid";
            continue;
          }
          candidate.setSoTimeout(0);
        } catch (Throwable precheckFailure) {
          closeQuiet(candidate);
          if (closing || vmClosed) {
            emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
            return;
          }
          if (!rejectedCounted) { rejectedCounted = true; rejected++; }
          lastReject = "precheck_rejected";
          continue;
        }

        Socket pipe = null;
        ListeningConnector ic = null;
        Map<String, Connector.Argument> icArgs = null;
        PreNonceGuard guard = new PreNonceGuard();
        final boolean[] icDone = { false };
        final boolean[] propDone = { false };
        final Object timerLock = new Object();
        final AtomicLong relayHardDeadline = new AtomicLong(0L);
        ScheduledFuture<?> watchdog = null;
        try {
          long bridgeDeadlineNanos = Math.min(overallDeadlineNanos, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(6000L));
          relayHardDeadline.set(bridgeDeadlineNanos);
          synchronized (this) {
            if (closing || vmClosed) throw new Exception("cancelled");
            gateSocket = candidate;
          }
          ic = findDtSocketListeningConnector();
          icArgs = ic.defaultArguments();
          requireArgument(icArgs, "port").setValue("0");
          requireArgument(icArgs, "localAddress").setValue("127.0.0.1");
          if (icArgs.containsKey("timeout")) icArgs.get("timeout").setValue("15000");
          synchronized (this) {
            internalConnector = ic;
            internalListenArguments = icArgs;
          }
          String internalAddr = ic.startListening(icArgs);
          int internalPort = parseAndVerifyLoopbackAddress(internalAddr);

          pipe = new Socket();
          pipe.setTcpNoDelay(true);
          try { pipe.setSendBufferSize(262144); } catch (Exception ignored) {}
          pipe.connect(new InetSocketAddress("127.0.0.1", internalPort), 3000);
          final Socket fPipe = pipe;

          pipe.getOutputStream().write(JDWP_HANDSHAKE_BYTES);
          pipe.getOutputStream().write(firstPacket);
          pipe.getOutputStream().flush();

          synchronized (this) {
            if (closing || vmClosed) throw new Exception("cancelled");
            jdiPipeSocket = pipe;
          }
          startCommandRelay(fPipe, candidate, relayHardDeadline, guard);
          startFrameRelay(candidate, fPipe, relayHardDeadline, guard);

          long icDeadline = Math.min(bridgeDeadlineNanos, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(4000L));
          long icWatchdogMs = Math.max(20L, TimeUnit.NANOSECONDS.toMillis(icDeadline - System.nanoTime()));
          watchdog = timer.schedule(() -> {
            synchronized (timerLock) {
              if (!icDone[0]) {
                closeQuiet(candidate);
                closeQuiet(fPipe);
              }
            }
          }, icWatchdogMs, TimeUnit.MILLISECONDS);

          VirtualMachine attemptVm = ic.accept(icArgs);
          synchronized (timerLock) { icDone[0] = true; }
          if (watchdog != null) watchdog.cancel(false);
          watchdog = null;

          if (closing || vmClosed) {
            closeQuiet(candidate);
            closeQuiet(fPipe);
            emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
            return;
          }
          if (attemptVm == null || guard.relayFailed || candidate.isClosed() || pipe.isClosed()) {
            closeQuiet(candidate);
            closeQuiet(fPipe);
            try { ic.stopListening(icArgs); } catch (Throwable ignored) {}
            try { clearAttemptRefs(candidate, fPipe, ic); } catch (Throwable ignored) {}
            if (!rejectedCounted) { rejectedCounted = true; rejected++; }
            lastReject = "jdi_semantic_or_handshake_rejected";
            String aliveAfterIo = targetAliveError(targetPid);
            if (aliveAfterIo != null) {
              emit(errorReply(reqId, aliveAfterIo));
              return;
            }
            continue;
          }

          long propertyDeadline = Math.min(bridgeDeadlineNanos, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(3000L));
          long propWatchdogMs = Math.max(20L, TimeUnit.NANOSECONDS.toMillis(propertyDeadline - System.nanoTime()));
          watchdog = timer.schedule(() -> {
            synchronized (timerLock) {
              if (!propDone[0]) {
                closeQuiet(candidate);
                closeQuiet(fPipe);
              }
            }
          }, propWatchdogMs, TimeUnit.MILLISECONDS);

          boolean match = noncePropertyMatches(attemptVm, expectedNonceBytes, propertyDeadline);
          synchronized (timerLock) { propDone[0] = true; }
          if (watchdog != null) watchdog.cancel(false);
          watchdog = null;

          if (closing || vmClosed) {
            closeQuiet(candidate);
            closeQuiet(fPipe);
            emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
            return;
          }
          if (!match || guard.relayFailed || candidate.isClosed() || pipe.isClosed()) {
            closeQuiet(candidate);
            closeQuiet(fPipe);
            try { ic.stopListening(icArgs); } catch (Throwable ignored) {}
            try { clearAttemptRefs(candidate, fPipe, ic); } catch (Throwable ignored) {}
            if (!rejectedCounted) { rejectedCounted = true; rejected++; }
            lastReject = !match ? "nonce_mismatch_or_missing" : "reply_semantic_rejected";
            String aliveAfterProp = targetAliveError(targetPid);
            if (aliveAfterProp != null) {
              emit(errorReply(reqId, aliveAfterProp));
              return;
            }
            continue;
          }

          String postAlive = targetAliveError(targetPid);
          if (postAlive != null) {
            closeQuiet(candidate);
            closeQuiet(fPipe);
            emit(errorReply(reqId, postAlive));
            return;
          }
          synchronized (this) {
            if (closing || vmClosed) {
              closeQuiet(candidate);
              closeQuiet(fPipe);
              emit(errorReply(reqId, "目标在 ready 前已被关闭"));
              return;
            }
            // 只翻转门岗开关，绝不在 ready 处 pending.clear()（避免与两个 relay 线程在途的 remove/get 产生清空竞态微窗口；
            // 未消费项受 MAX_PENDING_REQUESTS=512 上界约束，guard 随会话结束自然回收）。
            guard.semanticEnabled = false;
            relayHardDeadline.set(Long.MAX_VALUE);
            vm = attemptVm;
            state = "ready";
            acceptDone = true;
          }
          try { ic.stopListening(icArgs); } catch (Throwable ignored) {}
          closeFrontListener();
          readyOk = true;
          Map<String, Object> payload = new LinkedHashMap<>();
          payload.put("state", "ready");
          payload.put("address", "127.0.0.1:" + gatePort);
          payload.put("port", gatePort);
          payload.put("rejectedPeers", rejected);
          emit(resultReplyObject(reqId, payload));
          return;
        } catch (Throwable candidateFailure) {
          guard.semanticEnabled = false;
          guard.pending.clear();
          synchronized (timerLock) { icDone[0] = true; propDone[0] = true; }
          if (watchdog != null) watchdog.cancel(false);
          closeQuiet(candidate);
          closeQuiet(pipe);
          if (ic != null && icArgs != null) {
            try { ic.stopListening(icArgs); } catch (Throwable ignored) {}
          }
          try { clearAttemptRefs(candidate, pipe, ic); } catch (Throwable ignored) {}
          if (closing || vmClosed) {
            emit(errorReply(reqId, "accept 已被 stop 或关闭取消"));
            return;
          }
          String alive = targetAliveError(targetPid);
          if (alive != null) {
            emit(errorReply(reqId, alive));
            return;
          }
          if (!rejectedCounted) { rejectedCounted = true; rejected++; }
          lastReject = "candidate_rejected_continue";
          continue;
        }
      }
      emit(errorReply(reqId, "等待目标 JVM 接入超时（已拒绝 " + rejected + " 个非目标连接"
          + (lastReject.isEmpty() ? "" : "，最后失败类别：" + lastReject) + "）"));
    } catch (Throwable unexpected) {
      if (!closing && !vmClosed) emit(errorReply(reqId, "accept 内部异常（已中止本次等待）"));
    } finally {
      timer.shutdownNow();
      for (int i = 0; i < expectedNonceBytes.length; i++) expectedNonceBytes[i] = 0;
      if (!readyOk) closeFrontListener();
      acceptInProgress = false;
    }
  }

  private static Map<String, Object> resultReplyObject(Object id, Object value) {
    Map<String, Object> reply = new LinkedHashMap<>();
    reply.put("kind", "result");
    reply.put("id", id);
    reply.put("ok", true);
    reply.put("result", value);
    return reply;
  }

  /**
   * 用纯 JDI 只读字段/数组/字符串 API 读取目标 VM 的系统属性值（不调用目标任何方法、不执行目标代码）。
   * OpenJDK JDI VirtualMachine 没有 getProperty/getProperties 方法，因此直接读：
   *   java.lang.System.props (static Field, ClassType.getValue)
   *   -> Properties.map (ConcurrentHashMap，JDK9+) 的 table 数组，节点 key/val/next 字段；
   *      或旧 Hashtable.table (Entry[]，key/value/next) 兜底。
   * 任何结构不符、字段缺失、读取异常、值为非字符串或 null 都返回 null（按不匹配处理）。全程有节点/桶数预算。
   */
  // ===================== pre-nonce 未信任 JDI reply 语义门岗（全部在进入 JDI 解码前完成） =====================

  private static final class PendingRequest {
    final int cmdSet;
    final int cmd;
    final int expectedCount;
    PendingRequest(int cmdSet, int cmd, int expectedCount) {
      this.cmdSet = cmdSet;
      this.cmd = cmd;
      this.expectedCount = expectedCount;
    }
  }

  /**
   * pre-nonce 门岗设计边界（有意约束，不是遗漏，不得放开）：
   * 目标一律以 -agentlib:jdwp=...server=n,suspend=y 启动，在 nonce 核对通过进入 ready 之前 JVM 一直停在 VM_INIT 后的启动挂起点，
   * 尚未恢复执行任何应用线程（后续 resume 由 SUSPEND_ALL 断点/步进语义接管）。因此 pre-nonce 门岗外处于**完全无应用异步事件静默期**：
   * 从 candidate 收到的非 reply 帧（flags!=0x80）/任何提前到来的异步 JDI 事件一律判候选失败关闭，防止未通过挑战的对端注入伪造事件干扰门岗。
   * 只有 nonce 精确匹配并进入 ready 后（guard.semanticEnabled=false）才允许真实运行期的事件包经逐帧 64KB 帧长校验通行。
   */
  private static final class PreNonceGuard {
    final Map<Integer, PendingRequest> pending = new ConcurrentHashMap<>();
    volatile boolean semanticEnabled = true;
    volatile boolean relayFailed = false;
    volatile boolean sizesReady = false;
    volatile int fieldIdSize = 8;
    volatile int methodIdSize = 8;
    volatile int objectIdSize = 8;
    volatile int refTypeIdSize = 8;
    volatile int frameIdSize = 8;
  }

  private static final class Cursor {
    final byte[] b;
    int pos;
    final int end;
    Cursor(byte[] frame) {
      this.b = frame;
      this.pos = 11;
      this.end = frame.length;
    }
    int remaining() { return end - pos; }
    void need(int n) throws IOException {
      if (n < 0 || n > end - pos) throw new IOException("cursor underflow");
    }
    int readU8() throws IOException { need(1); return b[pos++] & 0xff; }
    int readInt() throws IOException {
      need(4);
      int v = ((b[pos] & 0xff) << 24) | ((b[pos + 1] & 0xff) << 16) | ((b[pos + 2] & 0xff) << 8) | (b[pos + 3] & 0xff);
      pos += 4;
      return v;
    }
    void skip(int n) throws IOException { need(n); pos += n; }
    void readJdwpString(int maxLen) throws IOException {
      int len = readInt();
      if (len < 0 || len > maxLen || len > remaining()) throw new IOException("jdwp string len invalid");
      pos += len;
    }
    void requireEnd() throws IOException { if (pos != end) throw new IOException("trailing bytes after jdwp reply"); }
  }

  private static int readIntBE(byte[] b, int off) {
    return ((b[off] & 0xff) << 24) | ((b[off + 1] & 0xff) << 16) | ((b[off + 2] & 0xff) << 8) | (b[off + 3] & 0xff);
  }

  private static boolean isObjectValueTag(int tag) {
    return tag == 76 || tag == 91 || tag == 115 || tag == 116 || tag == 103 || tag == 108 || tag == 99; // L [ s t g l c
  }

  private static int untaggedValueWidth(int tag, int objectIdSize) throws IOException {
    if (isObjectValueTag(tag)) return objectIdSize;
    switch (tag) {
      case 66: case 90: return 1; // B Z
      case 67: case 83: return 2; // C S
      case 70: case 73: return 4; // F I
      case 68: case 74: return 8; // D J
      case 86: return 0;          // V
      default: throw new IOException("unknown jdwp value tag");
    }
  }

  private static void checkCountCommon(int count, int expectedCount) throws IOException {
    if (count < 0 || count > MAX_PRE_NONCE_COUNT) throw new IOException("reply count out of bounds");
    if (expectedCount >= 0 && count > expectedCount) throw new IOException("reply count exceeds requested count");
  }

  private static void applyIdSizesReply(Cursor c, PreNonceGuard guard) throws IOException {
    int f = c.readInt();
    int m = c.readInt();
    int o = c.readInt();
    int r = c.readInt();
    int fr = c.readInt();
    c.requireEnd();
    if (f < 1 || f > 16 || m < 1 || m > 16 || o < 1 || o > 16 || r < 1 || r > 16 || fr < 1 || fr > 16) {
      throw new IOException("IDSizes values out of range");
    }
    guard.fieldIdSize = f;
    guard.methodIdSize = m;
    guard.objectIdSize = o;
    guard.refTypeIdSize = r;
    guard.frameIdSize = fr;
    guard.sizesReady = true;
  }

  private static void validatePreNonceReply(Cursor c, int cs, int cmd, int expectedCount, PreNonceGuard g) throws IOException {
    switch (cs) {
      case 1:
        if (cmd == 7) { applyIdSizesReply(c, g); return; }
        if (cmd == 1) {
          c.readJdwpString(16384); c.readInt(); c.readInt();
          c.readJdwpString(4096); c.readJdwpString(4096);
          c.requireEnd(); return;
        }
        if (cmd == 12) { c.skip(7); c.requireEnd(); return; }
        if (cmd == 17) { c.skip(32); c.requireEnd(); return; }
        if (cmd == 2) {
          if (!g.sizesReady) throw new IOException("sizes not ready");
          int count = c.readInt();
          checkCountCommon(count, expectedCount);
          int minEntry = 1 + g.refTypeIdSize + 4;
          if (count > c.remaining() / minEntry) throw new IOException("classesCount exceeds body capacity");
          for (int i = 0; i < count; i++) {
            int tag = c.readU8();
            if (tag < 1 || tag > 3) throw new IOException("bad refTypeTag");
            c.skip(g.refTypeIdSize);
            c.readInt();
          }
          c.requireEnd(); return;
        }
        throw new IOException("unhandled pre-nonce VM reply");
      case 15:
        if (cmd == 1) {
          if (c.remaining() != 4) throw new IOException("EventRequest.Set reply length");
          c.readInt(); c.requireEnd(); return;
        }
        throw new IOException("unhandled EventRequest reply");
      case 2:
        if (cmd == 14 || cmd == 4) {
          if (!g.sizesReady) throw new IOException("sizes not ready");
          boolean generic = cmd == 14;
          int count = c.readInt();
          checkCountCommon(count, expectedCount);
          int minEntry = g.fieldIdSize + (generic ? 16 : 12);
          if (count > c.remaining() / minEntry) throw new IOException("field count exceeds body capacity");
          for (int i = 0; i < count; i++) {
            c.skip(g.fieldIdSize);
            c.readJdwpString(16384);
            c.readJdwpString(16384);
            if (generic) c.readJdwpString(16384);
            c.readInt();
          }
          c.requireEnd(); return;
        }
        if (cmd == 10) {
          if (!g.sizesReady) throw new IOException("sizes not ready");
          int count = c.readInt();
          checkCountCommon(count, expectedCount);
          if (count > c.remaining() / g.refTypeIdSize) throw new IOException("interface count exceeds body capacity");
          c.skip(count * g.refTypeIdSize);
          c.requireEnd(); return;
        }
        if (cmd == 6) {
          validateGetValuesReply(c, expectedCount, g);
          return;
        }
        throw new IOException("unhandled ReferenceType reply");
      case 3:
        if (cmd == 1) {
          if (!g.sizesReady) throw new IOException("sizes not ready");
          c.skip(g.refTypeIdSize); c.requireEnd(); return;
        }
        throw new IOException("unhandled ClassType reply");
      case 9:
        if (cmd == 1) {
          if (!g.sizesReady) throw new IOException("sizes not ready");
          int tag = c.readU8();
          if (tag < 1 || tag > 3) throw new IOException("bad ObjectReference refTypeTag");
          c.skip(g.refTypeIdSize); c.requireEnd(); return;
        }
        if (cmd == 2) {
          validateGetValuesReply(c, expectedCount, g);
          return;
        }
        throw new IOException("unhandled ObjectReference reply");
      case 13:
        if (cmd == 1) {
          int len = c.readInt();
          if (len < 0) throw new IOException("negative array length");
          c.requireEnd(); return;
        }
        if (cmd == 2) {
          int outerTag = c.readU8();
          int count = c.readInt();
          checkCountCommon(count, expectedCount);
          if (outerTag == 86) throw new IOException("void array element type");
          int w = untaggedValueWidth(outerTag, g.objectIdSize);
          if (isObjectValueTag(outerTag)) {
            if (count > c.remaining()) throw new IOException("object array count exceeds body tags");
            for (int i = 0; i < count; i++) {
              int itemTag = c.readU8();
              c.skip(untaggedValueWidth(itemTag, g.objectIdSize));
            }
          } else {
            if (w <= 0 || (long) count * (long) w != (long) c.remaining()) {
              throw new IOException("primitive array frame size mismatch");
            }
            c.skip(count * w);
          }
          c.requireEnd(); return;
        }
        throw new IOException("unhandled ArrayReference reply");
      case 10:
        if (cmd == 1) {
          c.readJdwpString(4096);
          c.requireEnd(); return;
        }
        throw new IOException("unhandled StringReference reply");
      default:
        throw new IOException("unknown pre-nonce reply command set");
    }
  }

  private static void validateGetValuesReply(Cursor c, int expectedCount, PreNonceGuard g) throws IOException {
    if (!g.sizesReady) throw new IOException("sizes not ready");
    int count = c.readInt();
    checkCountCommon(count, expectedCount);
    if (count > c.remaining()) throw new IOException("valuesCount exceeds body tag capacity");
    for (int i = 0; i < count; i++) {
      int tag = c.readU8();
      c.skip(untaggedValueWidth(tag, g.objectIdSize));
    }
    c.requireEnd();
  }

  private static void parseAndRegisterPreNonceRequest(byte[] frame, PreNonceGuard g) throws IOException {
    if ((frame[8] & 0xff) != 0x00) throw new IOException("JDI sent non-command flags on pipe");
    int id = readIntBE(frame, 4);
    int cs = frame[9] & 0xff;
    int cmd = frame[10] & 0xff;
    int bodyLen = frame.length - 11;
    int expectedCount = -1;

    switch (cs) {
      case 1:
        if (cmd == 7 || cmd == 1 || cmd == 12 || cmd == 17) {
          if (bodyLen != 0) throw new IOException("no-body request has body");
        } else if (cmd == 2) {
          if (bodyLen < 4) throw new IOException("short ClassesBySignature request");
          int slen = readIntBE(frame, 11);
          if (slen < 0 || slen > 4096 || slen + 4 != bodyLen) throw new IOException("bad ClassesBySignature signature len");
        } else {
          throw new IOException("unknown pre-nonce VM command");
        }
        break;
      case 15:
        if (cmd != 1 || bodyLen < 6) throw new IOException("bad EventRequest.Set request");
        break;
      case 2:
        if (cmd == 14 || cmd == 4 || cmd == 10) {
          if (!g.sizesReady || bodyLen != g.refTypeIdSize) throw new IOException("bad refType request length");
        } else if (cmd == 6) {
          expectedCount = parseFieldsGetValuesRequest(bodyLen, g.refTypeIdSize, g.fieldIdSize, g.sizesReady, frame);
        } else {
          throw new IOException("unknown pre-nonce ReferenceType command");
        }
        break;
      case 3:
        if (cmd != 1 || !g.sizesReady || bodyLen != g.refTypeIdSize) throw new IOException("bad ClassType.Superclass request");
        break;
      case 9:
        if (cmd == 1) {
          if (!g.sizesReady || bodyLen != g.objectIdSize) throw new IOException("bad ObjectReference.ReferenceType request");
        } else if (cmd == 2) {
          expectedCount = parseFieldsGetValuesRequest(bodyLen, g.objectIdSize, g.fieldIdSize, g.sizesReady, frame);
        } else {
          throw new IOException("unknown pre-nonce ObjectReference command");
        }
        break;
      case 13:
        if (cmd == 1) {
          if (!g.sizesReady || bodyLen != g.objectIdSize) throw new IOException("bad ArrayReference.Length request");
        } else if (cmd == 2) {
          if (!g.sizesReady || bodyLen != g.objectIdSize + 8) throw new IOException("bad ArrayReference.GetValues request");
          int firstIndex = readIntBE(frame, 11 + g.objectIdSize);
          int length = readIntBE(frame, 11 + g.objectIdSize + 4);
          if (firstIndex < 0 || length < 0 || length > MAX_PRE_NONCE_COUNT) {
            throw new IOException("ArrayReference.GetValues count out of bounds");
          }
          expectedCount = length;
        } else {
          throw new IOException("unknown pre-nonce ArrayReference command");
        }
        break;
      case 10:
        if (cmd != 1 || !g.sizesReady || bodyLen != g.objectIdSize) throw new IOException("bad StringReference.Value request");
        break;
      default:
        throw new IOException("unknown pre-nonce command set");
    }

    if (g.pending.size() >= MAX_PENDING_REQUESTS) throw new IOException("pending request table full");
    PendingRequest prev = g.pending.putIfAbsent(id, new PendingRequest(cs, cmd, expectedCount));
    if (prev != null) throw new IOException("duplicate outstanding request id");
  }

  private static int parseFieldsGetValuesRequest(int bodyLen, int objIdWidth, int fieldIdWidth, boolean sizesReady, byte[] frame) throws IOException {
    if (!sizesReady || fieldIdWidth <= 0 || bodyLen < objIdWidth + 4) throw new IOException("short GetValues request");
    int count = readIntBE(frame, 11 + objIdWidth);
    if (count < 0 || count > MAX_PRE_NONCE_COUNT) throw new IOException("GetValues request count out of bounds");
    long expectedBytes = (long) objIdWidth + 4L + (long) count * (long) fieldIdWidth;
    if (expectedBytes != bodyLen) throw new IOException("GetValues request length/count mismatch");
    return count;
  }

  // ===================== nonce 按精确长度有界读取 + 常量时间比对 =====================

  private static byte[] toUtf16Bytes(byte[] ascii) {
    byte[] out = new byte[ascii.length * 2];
    boolean bigEndian = java.nio.ByteOrder.nativeOrder() == java.nio.ByteOrder.BIG_ENDIAN;
    for (int i = 0; i < ascii.length; i++) {
      int v = ascii[i] & 0xff;
      out[i * 2] = bigEndian ? (byte) v : 0;
      out[i * 2 + 1] = bigEndian ? 0 : (byte) v;
    }
    return out;
  }

  private static boolean matchStringExactBytes(StringReference sref, byte[] latinExpected, byte[] utf16Expected, long deadlineNanos) {
    try {
      if (sref == null || System.nanoTime() >= deadlineNanos) return false;
      Field valueField = findFieldInHierarchy(sref.referenceType(), "value");
      Field coderField = findFieldInHierarchy(sref.referenceType(), "coder");
      if (valueField == null || coderField == null || System.nanoTime() >= deadlineNanos) return false;
      Value rawVal = sref.getValue(valueField);
      Value coderVal = sref.getValue(coderField);
      if (!(rawVal instanceof ArrayReference) || !(coderVal instanceof ByteValue)) return false;
      ArrayReference bytes = (ArrayReference) rawVal;
      int arrLen = bytes.length();
      int coder = ((ByteValue) coderVal).value() & 0xff;
      byte[] expected;
      if (coder == 0) expected = latinExpected;
      else if (coder == 1) expected = utf16Expected;
      else return false;
      if (System.nanoTime() >= deadlineNanos || arrLen != expected.length) return false;
      List<Value> got = bytes.getValues(0, arrLen);
      if (got == null || got.size() != arrLen) return false;
      byte[] actual = new byte[arrLen];
      for (int i = 0; i < arrLen; i++) {
        if (!(got.get(i) instanceof ByteValue)) return false;
        actual[i] = ((ByteValue) got.get(i)).value();
      }
      return MessageDigest.isEqual(actual, expected);
    } catch (Throwable ignored) {
      return false;
    }
  }

  private static boolean noncePropertyMatches(VirtualMachine targetVm, byte[] expectedAscii, long deadlineNanos) {
    try {
      if (targetVm == null || System.nanoTime() >= deadlineNanos) return false;
      byte[] keyAscii = NONCE_PROPERTY.getBytes(StandardCharsets.US_ASCII);
      byte[] keyUtf16 = toUtf16Bytes(keyAscii);
      byte[] valUtf16 = toUtf16Bytes(expectedAscii);

      List<ReferenceType> systems = targetVm.classesByName("java.lang.System");
      if (System.nanoTime() >= deadlineNanos || systems == null || systems.isEmpty()) return false;
      ReferenceType sysType = systems.get(0);
      Field propsField = findFieldInHierarchy(sysType, "props");
      if (propsField == null || System.nanoTime() >= deadlineNanos) return false;
      Value propsValue = sysType.getValue(propsField);
      if (!(propsValue instanceof ObjectReference)) return false;
      ObjectReference propsObj = (ObjectReference) propsValue;

      Field chmMapField = findFieldInHierarchy(propsObj.referenceType(), "map");
      if (chmMapField == null || System.nanoTime() >= deadlineNanos) return false;
      Value mapVal = propsObj.getValue(chmMapField);
      if (!(mapVal instanceof ObjectReference)) return false;
      ObjectReference chm = (ObjectReference) mapVal;
      Field tableField = findFieldInHierarchy(chm.referenceType(), "table");
      if (tableField == null || System.nanoTime() >= deadlineNanos) return false;
      Value tv = chm.getValue(tableField);
      if (!(tv instanceof ArrayReference)) return false;
      ArrayReference table = (ArrayReference) tv;
      int length = table.length();
      if (length <= 0 || length > 65536) return false;

      Field keyField = null;
      Field valField = null;
      Field nextField = null;
      ReferenceType cachedNodeType = null;
      int budgetNodes = 8192;
      int bucketsRead = 0;
      int chunkSize = 128;
      for (int offset = 0; offset < length && bucketsRead < 16384; offset += chunkSize) {
        if (System.nanoTime() >= deadlineNanos) return false;
        int count = Math.min(chunkSize, length - offset);
        List<Value> chunk = table.getValues(offset, count);
        bucketsRead += count;
        if (chunk == null) continue;
        for (Value item : chunk) {
          if (System.nanoTime() >= deadlineNanos || budgetNodes <= 0) return false;
          ObjectReference node = item instanceof ObjectReference ? (ObjectReference) item : null;
          int chain = 0;
          while (node != null && chain++ < 32 && budgetNodes-- > 0) {
            if (System.nanoTime() >= deadlineNanos) return false;
            ReferenceType nt = node.referenceType();
            if (cachedNodeType != nt) {
              cachedNodeType = nt;
              keyField = findFieldInHierarchy(nt, "key");
              valField = findFieldInHierarchy(nt, "val");
              if (valField == null) valField = findFieldInHierarchy(nt, "value");
              nextField = findFieldInHierarchy(nt, "next");
            }
            if (keyField != null && valField != null) {
              Value kv = node.getValue(keyField);
              if (kv instanceof StringReference
                  && matchStringExactBytes((StringReference) kv, keyAscii, keyUtf16, deadlineNanos)) {
                Value vv = node.getValue(valField);
                if (vv instanceof StringReference && System.nanoTime() < deadlineNanos) {
                  return matchStringExactBytes((StringReference) vv, expectedAscii, valUtf16, deadlineNanos);
                }
                return false;
              }
            }
            Value nextVal = nextField != null && System.nanoTime() < deadlineNanos ? node.getValue(nextField) : null;
            node = nextVal instanceof ObjectReference ? (ObjectReference) nextVal : null;
          }
        }
      }
      return false;
    } catch (Throwable ignored) {
      return false;
    }
  }

  private static Field findFieldInHierarchy(ReferenceType type, String name) {
    try {
      List<Field> fields = type.allFields();
      if (fields != null) {
        for (Field field : fields) {
          if (field.name().equals(name)) return field;
        }
      }
      return null;
    } catch (Exception e) {
      return null;
    }
  }

  private synchronized void clearAttemptRefs(Socket candidate, Socket pipe, ListeningConnector ic) {
    if (gateSocket == candidate) gateSocket = null;
    if (jdiPipeSocket == pipe) jdiPipeSocket = null;
    if (internalConnector == ic) {
      internalConnector = null;
      internalListenArguments = null;
    }
  }

  private synchronized void closeFrontListener() {
    ServerSocket server = frontServer;
    frontServer = null;
    listenPort = 0;
    if (server != null) {
      try { server.close(); } catch (Exception ignored) {}
    }
    // 关闭门岗监听后不能留假 listening 状态；ready 路径 state 已是 ready 不受影响，ready 回包使用局部 gatePort。
    if ("listening".equals(state) && vm == null) state = "starting";
  }

  private static void closeQuiet(java.io.Closeable closeable) {
    if (closeable != null) {
      try { closeable.close(); } catch (Exception ignored) {}
    }
  }

  /**
   * 按绝对 deadlineNanos 精确读取 count 字节；SO_TIMEOUT 仅作单次 recv 兜底（每次封顶 250ms 醒来复查绝对截止）。
   * 慢滴灌（例如每 0.1–1.5 秒只来 1 字节、每次 recv 都达不到 SO_TIMEOUT）会在 deadlineNanos 到达时被本循环直接拒绝。
   */
  private static byte[] readExactUntil(InputStream in, Socket socket, int count, long deadlineNanos) throws IOException {
    byte[] out = new byte[count];
    int offset = 0;
    while (offset < count) {
      long now = System.nanoTime();
      long remNanos = deadlineNanos - now;
      if (remNanos <= 0) throw new SocketTimeoutException("absolute deadline exceeded");
      long capMs = Math.min(250L, (remNanos + 999_999L) / 1_000_000L);
      int soTimeoutMs = (int) Math.max(1L, capMs);
      try { socket.setSoTimeout(soTimeoutMs); } catch (Exception ignored) {}
      int n;
      try {
        n = in.read(out, offset, count - offset);
      } catch (SocketTimeoutException recvTimeout) {
        if (System.nanoTime() - deadlineNanos >= 0) throw recvTimeout;
        continue;
      }
      if (n < 0) throw new IOException("eof before complete frame");
      offset += n;
    }
    return out;
  }

  private static byte[] readJdiFrame(InputStream in, Socket socket, long deadlineNanos) throws IOException {
    byte[] hdr = readExactUntil(in, socket, 11, deadlineNanos);
    long length = ((long) (hdr[0] & 0xff) << 24) | ((long) (hdr[1] & 0xff) << 16) | ((long) (hdr[2] & 0xff) << 8) | (hdr[3] & 0xffL);
    int flags = hdr[8] & 0xff;
    if (length < 11L || length > (long) MAX_JDWP_FRAME_BYTES || (flags != 0x00 && flags != 0x80)) {
      throw new IOException("invalid jdwp frame header");
    }
    byte[] frame = new byte[(int) length];
    System.arraycopy(hdr, 0, frame, 0, 11);
    int bodyLength = (int) length - 11;
    if (bodyLength > 0) {
      byte[] body = readExactUntil(in, socket, bodyLength, deadlineNanos);
      System.arraycopy(body, 0, frame, 11, bodyLength);
    }
    return frame;
  }

  private static byte[] readNextRelayFrame(Socket socket, AtomicLong hardDeadlineHolder) throws IOException {
    InputStream in = socket.getInputStream();
    byte[] firstByte = null;
    while (firstByte == null) {
      long hardNow = hardDeadlineHolder.get();
      long now = System.nanoTime();
      if (now >= hardNow) throw new SocketTimeoutException("relay hard deadline before frame start");
      int soMs = (int) Math.max(1L, Math.min(300L, (hardNow - now + 999_999L) / 1_000_000L));
      try { socket.setSoTimeout(soMs); } catch (Exception ignored) {}
      try {
        firstByte = readExactUntil(in, socket, 1, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(soMs));
      } catch (SocketTimeoutException tickTimeout) {
        if (System.nanoTime() >= hardDeadlineHolder.get()) throw new SocketTimeoutException("relay hard deadline");
      }
    }
    long frameDeadline = Math.min(hardDeadlineHolder.get(), System.nanoTime() + MAX_FRAME_ASSEMBLY_NS);
    byte[] hdrRest = readExactUntil(in, socket, 10, frameDeadline);
    byte[] hdr = new byte[11];
    hdr[0] = firstByte[0];
    System.arraycopy(hdrRest, 0, hdr, 1, 10);
    long length = ((long) (hdr[0] & 0xff) << 24) | ((long) (hdr[1] & 0xff) << 16) | ((long) (hdr[2] & 0xff) << 8) | (hdr[3] & 0xffL);
    int flags = hdr[8] & 0xff;
    if (length < 11L || length > (long) MAX_JDWP_FRAME_BYTES || (flags != 0x00 && flags != 0x80)) {
      throw new IOException("invalid relay frame header");
    }
    byte[] frame = new byte[(int) length];
    System.arraycopy(hdr, 0, frame, 0, 11);
    int bodyLength = (int) length - 11;
    if (bodyLength > 0) {
      byte[] body = readExactUntil(in, socket, bodyLength, frameDeadline);
      System.arraycopy(body, 0, frame, 11, bodyLength);
    }
    return frame;
  }

  private void startFrameRelay(final Socket candidate, final Socket pipe, final AtomicLong hardDeadlineHolder, final PreNonceGuard guard) {
    Thread relay = new Thread(() -> {
      try {
        while (!closing && !vmClosed && !candidate.isClosed() && !pipe.isClosed()) {
          byte[] frame = readNextRelayFrame(candidate, hardDeadlineHolder);
          if (candidate.isClosed() || pipe.isClosed()) break;
          if (guard.semanticEnabled) {
            try {
              if ((frame[8] & 0xff) != 0x80) throw new IOException("non-reply packet from candidate pre-nonce");
              int id = readIntBE(frame, 4);
              PendingRequest pr = guard.pending.remove(id);
              if (pr == null) {
                // pr==null 先二次判断 semanticEnabled：若 ready 刚关闭门岗则落入下方普通逐帧转发，消除切换微窗口误杀。
                if (guard.semanticEnabled) throw new IOException("unknown duplicate or late reply id");
              } else {
                int errorCode = ((frame[9] & 0xff) << 8) | (frame[10] & 0xff);
                if (errorCode != 0) {
                  if (frame.length != 11) throw new IOException("error reply must have no body");
                  throw new IOException("target returned error reply pre-nonce");
                }
                validatePreNonceReply(new Cursor(frame), pr.cmdSet, pr.cmd, pr.expectedCount, guard);
              }
            } catch (IOException semReject) {
              // 校验期间 ready 已关闭 semanticEnabled：不判语义拒绝，仅保留外层逐帧 64KB 校验放行
              if (guard.semanticEnabled) throw semReject;
            }
          }
          pipe.getOutputStream().write(frame);
          pipe.getOutputStream().flush();
        }
      } catch (Throwable failure) {
        // 捕获 Throwable（含 Error）：单候选问题绝不外溢
      } finally {
        guard.relayFailed = true;
        try { candidate.setSoTimeout(0); } catch (Throwable ignored) {}
        closeQuiet(candidate);
        closeQuiet(pipe);
      }
    }, "zcode-jdi-frame-relay");
    relay.setDaemon(true);
    relay.start();
  }

  private void startCommandRelay(final Socket pipe, final Socket candidate, final AtomicLong hardDeadlineHolder, final PreNonceGuard guard) {
    Thread relay = new Thread(() -> {
      try {
        // JDI（内部服务端）会在内部 socket 上写 14 字节 "JDWP-Handshake"：先消费并丢弃它（客户端侧握手已由预过滤直接回给目标）。
        // 此后 pipe 输入全是干净的 JDWP 帧，不存在半包跨界；读完恢复 SoTimeout=0 交由逐帧 deadlineNanos 管理。
        byte[] jdiHs = readExactUntil(pipe.getInputStream(), pipe, JDWP_HANDSHAKE_BYTES.length, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(4000L));
        pipe.setSoTimeout(0);
        if (!Arrays.equals(jdiHs, JDWP_HANDSHAKE_BYTES)) throw new IOException("internal JDI handshake invalid");
        while (!closing && !vmClosed && !candidate.isClosed() && !pipe.isClosed()) {
          byte[] frame = readNextRelayFrame(pipe, hardDeadlineHolder);
          if ((frame[8] & 0xff) != 0x00) throw new IOException("non-command packet from JDI on pipe");
          if (candidate.isClosed() || pipe.isClosed()) break;
          if (guard.semanticEnabled) {
            try {
              parseAndRegisterPreNonceRequest(frame, guard);
            } catch (IOException semReject) {
              if (guard.semanticEnabled) throw semReject;
            }
          }
          candidate.getOutputStream().write(frame);
          candidate.getOutputStream().flush();
        }
      } catch (Throwable failure) {
        // 捕获 Throwable：本候选失败关闭本候选双端
      } finally {
        guard.relayFailed = true;
        try { pipe.setSoTimeout(0); } catch (Throwable ignored) {}
        closeQuiet(pipe);
        closeQuiet(candidate);
      }
    }, "zcode-jdi-command-relay");
    relay.setDaemon(true);
    relay.start();
  }

  private static ListeningConnector findDtSocketListeningConnector() throws Exception {
    for (ListeningConnector candidate : Bootstrap.virtualMachineManager().listeningConnectors()) {
      if (candidate.transport() != null && candidate.transport().name().equals("dt_socket")) return candidate;
    }
    throw new Exception("当前 JDK 没有 dt_socket ListeningConnector");
  }

  private String targetAliveError(long targetPid) {
    try {
      if (!ProcessHandle.of(targetPid).map(ProcessHandle::isAlive).orElse(false)) {
        return "目标 JVM 进程已退出（PID " + targetPid + "）";
      }
    } catch (Exception ignored) {
      // 进程存活查询异常时不误判退出：外层 Node 控制器直接监听目标子进程 exit 事件兜底。
    }
    return null;
  }

  private void startEventLoop() {
    synchronized (this) {
      if (eventsStarted) return;
      eventsStarted = true;
    }
    Thread events = new Thread(this::eventLoop, "zcode-jdi-events");
    events.setDaemon(true);
    events.start();
  }

  private void eventLoop() {
    try {
      while (!closing && !vmClosed && vm != null) {
        EventSet set = vm.eventQueue().remove();
        boolean keepSuspended = false;
        boolean vmGone = false;
        boolean resumeSet = false;
        List<Map<String, Object>> toEmit = new ArrayList<>();
        synchronized (this) {
          for (Event event : set) {
            if (event instanceof ClassPrepareEvent) {
              resumeSet = true;
              prepareBreakpoints((ClassPrepareEvent) event, toEmit);
            } else if (event instanceof BreakpointEvent || event instanceof StepEvent) {
              resumeSet = true;
              keepSuspended = true;
              try {
                ThreadReference thread = event instanceof BreakpointEvent
                    ? ((BreakpointEvent) event).thread() : ((StepEvent) event).thread();
                clearAllStepRequests();
                Location loc = event instanceof BreakpointEvent
                    ? ((BreakpointEvent) event).location() : ((StepEvent) event).location();
                currentThread = thread;
                state = "stopped";
                Map<String, Object> stopped = new LinkedHashMap<>();
                stopped.put("kind", "stopped");
                stopped.put("location", safeLocation(loc));
                try { stopped.put("thread", thread.name()); } catch (Exception ignored) { stopped.put("thread", null); }
                toEmit.add(stopped);
              } catch (Exception error) {
                // 已置 keepSuspended，不会把 VM 留在无事件状态；仍给 stopped 让控制器读到位置。
                state = "stopped";
                Map<String, Object> stopped = new LinkedHashMap<>();
                stopped.put("kind", "stopped");
                stopped.put("location", null);
                stopped.put("warning", errorMessage(error));
                toEmit.add(stopped);
              }
            } else if (event instanceof VMStartEvent) {
              // suspend=y 的初始挂起只由 resume() 的 vm.resume() 解除。该集合在 ready 前已排队，
              // 这里再 set.resume() 会与那次恢复叠加，可能一并解除随后 ClassPrepare 的挂起。
            } else if (event instanceof VMDeathEvent || event instanceof VMDisconnectEvent) {
              resumeSet = true;
              state = "exited";
              currentThread = null;
              vmGone = true;
              if (!exitedEmitted) {
                exitedEmitted = true;
                toEmit.add(simpleEvent("exited"));
              }
            } else {
              // 未识别事件保持原有放行行为；只有纯 VM_START 集合不由事件泵恢复。
              resumeSet = true;
            }
          }
        }
        for (Map<String, Object> item : toEmit) emit(item);
        if (vmGone) {
          try { set.resume(); } catch (Exception ignored) { }
          return;
        }
        if (!keepSuspended && resumeSet) {
          try { set.resume(); } catch (Exception ignored) { }
        }
      }
    } catch (Exception error) {
      if (!closing && !vmClosed) {
        state = "exited";
        boolean emitNow;
        synchronized (this) {
          emitNow = !exitedEmitted;
          exitedEmitted = true;
          currentThread = null;
        }
        if (emitNow) {
          Map<String, Object> exited = simpleEvent("exited");
          exited.put("error", errorMessage(error));
          emit(exited);
        }
      }
    }
  }

  private static Map<String, Object> simpleEvent(String kind) {
    Map<String, Object> map = new LinkedHashMap<>();
    map.put("kind", kind);
    return map;
  }

  private synchronized void clearAllStepRequests() {
    if (vm == null) return;
    for (StepRequest step : new ArrayList<>(vm.eventRequestManager().stepRequests())) {
      try { vm.eventRequestManager().deleteEventRequest(step); } catch (Exception ignored) { }
    }
  }

  private synchronized void prepareBreakpoints(ClassPrepareEvent event, List<Map<String, Object>> failedEvents) {
    if (vm == null) return;
    for (Map.Entry<Integer, PendingBreakpoint> entry : new ArrayList<>(pending.entrySet())) {
      PendingBreakpoint point = entry.getValue();
      if (!point.className.equals(event.referenceType().name())) continue;
      try {
        createBreakpoint(entry.getKey(), point.className, point.line, event.referenceType());
      } catch (Exception error) {
        Map<String, Object> failed = simpleEvent("breakpointFailed");
        failed.put("id", entry.getKey());
        failed.put("className", point.className);
        failed.put("line", point.line);
        failed.put("error", errorMessage(error));
        failedEvents.add(failed);
      } finally {
        try { vm.eventRequestManager().deleteEventRequest(point.prepare); } catch (Exception ignored) { }
        pending.remove(entry.getKey());
      }
    }
  }

  private Map<String, Object> addBreakpoint(Map<String, Object> request) throws Exception {
    String className = strField(request, "className");
    int line = Json.integer(request.get("line"));
    if (className == null || className.length() == 0 || className.length() > 256
        || !className.matches("[A-Za-z_$][A-Za-z0-9_$]*(\\.[A-Za-z_$][A-Za-z0-9_$]*)*")) {
      throw new Exception("断点需要合法的 Java 二进制类名（不超过 256 字符）");
    }
    if (line < 1) throw new Exception("断点行号必须是正整数");
    if (breakpoints.size() + pending.size() >= MAX_BREAKPOINTS) {
      throw new Exception("断点数不能超过 " + MAX_BREAKPOINTS + " 个");
    }
    int id = nextBreakpoint++;
    if (nextBreakpoint < 0) nextBreakpoint = 1;
    List<ReferenceType> classes = vm.classesByName(className);
    if (classes.isEmpty()) {
      ClassPrepareRequest prepare = vm.eventRequestManager().createClassPrepareRequest();
      prepare.addClassFilter(className);
      prepare.setSuspendPolicy(EventRequest.SUSPEND_ALL);
      prepare.enable();
      pending.put(id, new PendingBreakpoint(className, line, prepare));
    } else {
      createBreakpoint(id, className, line, classes.get(0));
    }
    Map<String, Object> result = new LinkedHashMap<>();
    result.put("id", id);
    result.put("className", className);
    result.put("line", line);
    result.put("pending", breakpoints.get(id) == null);
    return result;
  }

  private synchronized void createBreakpoint(int id, String className, int line, ReferenceType type) throws Exception {
    List<Location> locations = type.locationsOfLine(line);
    if (locations.isEmpty()) {
      throw new Exception("类 " + className + " 没有行 " + line + " 的可执行位置（请确认以 -g 编译且行号可执行）");
    }
    BreakpointRequest request = vm.eventRequestManager().createBreakpointRequest(locations.get(0));
    request.setSuspendPolicy(EventRequest.SUSPEND_ALL);
    request.enable();
    breakpoints.put(id, request);
  }

  private synchronized List<Object> breakpointList() {
    List<Object> result = new ArrayList<>();
    for (Map.Entry<Integer, BreakpointRequest> entry : breakpoints.entrySet()) {
      result.add(breakpointValue(entry.getKey(), entry.getValue().location()));
    }
    for (Map.Entry<Integer, PendingBreakpoint> entry : pending.entrySet()) {
      Map<String, Object> value = new LinkedHashMap<>();
      value.put("id", entry.getKey());
      value.put("className", entry.getValue().className);
      value.put("line", entry.getValue().line);
      value.put("pending", true);
      result.add(value);
    }
    return result;
  }

  private static Map<String, Object> breakpointValue(int id, Location location) {
    Map<String, Object> value = new LinkedHashMap<>();
    value.put("id", id);
    value.put("className", location.declaringType().name());
    value.put("line", location.lineNumber());
    value.put("pending", false);
    return value;
  }

  private synchronized List<Object> deleteBreakpoint(Map<String, Object> request) throws Exception {
    int id = Json.integer(request.get("id"));
    BreakpointRequest point = breakpoints.remove(id);
    if (point != null) vm.eventRequestManager().deleteEventRequest(point);
    PendingBreakpoint removed = pending.remove(id);
    if (removed != null) vm.eventRequestManager().deleteEventRequest(removed.prepare);
    if (point == null && removed == null) throw new Exception("断点编号不存在");
    return breakpointList();
  }

  private void resume(int stepDepth) throws Exception {
    if (!"ready".equals(state) && !"stopped".equals(state)) {
      throw new Exception("目标当前不在可恢复状态（当前 " + state + "）");
    }
    if (stepDepth != 0 && (!"stopped".equals(state) || currentThread == null)) {
      throw new Exception("只有停住时才能步进");
    }
    startEventLoop();
    synchronized (this) {
      if (stepDepth != 0) {
        clearAllStepRequests();
        StepRequest step = vm.eventRequestManager().createStepRequest(currentThread, StepRequest.STEP_LINE, stepDepth);
        try {
          step.setSuspendPolicy(EventRequest.SUSPEND_ALL);
          step.addCountFilter(1);
          step.enable();
        } catch (Exception error) {
          try { vm.eventRequestManager().deleteEventRequest(step); } catch (Exception ignored) { }
          throw error;
        }
      }
      vm.resume();
      state = "running";
      currentThread = null;
    }
  }

  private synchronized List<Object> backtrace() throws Exception {
    requireStopped();
    int count;
    try {
      count = currentThread.frameCount();
    } catch (Exception error) {
      throw new Exception("当前线程栈不可读（线程可能已恢复或退出）");
    }
    int limit = Math.max(0, Math.min(count, MAX_STACK));
    List<StackFrame> frames = limit == 0 ? Collections.<StackFrame>emptyList() : currentThread.frames(0, limit);
    List<Object> result = new ArrayList<>();
    int index = 0;
    for (StackFrame frame : frames) {
      if (index >= MAX_STACK) break;
      Map<String, Object> value = safeLocation(frame.location());
      value.put("index", index++);
      result.add(value);
    }
    return result;
  }

  private synchronized Map<String, Object> locals() throws Exception {
    StackFrame frame = requireStopped();
    List<LocalVariable> variables;
    try {
      variables = new ArrayList<>(frame.visibleVariables());
    } catch (AbsentInformationException error) {
      throw new Exception("目标没有局部变量调试信息，请先用 -g 编译");
    }
    variables.sort(Comparator.comparing(LocalVariable::name));
    Map<String, Object> result = new LinkedHashMap<>();
    Budget budget = new Budget();
    int count = 0;
    for (LocalVariable variable : variables) {
      if (count >= MAX_LOCALS || budget.nodes <= 0 || budget.chars <= 0) break;
      String name;
      try { name = variable.name(); } catch (Exception ignored) { continue; }
      if (name == null || name.startsWith("_") || name.length() > 256) continue;
      Value value;
      try { value = frame.getValue(variable); } catch (Exception ignored) { continue; }
      result.put(name, safeValue(value, 0, budget));
      count++;
    }
    return result;
  }

  private Map<String, Object> print(String expression) throws Exception {
    if (expression == null || expression.isEmpty() || expression.length() > MAX_EXPRESSION) {
      throw new Exception("表达式不能为空且不能超过 " + MAX_EXPRESSION + " 字符");
    }
    if (expression.indexOf('\0') >= 0) throw new Exception("表达式不能包含 NUL 字符");
    StackFrame frame;
    synchronized (this) {
      frame = requireStopped();
    }
    String[] parts = expression.split("\\.", -1);
    Value value = null;
    for (int index = 0; index < parts.length; index++) {
      String part = parts[index];
      value = index == 0 ? rootValue(frame, part) : childValue(value, part);
    }
    return safeValue(value, 0, new Budget());
  }

  private Value rootValue(StackFrame frame, String part) throws Exception {
    if (part.equals("this")) {
      ObjectReference self = frame.thisObject();
      if (self == null) throw new Exception("当前帧是静态方法，没有 this");
      return self;
    }
    PathPart path = PathPart.parse(part);
    try {
      LocalVariable variable = frame.visibleVariableByName(path.name);
      if (variable == null) throw new Exception("找不到局部变量 " + path.name);
      Value value = frame.getValue(variable);
      if (!path.index.isEmpty()) value = indexArray(value, path.index);
      return value;
    } catch (AbsentInformationException error) {
      throw new Exception("目标没有局部变量调试信息，请先用 -g 编译");
    }
  }

  private Value childValue(Value parent, String part) throws Exception {
    PathPart path = PathPart.parse(part);
    if (!(parent instanceof ObjectReference)) throw new Exception("字段或下标的父值不是对象");
    Value value = parent;
    if (!path.name.isEmpty()) {
      ObjectReference object = (ObjectReference) parent;
      Field field = null;
      ReferenceType refType = object.referenceType();
      for (ClassType type = refType instanceof ClassType ? (ClassType) refType : null; type != null && field == null; type = type.superclass()) {
        field = type.fieldByName(path.name);
      }
      if (field == null) throw new Exception("找不到数据字段 " + path.name);
      value = object.getValue(field);
    }
    if (!path.index.isEmpty()) value = indexArray(value, path.index);
    return value;
  }

  private static Value indexArray(Value value, String indexText) throws Exception {
    if (!(value instanceof ArrayReference)) throw new Exception("下标只允许数组");
    ArrayReference array = (ArrayReference) value;
    if (!indexText.matches("[0-9]{1,10}")) throw new Exception("数组下标必须是非负整数");
    long index = Long.parseLong(indexText);
    if (index < 0 || index >= array.length()) throw new Exception("数组下标越界");
    return array.getValue((int) index);
  }

  private static final class Budget {
    int nodes = 800;
    int chars = 24000;
    boolean takeNode() {
      if (nodes <= 0 || chars <= 0) return false;
      nodes--;
      return true;
    }
  }

  private static Map<String, Object> safeValue(Value value, int depth, Budget budget) {
    Map<String, Object> result = new LinkedHashMap<>();
    if (value == null) {
      result.put("type", "null");
      result.put("value", null);
      return result;
    }
    String typeName = safeTypeName(value);
    result.put("type", typeName);
    if (value instanceof BooleanValue) {
      result.put("value", ((BooleanValue) value).value());
      budget.chars -= 8;
    } else if (value instanceof ByteValue) {
      result.put("value", ((ByteValue) value).value());
      budget.chars -= 8;
    } else if (value instanceof CharValue) {
      result.put("value", String.valueOf(((CharValue) value).value()));
      budget.chars -= 8;
    } else if (value instanceof ShortValue) {
      result.put("value", ((ShortValue) value).value());
      budget.chars -= 8;
    } else if (value instanceof IntegerValue) {
      result.put("value", ((IntegerValue) value).value());
      budget.chars -= 16;
    } else if (value instanceof LongValue) {
      result.put("value", Long.toString(((LongValue) value).value()));
      budget.chars -= 24;
    } else if (value instanceof FloatValue) {
      result.put("value", Float.toString(((FloatValue) value).value()));
      budget.chars -= 16;
    } else if (value instanceof DoubleValue) {
      result.put("value", Double.toString(((DoubleValue) value).value()));
      budget.chars -= 24;
    } else if (value instanceof StringReference) {
      int limit = Math.max(0, Math.min(MAX_TEXT, budget.chars));
      int consumed = putBoundedString(result, (StringReference) value, limit);
      budget.chars -= consumed;
    } else if (value instanceof ArrayReference) {
      ArrayReference array = (ArrayReference) value;
      int length;
      try { length = array.length(); } catch (Exception ignored) { length = 0; }
      result.put("length", length);
      List<Object> items = new ArrayList<>();
      if (depth < MAX_DEPTH && budget.takeNode()) {
        int cap = Math.min(length, MAX_ITEMS);
        for (int index = 0; index < cap; index++) {
          if (budget.nodes <= 0 || budget.chars <= 0) break;
          try {
            items.add(safeValue(array.getValue(index), depth + 1, budget));
          } catch (Exception ignored) {
            break;
          }
        }
      }
      result.put("items", items);
      result.put("truncated", length > items.size());
    } else if (value instanceof ObjectReference) {
      ObjectReference object = (ObjectReference) value;
      long id;
      try { id = object.uniqueID(); } catch (Exception ignored) { id = -1; }
      budget.chars -= 64;
      result.put("summary", "<" + typeName + " id=" + id + ">");
    } else {
      result.put("summary", "<" + typeName + ">");
    }
    return result;
  }

  /**
   * 有界读取 Java String 前 limit 个 UTF-16 码元并返回完整字符长度（不调用目标 String 的任何方法，也不整串拉取）。
   * JDK 紧凑字符串字段：byte[] value + byte coder（0=LATIN1 每字符 1 字节，1=UTF16 每字符 2 字节）。
   * 数组用 ArrayReference.length()（小包）+ ArrayReference.getValues(0, 有界字节数)（单次 JDWP 帧 ≤ 32KB，远低于 relay 64KB 帧上限），
   * 这样 250KB 甚至更大字符串在 locals/print 中只拉取前缀字节，既守内存预算也不会产生超大 JDI 帧触发转发器断流。
   * 字段结构不符或读取失败时不回退无界拉取，直接返回 string unavailable；截断若切在高代理则回退一码元。
   */
  private static int putBoundedString(Map<String, Object> result, StringReference sref, int limit) {
    try {
      if (sref == null || limit < 0) return putStringUnavailable(result);
      Field valueField = findFieldInHierarchy(sref.referenceType(), "value");
      Field coderField = findFieldInHierarchy(sref.referenceType(), "coder");
      if (valueField == null || coderField == null) return putStringUnavailable(result);
      Value rawVal = sref.getValue(valueField);
      Value coderVal = sref.getValue(coderField);
      if (!(rawVal instanceof ArrayReference) || !(coderVal instanceof ByteValue)) return putStringUnavailable(result);
      ArrayReference bytes = (ArrayReference) rawVal;
      int arrLen = bytes.length();
      int coder = ((ByteValue) coderVal).value() & 0xff;
      if (arrLen < 0 || (coder != 0 && coder != 1)) return putStringUnavailable(result);

      long totalLong = coder == 0 ? (long) arrLen : (long) arrLen / 2L;
      int totalChars = (int) Math.min(Integer.MAX_VALUE, totalLong);
      int wantBytes = (int) Math.min((long) arrLen, Math.min(32768L, Math.max(16L, (long) limit * 2L + 8L)));
      List<Value> got = wantBytes > 0 ? bytes.getValues(0, wantBytes) : new ArrayList<>();
      int availableBytes = got == null ? 0 : Math.min(wantBytes, got.size());
      for (int i = 0; i < availableBytes; i++) {
        if (!(got.get(i) instanceof ByteValue)) return putStringUnavailable(result);
      }
      int outLen = (int) Math.min((long) limit, coder == 0 ? (long) availableBytes : (long) availableBytes / 2L);
      char[] chars = new char[outLen];
      if (coder == 0) {
        for (int i = 0; i < outLen; i++) chars[i] = (char) (((ByteValue) got.get(i)).value() & 0xff);
      } else {
        boolean bigEndian = java.nio.ByteOrder.nativeOrder() == java.nio.ByteOrder.BIG_ENDIAN;
        for (int i = 0; i < outLen; i++) {
          int b0 = ((ByteValue) got.get(i * 2)).value() & 0xff;
          int b1 = ((ByteValue) got.get(i * 2 + 1)).value() & 0xff;
          chars[i] = (char) (bigEndian ? ((b0 << 8) | b1) : ((b1 << 8) | b0));
        }
      }
      if (totalChars > limit && outLen > 0 && Character.isHighSurrogate(chars[outLen - 1])) {
        outLen--;
      }
      result.put("value", new String(chars, 0, outLen));
      result.put("truncated", totalChars > limit);
      result.put("length", totalChars);
      return outLen;
    } catch (Throwable ignored) {
      return putStringUnavailable(result);
    }
  }

  private static int putStringUnavailable(Map<String, Object> result) {
    result.put("value", UNAVAILABLE_STRING);
    result.put("truncated", false);
    result.put("length", 0);
    return 0;
  }

  private static String safeTypeName(Value value) {
    try {
      String name = value.type().name();
      if (name == null || name.isEmpty()) return "java.lang.Object";
      return name.length() > 128 ? name.substring(0, 128) : name;
    } catch (Exception ignored) {
      return "java.lang.Object";
    }
  }

  private List<Object> threads() {
    List<Object> result = new ArrayList<>();
    if (vm == null) return result;
    List<ThreadReference> all;
    try {
      all = vm.allThreads();
    } catch (Exception ignored) {
      return result;
    }
    for (int i = 0; i < all.size() && result.size() < MAX_THREADS; i++) {
      ThreadReference thread = all.get(i);
      try {
        Map<String, Object> value = new LinkedHashMap<>();
        value.put("id", thread.uniqueID());
        String name = thread.name();
        value.put("name", name != null && name.length() > 256 ? name.substring(0, 256) : name);
        value.put("status", thread.status());
        value.put("suspended", thread.isSuspended());
        result.add(value);
      } catch (Exception ignored) {
        // 退出中的线程跳过
      }
    }
    return result;
  }

  private Map<String, Object> stateSnapshot() {
    synchronized (this) {
      return state();
    }
  }

  private Map<String, Object> state() {
    Map<String, Object> result = new LinkedHashMap<>();
    result.put("state", state);
    result.put("breakpoints", breakpointList());
    try {
      result.put("location", currentThread == null ? null : safeLocation(currentThread.frame(0).location()));
    } catch (Exception ignored) {
      result.put("location", null);
    }
    return result;
  }

  private static Map<String, Object> safeLocation(Location location) {
    Map<String, Object> result = new LinkedHashMap<>();
    try {
      result.put("className", location.declaringType().name());
    } catch (Exception ignored) {
      result.put("className", null);
    }
    try {
      result.put("method", location.method().name());
    } catch (Exception ignored) {
      result.put("method", null);
    }
    try {
      result.put("line", location.lineNumber());
    } catch (Exception ignored) {
      result.put("line", -1);
    }
    try {
      result.put("source", location.sourceName());
    } catch (Exception ignored) {
      result.put("source", null);
    }
    return result;
  }

  private StackFrame requireStopped() throws Exception {
    if (!state.equals("stopped") || currentThread == null) throw new Exception("只有停住时才能读取帧");
    return currentThread.frame(0);
  }

  private static String strField(Map<String, Object> request, String key) throws Exception {
    Object value = request.get(key);
    if (!(value instanceof String)) throw new Exception(key + " 需要字符串");
    return (String) value;
  }

  private static Map<String, Object> resultReply(Map<String, Object> request, Object value) {
    Map<String, Object> reply = new LinkedHashMap<>();
    reply.put("kind", "result");
    reply.put("id", request.get("requestId"));
    reply.put("ok", true);
    reply.put("result", value);
    return reply;
  }

  private void closeVmBounded(long maxMs) {
    Thread closer = new Thread(this::closeVmQuietly, "zcode-jdi-close-vm");
    closer.setDaemon(true);
    closer.start();
    try {
      closer.join(maxMs);
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
    }
  }

  private void closeVmQuietly() {
    // 先关对外门岗监听（不再接受任何新 TCP 连接），但保留已建立连接直到 vm.exit(137) 发出。
    closeFrontListener();
    VirtualMachine current;
    Socket gate;
    Socket pipe;
    ListeningConnector ic;
    Map<String, Connector.Argument> icArgs;
    synchronized (this) {
      if (vmClosed) return;
      vmClosed = true;
      closing = true;
      current = vm;
      vm = null;
      currentThread = null;
      gate = gateSocket;
      pipe = jdiPipeSocket;
      gateSocket = null;
      jdiPipeSocket = null;
      ic = internalConnector;
      icArgs = internalListenArguments;
      internalConnector = null;
    }
    if (current != null) {
      try { current.exit(137); } catch (Exception ignored) { }
      try { Thread.sleep(120); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
      try { current.dispose(); } catch (Exception ignored) { }
    }
    closeQuiet(gate);
    closeQuiet(pipe);
    if (ic != null && icArgs != null) {
      try { ic.stopListening(icArgs); } catch (Exception ignored) { }
    }
  }

  private static final class PendingBreakpoint {
    final String className;
    final int line;
    final ClassPrepareRequest prepare;
    PendingBreakpoint(String className, int line, ClassPrepareRequest prepare) {
      this.className = className;
      this.line = line;
      this.prepare = prepare;
    }
  }

  private static final class PathPart {
    final String name;
    final String index;
    PathPart(String name, String index) { this.name = name; this.index = index; }

    static PathPart parse(String text) throws Exception {
      if (text == null || text.isEmpty() || text.startsWith("_") || text.length() > 256) {
        throw new Exception("只允许局部变量、字段和非负整数数组下标");
      }
      for (int i = 0; i < text.length(); i++) {
        char c = text.charAt(i);
        if (c <= 0x20 || c == '(' || c == ')' || c == '=' || c == ';' || c == '+' || c == '-') {
          throw new Exception("表达式含不允许的字符");
        }
      }
      int open = text.indexOf('[');
      if (open < 0) {
        if (!text.matches("[A-Za-z$][A-Za-z0-9$]*")) throw new Exception("非法变量或字段名");
        return new PathPart(text, "");
      }
      if (!text.endsWith("]") || text.indexOf('[', open + 1) >= 0 || text.indexOf(']') != text.length() - 1) {
        throw new Exception("非法数组下标（每段只支持单个 [整数]）");
      }
      String name = text.substring(0, open);
      if (!name.isEmpty() && !name.matches("[A-Za-z$][A-Za-z0-9$]*")) throw new Exception("非法字段名");
      return new PathPart(name, text.substring(open + 1, text.length() - 1));
    }
  }

  /** 仅实现协议需要的小型 JSON 编解码；输出转义所有非 ASCII 与代理项，纯 ASCII 输出永远可编码。 */
  private static final class Json {
    static Object parse(String text) {
      if (text == null) throw new IllegalArgumentException("JSON 为空");
      Parser parser = new Parser(text);
      Object value = parser.value(0);
      parser.whitespace();
      if (parser.at != text.length()) throw new IllegalArgumentException("JSON 末尾有多余内容");
      return value;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> object(Object value) {
      if (!(value instanceof Map)) throw new IllegalArgumentException("JSON 顶层必须是对象");
      return (Map<String, Object>) value;
    }

    static int integer(Object value) throws Exception {
      if (!(value instanceof Number)) throw new Exception("需要整数");
      double number = ((Number) value).doubleValue();
      if (!Double.isFinite(number) || number != Math.rint(number)
          || number < Integer.MIN_VALUE || number > Integer.MAX_VALUE) {
        throw new Exception("整数超出 32 位范围或不是整数");
      }
      return (int) number;
    }

    static String write(Object value) {
      StringBuilder out = new StringBuilder();
      writeValue(out, value, 0);
      return out.toString();
    }

    private static void writeValue(StringBuilder out, Object value, int depth) {
      if (depth > 64) {
        writeString(out, "<max-depth>");
        return;
      }
      if (value == null) out.append("null");
      else if (value instanceof String) writeString(out, (String) value);
      else if (value instanceof Boolean || value instanceof Byte || value instanceof Short || value instanceof Integer || value instanceof Long) {
        out.append(value.toString());
      } else if (value instanceof Float || value instanceof Double) {
        double d = ((Number) value).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d)) writeString(out, Double.toString(d));
        else out.append(Double.toString(d));
      } else if (value instanceof Map) {
        out.append('{');
        boolean first = true;
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
          if (!first) out.append(',');
          first = false;
          writeString(out, String.valueOf(entry.getKey()));
          out.append(':');
          writeValue(out, entry.getValue(), depth + 1);
        }
        out.append('}');
      } else if (value instanceof Iterable) {
        out.append('[');
        boolean first = true;
        for (Object item : (Iterable<?>) value) {
          if (!first) out.append(',');
          first = false;
          writeValue(out, item, depth + 1);
        }
        out.append(']');
      } else writeString(out, String.valueOf(value));
    }

    private static void writeString(StringBuilder out, String value) {
      out.append('"');
      for (int index = 0; index < value.length(); index++) {
        char c = value.charAt(index);
        switch (c) {
          case '"': out.append("\\\""); break;
          case '\\': out.append("\\\\"); break;
          case '\n': out.append("\\n"); break;
          case '\r': out.append("\\r"); break;
          case '\t': out.append("\\t"); break;
          case '\b': out.append("\\b"); break;
          case '\f': out.append("\\f"); break;
          default:
            if (c < 0x20 || c > 0x7e) {
              out.append("\\u");
              for (int shift = 12; shift >= 0; shift -= 4) {
                out.append(Character.forDigit((c >> shift) & 0xf, 16));
              }
            } else {
              out.append(c);
            }
        }
      }
      out.append('"');
    }

    private static final class Parser {
      final String text;
      int at;
      Parser(String text) { this.text = text; }

      void whitespace() {
        while (at < text.length()) {
          char c = text.charAt(at);
          if (c == ' ' || c == '\t' || c == '\n' || c == '\r') at++;
          else break;
        }
      }

      Object value(int depth) {
        if (depth > MAX_JSON_DEPTH) throw new IllegalArgumentException("JSON 嵌套深度超过 " + MAX_JSON_DEPTH);
        whitespace();
        if (at >= text.length()) throw new IllegalArgumentException("JSON 不完整");
        char c = text.charAt(at);
        if (c == '{') return objectValue(depth + 1);
        if (c == '[') return arrayValue(depth + 1);
        if (c == '"') return stringValue();
        if (text.startsWith("true", at)) { at += 4; return Boolean.TRUE; }
        if (text.startsWith("false", at)) { at += 5; return Boolean.FALSE; }
        if (text.startsWith("null", at)) { at += 4; return null; }
        return numberValue();
      }

      Map<String, Object> objectValue(int depth) {
        Map<String, Object> result = new LinkedHashMap<>();
        at++;
        whitespace();
        if (at >= text.length()) throw new IllegalArgumentException("JSON 对象未闭合");
        if (text.charAt(at) == '}') { at++; return result; }
        while (true) {
          whitespace();
          if (at >= text.length() || text.charAt(at) != '"') throw new IllegalArgumentException("JSON 对象键必须是字符串");
          String key = stringValue();
          whitespace();
          if (at >= text.length() || text.charAt(at++) != ':') throw new IllegalArgumentException("JSON 对象缺少冒号");
          if (result.containsKey(key)) throw new IllegalArgumentException("JSON 对象含重复键");
          result.put(key, value(depth));
          whitespace();
          if (at >= text.length()) throw new IllegalArgumentException("JSON 对象未闭合");
          char separator = text.charAt(at++);
          if (separator == '}') return result;
          if (separator != ',') throw new IllegalArgumentException("JSON 对象缺少逗号");
        }
      }

      List<Object> arrayValue(int depth) {
        List<Object> result = new ArrayList<>();
        at++;
        whitespace();
        if (at >= text.length()) throw new IllegalArgumentException("JSON 数组未闭合");
        if (text.charAt(at) == ']') { at++; return result; }
        while (true) {
          result.add(value(depth));
          whitespace();
          if (at >= text.length()) throw new IllegalArgumentException("JSON 数组未闭合");
          char separator = text.charAt(at++);
          if (separator == ']') return result;
          if (separator != ',') throw new IllegalArgumentException("JSON 数组缺少逗号");
        }
      }

      String stringValue() {
        if (at >= text.length() || text.charAt(at++) != '"') throw new IllegalArgumentException("JSON 需要字符串");
        StringBuilder result = new StringBuilder();
        while (at < text.length()) {
          char c = text.charAt(at++);
          if (c == '"') return result.toString();
          if (c < 0x20) throw new IllegalArgumentException("JSON 字符串含未转义控制字符");
          if (c == '\\') {
            if (at >= text.length()) throw new IllegalArgumentException("JSON 转义不完整");
            char escaped = text.charAt(at++);
            switch (escaped) {
              case '"': result.append('"'); break;
              case '\\': result.append('\\'); break;
              case '/': result.append('/'); break;
              case 'b': result.append('\b'); break;
              case 'f': result.append('\f'); break;
              case 'n': result.append('\n'); break;
              case 'r': result.append('\r'); break;
              case 't': result.append('\t'); break;
              case 'u': {
                if (at + 4 > text.length()) throw new IllegalArgumentException("JSON \\u 转义不完整");
                String hex = text.substring(at, at + 4);
                for (int i = 0; i < 4; i++) {
                  if (Character.digit(hex.charAt(i), 16) < 0) throw new IllegalArgumentException("非法 JSON \\u 转义");
                }
                result.append((char) Integer.parseInt(hex, 16));
                at += 4;
                break;
              }
              default: throw new IllegalArgumentException("非法 JSON 转义");
            }
          } else result.append(c);
        }
        throw new IllegalArgumentException("JSON 字符串未结束");
      }

      Number numberValue() {
        int start = at;
        if (at < text.length() && text.charAt(at) == '-') at++;
        int intStart = at;
        while (at < text.length() && text.charAt(at) >= '0' && text.charAt(at) <= '9') at++;
        if (at == intStart) throw new IllegalArgumentException("JSON 数字格式不对");
        boolean isDecimal = false;
        if (at < text.length() && text.charAt(at) == '.') {
          isDecimal = true;
          at++;
          int fracStart = at;
          while (at < text.length() && text.charAt(at) >= '0' && text.charAt(at) <= '9') at++;
          if (at == fracStart) throw new IllegalArgumentException("JSON 小数格式不对");
        }
        if (at < text.length() && (text.charAt(at) == 'e' || text.charAt(at) == 'E')) {
          isDecimal = true;
          at++;
          if (at < text.length() && (text.charAt(at) == '+' || text.charAt(at) == '-')) at++;
          int expStart = at;
          while (at < text.length() && text.charAt(at) >= '0' && text.charAt(at) <= '9') at++;
          if (at == expStart) throw new IllegalArgumentException("JSON 指数格式不对");
        }
        String number = text.substring(start, at);
        try {
          if (isDecimal) return Double.parseDouble(number);
          try {
            return Long.parseLong(number);
          } catch (NumberFormatException longOverflow) {
            // 超出 Long 的整数仍先让 JSON 整体解析出来（保住 requestId 关联），由具体字段的范围校验给出整数越界错误。
            return Double.parseDouble(number);
          }
        } catch (NumberFormatException error) {
          throw new IllegalArgumentException("JSON 数字超出可解析范围");
        }
      }
    }
  }
}
