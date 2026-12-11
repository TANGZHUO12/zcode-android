# 80 并发：线程、锁、队列、asyncio（3.13 换上来之后专门修过这一块）、并发执行器。

section("并发")


@check("线程：启动、join、共享计数加锁、返回值")
def concurrency_threads():
    counter = {"n": 0}
    lock = threading.Lock()
    results = []

    def worker(index):
        for _ in range(1000):
            with lock:
                counter["n"] += 1
        results.append(index)
    threads = [threading.Thread(target=worker, args=(index,)) for index in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
        eq(thread.is_alive(), False)
    eq(counter["n"], 4000)
    eq(sorted(results), [0, 1, 2, 3])
    eq(threading.active_count() >= 1, True)
    ok(threading.current_thread().name, "当前线程要有名字（App 起的进程里不叫 MainThread，别做假设）")
    local = threading.local()
    local.value = "主线程"
    seen = []
    def reader():
        seen.append(getattr(local, "value", "没有"))
    thread = threading.Thread(target=reader)
    thread.start()
    thread.join()
    eq(seen, ["没有"])                                          # 线程本地变量各线程一份


@check("队列、事件、条件变量、信号量")
def concurrency_queue():
    items = queue.Queue(maxsize=2)
    items.put(1)
    eq(items.qsize(), 1)
    eq(items.get(timeout=1), 1)
    raises(queue.Empty, lambda: items.get_nowait())
    lifo = queue.LifoQueue()
    lifo.put(1)
    lifo.put(2)
    eq(lifo.get(), 2)
    priority = queue.PriorityQueue()
    priority.put((2, "b"))
    priority.put((1, "a"))
    eq(priority.get()[1], "a")
    event = threading.Event()
    seen = []
    def waiter():
        event.wait(timeout=5)
        seen.append("woke")
    thread = threading.Thread(target=waiter)
    thread.start()
    event.set()
    thread.join(timeout=5)
    eq(seen, ["woke"])
    condition = threading.Condition()
    with condition:
        condition.notify_all()
    semaphore = threading.Semaphore(1)
    with semaphore:
        eq(semaphore._value, 0)                                 # noqa: SLF001  内部计数，确认真拿到了
    eq(semaphore.acquire(blocking=False), True)
    semaphore.release()


@check("asyncio：任务、收集、超时、回环服务、同步原语、线程桥")
def concurrency_asyncio():
    async def work(n):
        await asyncio.sleep(0)
        return n * n
    async def main():
        async with asyncio.TaskGroup() as group:                # 3.11 起
            tasks = [group.create_task(work(i)) for i in range(4)]
        eq([task.result() for task in tasks], [0, 1, 4, 9])
        eq(asyncio.current_task() is not None, True)             # 3.13 换上来之后这条修过
        eq(await asyncio.gather(work(1), work(2)), [1, 4])
        try:
            async with asyncio.timeout(0.05):
                await asyncio.sleep(5)
            timed_out = False
        except TimeoutError:
            timed_out = True
        eq(timed_out, True)
        try:
            await asyncio.wait_for(asyncio.sleep(5), 0.05)
            waited = False
        except TimeoutError:
            waited = True
        eq(waited, True)
        eq(await asyncio.shield(work(3)), 9)
        async with asyncio.Lock():
            pass
        return True
    eq(asyncio.run(main()), True)

    async def echo(reader, writer):
        writer.write(b"echo:" + await reader.readline())
        await writer.drain()
        writer.close()
    async def loopback():
        server = await asyncio.start_server(echo, "127.0.0.1", 0)
        async with server:
            reader, writer = await asyncio.open_connection("127.0.0.1", server.sockets[0].getsockname()[1])
            writer.write("你好\n".encode())
            await writer.drain()
            line = await reader.readline()
            writer.close()
            await writer.wait_closed()
            return line
    eq(asyncio.run(loopback()), "echo:你好\n".encode())

    async def via_thread():
        return await asyncio.to_thread(lambda: "从线程回来")
    eq(asyncio.run(via_thread()), "从线程回来")

    async def as_completed_check():
        got = []
        for item in asyncio.as_completed([work(2), work(3)]):
            got.append(await item)
        return sorted(got)
    eq(asyncio.run(as_completed_check()), [4, 9])
    pending_coroutine = work(1)
    eq(asyncio.iscoroutine(pending_coroutine), True)
    pending_coroutine.close()                                    # 验完就关掉，免得「从没被 await」的警告


@check("并发执行器")
def concurrency_executor():
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(pow, 2, n) for n in range(4)]
        eq([future.result(timeout=5) for future in futures], [1, 2, 4, 8])
        eq(sorted(pool.map(lambda n: n + 1, [1, 2, 3])), [2, 3, 4])
        completed, pending = concurrent.futures.wait(futures, timeout=5)
        eq((len(completed), len(pending)), (4, 0))
    # 起进程被护栏拦着（见护栏体检）：设备上报错才是对的，报不出来才要人看。电脑上直接跑没有护栏，这条跳过。
    if not ON_DEVICE:
        raise Skip("线程池和映射都验过了；进程池这条只在设备上跑（电脑上直接跑没有护栏）")
    try:
        with concurrent.futures.ProcessPoolExecutor(max_workers=1) as pool:
            pool.submit(abs, -1).result(timeout=5)
            raised = None
    except BaseException as error:  # noqa
        raised = error
    # 两种都算对：护栏拦着（PermissionError），或者这个 Python 根本没有信号量支持（NotImplementedError）。
    ok(isinstance(raised, (PermissionError, NotImplementedError)), f"ProcessPoolExecutor 居然能用：{raised!r}")
    print(f"      进程池：{type(raised).__name__}（这个构建起不了进程池，正好）")
