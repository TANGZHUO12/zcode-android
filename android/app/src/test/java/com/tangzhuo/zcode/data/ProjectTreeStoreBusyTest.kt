package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.rpc.RPC_FRAME_HEADER_SIZE
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcCodec
import com.tangzhuo.zcode.rpc.RpcTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 项目管理页的「忙」状态（1.7.3 修的 bug）：一次写操作做完之后，页面必须回到可操作的状态。
 * 1.7.3 之前 `mutate` 收尾时给忙的计数减一，可重读树成功后整个状态已经是新的（计数表是空的），于是留下一个值为 0 的键，
 * 界面只看键在不在，做完一次移除 / 改名 / 置顶之后按钮就一直是灰的，直到刷新或离开重进。
 * 假的传输层照 `ZCodeServicesProjectArgsTest` 的做法，按方法名自动应答（这里只走成功路径：失败路径上有 `android.util.Log`，
 * JVM 单测里没有打桩）。
 */
class ProjectTreeStoreBusyTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After
    fun tearDown() {
        scope.cancel()
    }

    /** 按方法名自动应答的传输层：每个调用都回成功。 */
    private class AutoTransport : RpcTransport {
        private var listener: RpcTransport.Listener? = null
        val calls = ArrayList<String>()

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
        }

        override fun send(bytes: ByteArray) {
            val decoded = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            val header = decoded[0] as List<*>
            if (header[0] != RpcClient.REQUEST_PROMISE) return
            val id = header[1] as Int
            val method = header[3] as String
            calls += method
            val body: Any? = if (method == "deleteProject") null else JsonObject(emptyMap())
            listener!!.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, id)) + RpcCodec.encode(body))
        }

        override fun close() = Unit

        fun ready() {
            listener!!.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_INITIALIZE, 0)) + RpcCodec.encode(null))
        }
    }

    @Test
    fun `the page is operable again after each project operation`() = runBlocking(Dispatchers.Default) {
        val transport = AutoTransport()
        val client = RpcClient(transport, scope)
        transport.ready()
        val store = ProjectTreeStore()
        var notified = 0
        store.bind(ZCodeServices(client, "4.0.0")) { notified++ }
        store.load()
        assertFalse(store.state.value.changing)

        assertNull(store.removeProjects(listOf("ws-demo")))
        assertFalse("移除之后不该还在忙", store.state.value.changing)

        assertNull(store.rename("ws-demo", "新名字"))
        assertFalse("改名之后不该还在忙", store.state.value.changing)

        assertNull(store.setPinned("ws-demo", true))
        assertFalse("置顶之后不该还在忙", store.state.value.changing)

        assertNull(store.restoreProject("ws-demo"))
        assertFalse("恢复之后不该还在忙", store.state.value.changing)

        assertEquals("忙的计数表应该是空的", emptyMap<String, Int>(), store.state.value.busy)
        assertEquals(
            listOf("readTree", "deleteProject", "readTree", "saveProject", "readTree", "saveProject", "readTree", "restoreProject", "readTree"),
            transport.calls,
        )
        assertEquals("每次做完都要让侧栏重读", 4, notified)
        Unit
    }
}
