package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** 智能体读取用户指令的上限（上游 USER_INSTRUCTIONS_MAX_BYTES，100 KB）。超出的部分智能体不读，服务端也会拒收。 */
const val USER_INSTRUCTIONS_MAX_BYTES = 100 * 1024

/** 用户指令文件的读取状态。 */
enum class InstructionsReadState {
    /** 还没读到过（刚连上服务端）。 */
    Loading,

    Ready,

    /** 读取失败。不能当成空文件：没有基线就判断不了有没有改动，所以这时不许编辑，给「重试」。 */
    Error,
}

/**
 * 个性化指令（`~/.zcode/AGENTS.md`）的草稿和基线，照上游 `PersonalizationSection.tsx` 的模块级 store。
 * 放在应用级的对象里而不是页面里：保存的过程中切到别的分区，页面销毁了，草稿和失败的状态还在，回来还能重试。
 *
 * 迟到的读取不许覆盖新的草稿和基线：每次读取有个编号，之后又开始了一次新的读取、或者发生了保存，旧的那次回来就被丢弃。
 */
class UserInstructionsStore(private val scope: CoroutineScope) {
    private var services: ZCodeServices? = null
    private var loadRequestId = 0

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    fun bind(services: ZCodeServices) {
        this.services = services
        _state.value = State()
        scope.launch { load() }
    }

    fun unbind() {
        services = null
        loadRequestId++
        _state.value = State()
    }

    /**
     * 重读文件。读取期间不禁用编辑器；读失败了才换成错误状态。
     * 文件没被别处改过（还是上次的基线）、而草稿里还有没保存的修改时留着草稿；文件变了就以文件为准。
     */
    suspend fun load() {
        val s = services ?: return
        val request = ++loadRequestId
        try {
            val content = s.getUserInstructions().str("content") ?: ""
            if (request != loadRequestId) return
            _state.update { current ->
                val keepDraft = current.draft != current.baseline && content == current.baseline
                current.copy(
                    readState = InstructionsReadState.Ready,
                    baseline = content,
                    draft = if (keepDraft) current.draft else content,
                )
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (request != loadRequestId) return
            Log.w(TAG, "read user instructions failed", error)
            _state.update { it.copy(readState = InstructionsReadState.Error, saving = false) }
        }
    }

    fun setDraft(content: String) {
        _state.update { it.copy(draft = content) }
    }

    /** 把草稿整份写进文件。成功返回 true；失败时草稿留着，可以再试。 */
    suspend fun save(): Boolean {
        val s = services ?: return false
        val content = _state.value.draft
        // 保存同时让在途的读取作废：它读回来的可能是保存之前的旧内容，应用它会盖掉刚保存的基线。
        loadRequestId++
        _state.update { it.copy(saving = true) }
        var saved = false
        try {
            s.saveUserInstructions(content)
            saved = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "save user instructions failed", error)
        } finally {
            _state.update { it.copy(saving = false, baseline = if (saved) content else it.baseline) }
        }
        return saved
    }

    data class State(
        val readState: InstructionsReadState = InstructionsReadState.Loading,
        /** 文件最后读到的内容（保存成功之后是保存的内容）。有没有未保存的修改以它为准。 */
        val baseline: String = "",
        val draft: String = "",
        val saving: Boolean = false,
    ) {
        /** 有未保存的修改。 */
        val dirty: Boolean get() = readState == InstructionsReadState.Ready && draft != baseline

        /** 草稿的 UTF-8 字节数。 */
        val draftBytes: Int get() = draft.toByteArray(Charsets.UTF_8).size

        /** 超出了智能体读取的上限：不能保存，提示精简。 */
        val overLimit: Boolean get() = draftBytes > USER_INSTRUCTIONS_MAX_BYTES

        val canSave: Boolean get() = dirty && !overLimit && !saving

        val canEdit: Boolean get() = readState == InstructionsReadState.Ready && !saving
    }

    companion object {
        private const val TAG = "UserInstructions"

        /** 大小显示成向上取整的 KB（上游 formatKb）。 */
        fun formatKb(bytes: Int): String = "${(bytes + 1023) / 1024} KB"
    }
}
