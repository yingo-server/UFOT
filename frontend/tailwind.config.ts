import type { Config } from 'tailwindcss';

/**
 * UFOT Tailwind 基础配置。
 * 视觉令牌（颜色/字体/字号/圆角/阴影）单一真相源是 src/styles/tokens.css；
 * 此处只保留 content / darkMode / 断点 / 布局间距，不再 override 任何视觉 token。
 */
const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      spacing: {
        rail: 'var(--rail-w)',
        list: 'var(--list-w)',
        topbar: 'var(--topbar-h)',
      },
      screens: {
        // 横屏手机：宽度可能超过 767px，但高度很矮，需单独判定
        ls: { raw: '(orientation: landscape) and (max-height: 500px)' },
        pt: { raw: '(orientation: portrait) and (max-width: 767px)' },
        tab: { raw: '(min-width: 768px) and (max-width: 1023px)' },
        desk: { raw: '(min-width: 1024px)' },
      },
    },
  },
  plugins: [],
};

export default config;
