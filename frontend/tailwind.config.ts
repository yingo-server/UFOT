import type { Config } from 'tailwindcss';

/**
 * UFOT Tailwind 基础配置（MD1 视觉延续）。
 * 策略：先作为可接入基础，不重写组件；保留黑白底色 + 正红/正黄/正蓝强调。
 * 注意：此处使用 Tailwind CSS v3.4.x（与 postcss.config.cjs 的 tailwindcss 插件配套）。
 */
const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        // 黑白底色（语义令牌沿用 tokens.css 的 CSS 变量，便于亮/暗主题切换）
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        'surface-2': 'var(--surface-2)',
        ink: 'var(--text)',
        'ink-dim': 'var(--text-dim)',
        'ink-faint': 'var(--text-faint)',
        line: 'var(--border)',
        white: '#ffffff',
        black: '#000000',
        // 正红 / 正黄 / 正蓝强调（MD1 既有色值，不用近似色、不用 emoji）
        red: '#e5484d',
        yellow: '#f5a524',
        blue: '#1d4ed8',
      },
      fontFamily: {
        sans: ['Roboto', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
      },
      fontSize: {
        xs: ['12px', '1.45'],
        sm: ['14px', '1.45'],
        md: ['16px', '1.45'],
        lg: ['20px', '1.3'],
        xl: ['24px', '1.3'],
        '2xl': ['34px', '1.2'],
      },
      borderRadius: {
        card: '2px',
        bubble: '8px',
      },
      boxShadow: {
        elev1: 'var(--elev-1)',
        elev2: 'var(--elev-2)',
        elev4: 'var(--elev-4)',
        elev6: 'var(--elev-6)',
      },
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
