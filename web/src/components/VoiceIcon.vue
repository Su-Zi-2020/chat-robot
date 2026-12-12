<template>
    <!-- 微信语音消息那种图标：实心喇叭 + 三道弧，播放时弧线依次亮起 -->
    <svg
        class="voice-icon"
        :class="state"
        viewBox="0 0 24 24"
        :width="size"
        :height="size"
        role="img"
        :aria-label="label"
    >
        <path class="cone" d="M3.4 9.3h3.05L10.6 5.6v12.8L6.45 14.7H3.4z" />
        <path class="arc a1" d="M13 9a3.9 3.9 0 0 1 0 6" />
        <path class="arc a2" d="M16.2 6.6a7.6 7.6 0 0 1 0 10.8" />
        <path class="arc a3" d="M19.2 4.3a11.2 11.2 0 0 1 0 15.4" />
    </svg>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
    /** idle | loading | playing | error */
    state: { type: String, default: 'idle' },
    size: { type: [Number, String], default: 14 },
});

const label = computed(
    () =>
        ({
            idle: '播放语音',
            loading: '正在合成',
            playing: '停止播放',
            error: '语音不可用',
        })[props.state] ?? '播放语音',
);
</script>

<style scoped>
.voice-icon {
    display: inline-block;
    vertical-align: -2px;
    overflow: visible;
    color: inherit;
}

.cone {
    fill: currentColor;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linejoin: round; /* 拐角磨圆，不然像个硬邦邦的音量图标 */
    opacity: 0.92;
}

.arc {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    opacity: 0.42;
    transform-origin: left center;
}

/* 空闲：三道弧都淡着，像没播过的微信语音 */
.idle .arc { opacity: 0.42; }

/* 合成中：整体呼吸 */
.loading { animation: breathe 1.1s ease-in-out infinite; }
.loading .arc { opacity: 0.3; }

/* 播放中：三道弧依次亮起，1.2s 一轮，和微信一致 */
.playing .a1 { animation: wave 1.2s ease-in-out infinite; animation-delay: 0s; }
.playing .a2 { animation: wave 1.2s ease-in-out infinite; animation-delay: 0.16s; }
.playing .a3 { animation: wave 1.2s ease-in-out infinite; animation-delay: 0.32s; }

.error { color: #d05a52; }
.error .arc { opacity: 0.55; }

@keyframes wave {
    0%, 100% { opacity: 0.2; }
    35%, 65% { opacity: 1; }
}

@keyframes breathe {
    0%, 100% { opacity: 0.45; }
    50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .loading, .playing .a1, .playing .a2, .playing .a3 { animation: none; }
    .playing .arc { opacity: 1; }
}
</style>
