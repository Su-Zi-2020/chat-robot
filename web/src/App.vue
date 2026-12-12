<script setup>
// 根组件：只放全局壳（将来可以是布局、导航、provider）。
// 具体页面在 views/ 下，一个文件一个页面。
// 没引路由库：两个页面用 hash 切就够了，#console = 控制台，其余 = 对话。
import { onMounted, onUnmounted, ref } from 'vue';
import ChatView from './views/ChatView.vue';
import ConsoleView from './views/ConsoleView.vue';

const pageOf = (hash) => (hash === '#console' ? 'console' : 'chat');

const page = ref(pageOf(location.hash));
const sync = () => {
    page.value = pageOf(location.hash);
};

onMounted(() => window.addEventListener('hashchange', sync));
onUnmounted(() => window.removeEventListener('hashchange', sync));
</script>

<template>
    <ConsoleView v-if="page === 'console'" />
    <ChatView v-else />
</template>

<!-- 全局样式：不加 scoped，所以对所有页面生效。只放 reset 和 body 这类东西。 -->
<style>
* {
    box-sizing: border-box;
}

body {
    margin: 0;
    background: #eef7ef;
    color: #3a4a42; /* 暖墨绿，不用纯黑 */
    font: 15px/1.7 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
}
</style>
