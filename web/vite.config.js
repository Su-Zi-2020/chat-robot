import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    // 固定 5174：5173 常被同机的其他项目占用，Vite 默认会静默顺延端口，
    // 结果「打开的是别的项目」且自己不知道。
    // strictPort: 被占用时直接报错，而不是偷偷换端口。
    port: 5174,
    strictPort: true,
    // 开发时把 /api 转给后端，这样后端不用配 CORS，前端也不用写完整地址
    proxy: {
      '/api': 'http://localhost:3100',
    },
  },
});
