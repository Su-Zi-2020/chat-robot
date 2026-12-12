<template>
    <div class="app">
        <div class="shop">
            <header>
                <div class="brand">
                    <div class="avatar">
                        <img v-if="avatarUrl" :src="avatarUrl" alt="" @error="avatarUrl = ''" />
                        <template v-else>{{ persona.avatar || '🌿' }}</template>
                    </div>
                    <div>
                        <div class="title">{{ persona.name || '明前奶绿' }}</div>
                        <div class="sub">LAPLACE 花店 · 店员 <span class="tag">营业中</span></div>
                    </div>
                </div>
                <div class="actions">
                    <a class="link" href="#console" title="不套设定卡，直接测模型 / 测语音">控制台</a>
                    <template v-if="user">
                        <span class="who">{{ user.login }}</span>
                        <button class="link danger" :disabled="streaming" @click="doClear">清空</button>
                        <button class="link" @click="doLogout">退出</button>
                    </template>
                    <a v-else class="link" href="/api/auth/github">登录</a>
                </div>
            </header>

            <div class="mood">
                <span class="dot"></span>
                <span>海浪回来，生活总会继续</span>
            </div>

            <!-- 未登录 -->
            <main v-if="!user" class="login">
                <p class="title-lg">进门先敲个门</p>
                <p class="tip">用 GitHub 登录，历史会存在你名下，换设备也能接着聊。</p>
                <a class="primary" href="/api/auth/github">用 GitHub 登录</a>
            </main>

            <!-- 消息 -->
            <main v-else ref="listEl">
                <div class="day">今天</div>
                <p v-if="!messages.length" class="empty">藤椅还空着，说点什么吧。</p>

                <div v-for="(m, i) in messages" :key="i" class="row" :class="m.role">
                    <div v-if="m.role === 'assistant'" class="meta">
                        <span>{{ persona.name || '奶绿' }}</span>
                        <button
                            v-if="m.content"
                            class="speak"
                            :title="speakTitle(m)"
                            @click="toggleSpeak(m)"
                        ><VoiceIcon :state="m.playState || 'idle'" /></button>
                    </div>
                    <div class="bubble">{{ m.content }}</div>
                </div>
            </main>

            <form v-if="user" @submit.prevent="send">
                <div class="field">
                    <input
                        ref="inputEl"
                        v-model="input"
                        placeholder="和奶绿说点什么…"
                        autocomplete="off"
                        :maxlength="maxInputChars"
                    />
                </div>
                <button class="send" :disabled="streaming || !input.trim()">送出</button>
            </form>
            <div class="hint">LAPLACE · 阳光好的时候就开门</div>
        </div>
    </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import { ApiError, clearMessages, fetchConfig, fetchMessages, fetchMe, fetchPersona, logout, streamChat, ttsBlob } from '../api';
import VoiceIcon from '../components/VoiceIcon.vue';

const messages = ref([]); // 消息列表：{ role, content }
const input = ref(''); // 输入框内容
const streaming = ref(false); // 是否正在接收流式回复
const listEl = ref(null); // 消息列表 DOM，用于滚动
const inputEl = ref(null); // 输入框 DOM，用于聚焦
const user = ref(null); // 当前登录用户，null = 未登录
const maxInputChars = ref(2000); // 单条输入上限，从后端配置读
const persona = ref({ name: '', avatar: '' }); // 角色名与头像
const avatarUrl = ref(''); // 头像图片地址（空则用 emoji 兜底）

// ---------- 语音：点每条回复上的喇叭才播，不再自动朗读 ----------
let speechEpoch = 0; // 每次点喇叭 +1，旧的一轮自动作废
let playingMsg = null; // 当前占用的那条消息，null = 空闲
let resolvePlay = null; // 放行「等这一段播完」的 await

// 复用同一个 <audio>，在用户手势中解锁，之后隔多久都能播
const player = new Audio();
player.preload = 'auto';
let playerUnlocked = false;
let unlockPromise = null;
const SILENT_WAV =
    'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

/**
 * 浏览器自动播放策略：必须有一次用户手势里的 play()。
 * 用同一个 <audio> 放一帧静音来解锁 —— 换元素不算数（Safari 尤其严）。
 * 返回 Promise，调用方要等它结束，否则它的 pause() 会把正式音频掐掉。
 */
function unlockPlayer() {
    if (playerUnlocked) return Promise.resolve();
    if (unlockPromise) return unlockPromise;
    player.src = SILENT_WAV;
    unlockPromise = player.play()
        .then(() => {
            player.pause();
            playerUnlocked = true;
        })
        .catch(() => {}) // 解锁失败不阻断，正式播放时会再报一次
        .finally(() => { unlockPromise = null; });
    return unlockPromise;
}

function stopSpeech() { // 停播并作废本轮
    speechEpoch += 1;
    if (playingMsg) playingMsg.playState = '';
    playingMsg = null;
    player.pause();
    resolvePlay?.(); // pause() 不触发 ended，得手动放行 await 中的播放循环
    resolvePlay = null;
}

/** 按标点把长文本切成不超过 300 字的段（后端单次上限 500 字） */
function splitForTts(text) {
    const chunks = [];
    let buf = '';
    for (const piece of text.split(/(?<=[。！？!?…\n])/)) {
        if ([...buf].length + [...piece].length > 300 && buf) {
            chunks.push(buf);
            buf = '';
        }
        buf += piece;
    }
    if (buf.trim()) chunks.push(buf);
    return chunks.map((c) => c.trim()).filter((c) => [...c].length >= 2);
}

/** 并发受限的 map：同时最多 limit 个在跑 */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i], i);
        }
    });
    await Promise.all(workers);
    return out;
}

function speakTitle(m) {
    if (m.playState === 'loading') return '正在合成…';
    if (m.playState === 'playing') return '停止';
    if (m.playState === 'error') return m.playError || '语音不可用，点一下重试';
    return '播放语音';
}

/** 点喇叭：没在播就开始播，正在播这条就停 */
async function toggleSpeak(m) {
    if (playingMsg === m) { // 同一条：再点 = 停止
        stopSpeech();
        return;
    }

    stopSpeech(); // 先停掉别的
    const epoch = speechEpoch;
    playingMsg = m;

    await unlockPlayer(); // 必须在点击的同一个手势里解锁，之后 play() 才不会被浏览器拦
    if (epoch !== speechEpoch) return; // 等解锁期间又点了别的

    await speak(m, epoch);
}

/** 合成整条消息的音频，再按顺序播放 */
async function speak(m, epoch) {
    const chunks = splitForTts(m.content);
    if (!chunks.length) {
        playingMsg = null;
        return;
    }

    m.playState = 'loading';
    m.playError = '';
    let firstError = null;
    try {
        // 并发上限 3：Fish 账号的并发配额是 5（响应头 ratelimit-limit-concurrency），
        // 留余量给别的请求；超出会被 429 打回，整条消息就没声了
        const blobs = await mapLimit(chunks, 3, async (c) => {
            try {
                return await ttsBlob(c);
            } catch (e) {
                firstError ??= e; // 单段失败不拖垮整条，其余照播
                return null;
            }
        });
        if (epoch !== speechEpoch) return; // 期间点了别的 / 取消了

        const playable = blobs.filter(Boolean);
        if (!playable.length) throw firstError ?? new Error('语音合成全部失败');

        m.playState = 'playing';
        // 总等待 ≈ 最慢的一批，而不是所有段累加
        for (const blob of playable) {
            if (epoch !== speechEpoch) break;

            const url = URL.createObjectURL(blob);
            await new Promise((resolve) => {
                resolvePlay = resolve;
                player.onended = player.onerror = () => resolve();
                player.src = url;
                player.play().catch((e) => {
                    console.warn('[tts] 播放被拒绝:', e.name, e.message);
                    resolve();
                });
            });
            resolvePlay = null;
            URL.revokeObjectURL(url);
        }
    } catch (e) {
        console.warn('[tts] 合成失败:', e.message);
        if (epoch === speechEpoch) { // 图标变红，鼠标悬停看原因，再点一下重试
            m.playState = 'error';
            m.playError = e.message;
        }
    } finally {
        resolvePlay = null;
        if (epoch === speechEpoch) {
            if (m.playState !== 'error') m.playState = '';
            playingMsg = null;
        }
    }
}

function scrollToBottom() { // 滚到底部
    const el = listEl.value;
    if (el) el.scrollTop = el.scrollHeight;
}

async function loadHistory() {
    try {
        messages.value = await fetchMessages();
    } catch {
        // 后端没起来时静默失败；发消息时会显示具体错误
    }
}

async function doClear() { // 清空本地 + 服务端历史，不可恢复
    if (streaming.value) return;
    if (!confirm('清空全部聊天记录？数据库里的也会删除，无法恢复。')) return;
    try {
        await clearMessages();
        messages.value = [];
    } catch (e) {
        alert(e instanceof ApiError ? e.message : '清空失败，请稍后重试');
    }
}

async function send() {
    const text = input.value.trim();
    if (!text || streaming.value) return;

    messages.value.push({ role: 'user', content: text });
    input.value = '';
    streaming.value = true;

    stopSpeech(); // 发新消息时停掉正在播的旧语音

    messages.value.push({ role: 'assistant', content: '' });
    const index = messages.value.length - 1;

    await nextTick();
    scrollToBottom();

    try {
        await streamChat({
            text,
            onDelta: (delta) => {
                messages.value[index].content += delta;
                scrollToBottom();
            },
        });
    } catch (e) {
        if (e instanceof ApiError && e.code === 1005) {
            user.value = null;
            return;
        }
        messages.value[index].content = `出错：${e.message}`;
    } finally {
        streaming.value = false;
        await nextTick();
        scrollToBottom();
        inputEl.value?.focus();
    }
}

async function doLogout() {
    await logout();
    user.value = null;
    messages.value = [];
}

onMounted(async () => {
    const [cfg, p] = await Promise.all([fetchConfig(), fetchPersona().catch(() => null)]);
    maxInputChars.value = cfg.maxInputChars ?? 2000;
    if (p) {
        persona.value = p;
        // persona.avatar 是图片地址时用它，否则保持 emoji
        if (/^(https?:\/\/|\/)/.test(p.avatar ?? '')) avatarUrl.value = p.avatar;
        // 标签页标题固定用 index.html 里的「AI Chat」。
        // 角色名只显示在页面头部，不覆盖 document.title —— 否则浏览器标签上
        // 永远看到的是角色名，看不出是哪个应用。
    }

    try {
        user.value = await fetchMe();
    } catch {
        user.value = null;
    }
    if (user.value) await loadHistory();
    await nextTick();
    scrollToBottom();
    inputEl.value?.focus();
});
</script>

<style scoped>
.app {
    min-height: 100vh;
    display: grid;
    align-items: center;
    justify-items: center;
    padding: 28px 16px;
    position: relative;
    background-image:
        linear-gradient(180deg, rgba(246, 252, 246, 0.62), rgba(230, 244, 234, 0.72)),
        url('/bg-greenhouse.jpg');
    background-size: cover;
    background-position: 72% center;
    font-family: -apple-system, 'PingFang SC', 'Hiragino Sans GB', sans-serif;
    color: #34443b;
}

/* 底部渐隐：既柔化画面，也盖住图片右下角的水印 */
.app::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 90px;
    background: linear-gradient(transparent, rgba(238, 248, 240, 0.55));
    pointer-events: none;
}

.shop {
    position: relative;
    z-index: 1;
    width: min(720px, 100%);
    height: min(760px, calc(100vh - 56px));
    display: flex;
    flex-direction: column;
    border-radius: 30px;
    background: rgba(255, 255, 255, 0.62);
    backdrop-filter: blur(22px) saturate(1.15);
    -webkit-backdrop-filter: blur(22px) saturate(1.15);
    border: 1px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 24px 60px rgba(47, 93, 74, 0.18), 0 2px 0 rgba(255, 255, 255, 0.9) inset;
    overflow: hidden;
}

header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 22px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.7);
}

.brand { display: flex; align-items: center; gap: 13px; }

.avatar {
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 19px;
    background: radial-gradient(circle at 34% 30%, #ffffff 0%, #d9ecd9 42%, #a8d5ba 100%);
    border: 1px solid #fff;
    box-shadow: 0 4px 14px rgba(47, 93, 74, 0.2);
}

.avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 50%;
}

.title {
    font-family: 'Songti SC', 'STSong', 'SimSun', serif;
    font-size: 19px;
    letter-spacing: 0.08em;
    line-height: 1.15;
}

.sub {
    margin-top: 3px;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    letter-spacing: 0.14em;
    color: #6c837a;
}

.tag {
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.8);
    border: 1px solid #cfe7d8;
    font-size: 10px;
    color: #2f5d4a;
}

.actions { display: flex; align-items: center; gap: 14px; }
.who { font-size: 12px; color: #6c837a; }

.link {
    border: 0;
    background: none;
    padding: 0;
    font-size: 12px;
    color: #6c837a;
    cursor: pointer;
    border-bottom: 1px solid transparent;
    text-decoration: none;
}
.link:hover { border-bottom-color: #cfe7d8; color: #2f5d4a; }
.link.danger:hover { color: #c0574f; border-bottom-color: #e7c3c0; }
.link:disabled { opacity: 0.4; cursor: not-allowed; }

.mood {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 22px;
    font-size: 12px;
    color: #6c837a;
    background: rgba(255, 255, 255, 0.42);
    border-bottom: 1px solid rgba(255, 255, 255, 0.6);
}

.dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #7fbc9a;
    box-shadow: 0 0 0 3px rgba(168, 213, 186, 0.45);
}

main {
    flex: 1;
    overflow-y: auto;
    padding: 20px 22px 10px;
    display: flex;
    flex-direction: column;
    gap: 16px;
}
main::-webkit-scrollbar { width: 8px; }
main::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.75); border-radius: 8px; }

.day {
    align-self: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.22em;
    padding: 0 12px 2px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.85);
}

.empty { text-align: center; color: #9db5ab; font-size: 13px; padding: 28px 0; }

.row { display: flex; flex-direction: column; gap: 5px; max-width: 78%; }
.row.user { align-self: flex-end; align-items: flex-end; }
.row.assistant { align-self: flex-start; align-items: flex-start; }

.meta { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #8ba39a; letter-spacing: 0.06em; padding: 0 4px; }

/* 每条回复上的喇叭：点一下播这条 */
.speak {
    display: inline-flex;
    align-items: center;
    border: 0;
    background: none;
    padding: 1px 2px;
    line-height: 1;
    color: #8ba39a;
    cursor: pointer;
    opacity: 0.75;
    transition: opacity 0.15s, color 0.15s;
}
.speak:hover { opacity: 1; color: #4fae7d; }


.bubble {
    padding: 12px 15px;
    font-size: 14px;
    line-height: 1.78;
    white-space: pre-wrap;
    border-radius: 18px;
    word-break: break-word;
}

.user .bubble {
    background: linear-gradient(160deg, rgba(201, 232, 211, 0.88), rgba(168, 213, 186, 0.82));
    color: #244035;
    border-bottom-right-radius: 5px;
    border-top-left-radius: 12px;
    box-shadow: 0 4px 14px rgba(79, 138, 104, 0.18);
}

.assistant .bubble {
    background: rgba(255, 255, 255, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.85);
    color: #2c433a;
    border-bottom-left-radius: 5px;
    border-top-right-radius: 12px;
    box-shadow: 0 4px 16px rgba(47, 93, 74, 0.08);
}

form {
    display: flex;
    gap: 10px;
    padding: 14px 18px 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.7);
    background: rgba(255, 255, 255, 0.38);
}

.field {
    flex: 1;
    display: flex;
    align-items: center;
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(255, 255, 255, 0.95);
    border-radius: 999px;
    padding: 0 18px;
    transition: box-shadow 0.18s, border-color 0.18s;
}
.field:focus-within { border-color: #a8d5ba; box-shadow: 0 0 0 4px rgba(168, 213, 186, 0.35); }

input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    padding: 13px 0;
    font-size: 14px;
    color: #34443b;
}
input::placeholder { color: #a9bdb4; }

.send {
    border: 0;
    border-radius: 999px;
    padding: 0 24px;
    font-size: 14px;
    color: #f7fffa;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 16px rgba(79, 138, 104, 0.3);
    cursor: pointer;
}
.send:hover { filter: brightness(1.06); }
.send:disabled { opacity: 0.45; cursor: not-allowed; filter: none; }

.hint {
    text-align: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.16em;
    padding: 0 0 12px;
}

.login {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    text-align: center;
    padding: 24px;
}

.title-lg {
    font-family: 'Songti SC', 'STSong', serif;
    font-size: 22px;
    letter-spacing: 0.1em;
    margin: 0;
}

.tip { margin: 0; font-size: 13px; color: #6c837a; max-width: 320px; line-height: 1.7; }

.primary {
    margin-top: 6px;
    padding: 11px 26px;
    border-radius: 999px;
    color: #f7fffa;
    text-decoration: none;
    font-size: 14px;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 18px rgba(79, 138, 104, 0.3);
}
</style>

@media (max-width: 900px) {
    .app {
        justify-items: center;
        padding: 0;
        background-position: 70% 35%;
    }

    .shop {
        width: 100%;
        height: 100vh;
        border-radius: 0;
        border: 0;
    }
}
