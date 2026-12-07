package com.tangzhuo.zcode.rpc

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
    /**
     * 收到的每一帧和连接结束，按先后顺序交给 [listener]（在网络的读线程上回调）。
     * 这里只负责「收到了就交出去」，不做缓冲、不丢：怎么排队是 [RpcClient] 的事。
     */
    fun connect(listener: Listener)

    fun send(bytes: ByteArray)

    fun close()

    interface Listener {
        fun onFrame(bytes: ByteArray)

        /** 连接结束：[cause] 是失败原因，正常关闭时为 null。只回调一次，而且是最后一次。 */
        fun onClosed(cause: Throwable?)
    }
}

/**
 * 一条 RPC 消息装进传输帧（类型 1，序号和确认号在普通消息里都是 0）。
 * 客户端发请求和测试造假数据都用它。
 */
fun rpcFrame(payload: ByteArray): ByteArray {
    val out = ByteArray(FRAME_HEADER_SIZE + payload.size)
    out[0] = FRAME_TYPE_REGULAR.toByte()
    var length = payload.size
    for (i in 12 downTo 9) {
        out[i] = (length and 0xFF).toByte()
        length = length ushr 8
    }
    payload.copyInto(out, FRAME_HEADER_SIZE)
    return out
}

/** 传输帧头部多少字节：类型 1、序号 4、确认 4、长度 4。 */
const val RPC_FRAME_HEADER_SIZE = 13
private const val FRAME_HEADER_SIZE = RPC_FRAME_HEADER_SIZE
private const val FRAME_TYPE_REGULAR = 1

class OkHttpRpcTransport(client: OkHttpClient, private val request: Request) : RpcTransport {
    private val http = client.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS) // 连接建立后不设读超时：空闲时没有流量是正常的
        .pingInterval(25, TimeUnit.SECONDS)
        .build()
    private val decoder = FrameDecoder()
    private var socket: WebSocket? = null

    override fun connect(listener: RpcTransport.Listener) {
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                decoder.feed(bytes.toByteArray()).forEach(listener::onFrame)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                listener.onClosed(null)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                listener.onClosed(t)
            }
        })
    }

    override fun send(bytes: ByteArray) {
        val ws = socket ?: throw RpcProtocolException("WebSocket is not connected")
        if (!ws.send(bytes.toByteString())) throw RpcProtocolException("WebSocket send failed")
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
            while (data.size - offset >= FRAME_HEADER_SIZE) {
                val length = readUInt32(data, offset + 9)
                val total = FRAME_HEADER_SIZE + length
                if (data.size - offset < total) break
                val type = data[offset].toInt() and 0xFF
                if (type == FRAME_TYPE_REGULAR) frames.add(data.copyOfRange(offset + FRAME_HEADER_SIZE, offset + total))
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
    }
}
