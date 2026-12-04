package com.tangzhuo.zcode.rpc

import kotlinx.coroutines.flow.MutableSharedFlow
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

/**
 * 与 ZCode 服务端之间的 WebSocket 传输，按 `packages/rpc/src/protocol.ts` 的 SocketProtocol 分帧：
 *
 * ┌─────────┬────────┬────────┬──────────┐
 * │ 类型(1) │ 序号(4) │ 确认(4) │ 长度(4)   │   多字节数值都是大端
 * └─────────┴────────┴────────┴──────────┘
 *
 * 普通消息类型为 1，载荷就是一条 RPC 消息（serialize(header) + serialize(body)）。
 */
interface RpcTransport {
    /** 收到的完整 RPC 消息。 */
    val incoming: MutableSharedFlow<ByteArray>

    /** 连接结束：参数是失败原因，正常关闭时为 null。只发一次。 */
    val closed: MutableSharedFlow<Throwable?>

    fun send(bytes: ByteArray)

    fun close()
}

class OkHttpRpcTransport(client: OkHttpClient, private val request: Request) : RpcTransport {
    override val incoming = MutableSharedFlow<ByteArray>(extraBufferCapacity = 256)
    override val closed = MutableSharedFlow<Throwable?>(extraBufferCapacity = 1)

    private val http = client.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS) // 连接建立后不设读超时：空闲时没有流量是正常的
        .pingInterval(25, TimeUnit.SECONDS)
        .build()
    private val decoder = FrameDecoder()
    private var socket: WebSocket? = null

    fun connect() {
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                decoder.feed(bytes.toByteArray()).forEach { incoming.tryEmit(it) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                closed.tryEmit(null)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                closed.tryEmit(t)
            }
        })
    }

    override fun send(bytes: ByteArray) {
        val ws = socket ?: throw RpcProtocolException("WebSocket is not connected")
        if (!ws.send(bytes.toByteString())) closed.tryEmit(RpcProtocolException("WebSocket send failed"))
    }

    override fun close() {
        socket?.close(1000, null)
    }

    private class FrameDecoder {
        private val buffer = ByteArrayOutputStream()

        fun feed(chunk: ByteArray): List<ByteArray> {
            buffer.write(chunk)
            val data = buffer.toByteArray()
            val frames = ArrayList<ByteArray>(1)
            var offset = 0
            while (data.size - offset >= HEADER_SIZE) {
                val length = readUInt32(data, offset + 9)
                val total = HEADER_SIZE + length
                if (data.size - offset < total) break
                val type = data[offset].toInt() and 0xFF
                if (type == TYPE_REGULAR) frames.add(data.copyOfRange(offset + HEADER_SIZE, offset + total))
                offset += total
            }
            if (offset > 0) {
                buffer.reset()
                if (offset < data.size) buffer.write(data, offset, data.size - offset)
            }
            return frames
        }

        private fun readUInt32(data: ByteArray, at: Int): Int {
            var value = 0
            for (i in 0 until 4) value = (value shl 8) or (data[at + i].toInt() and 0xFF)
            return value
        }

        companion object {
            const val HEADER_SIZE = 13
            const val TYPE_REGULAR = 1
        }
    }

    companion object {
        fun frame(payload: ByteArray): ByteArray {
            val out = ByteArray(FrameDecoder.HEADER_SIZE + payload.size)
            out[0] = FrameDecoder.TYPE_REGULAR.toByte()
            // 类型(1) + 序号(4) + 确认(4)，序号与确认号在普通消息里都是 0。
            var length = payload.size
            for (i in 12 downTo 9) {
                out[i] = (length and 0xFF).toByte()
                length = length ushr 8
            }
            payload.copyInto(out, FrameDecoder.HEADER_SIZE)
            return out
        }
    }
}
