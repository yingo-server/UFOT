/**
 * PostCSS 配置：Vite 自动读取项目根目录的 postcss.config.cjs。
 * 依赖版本：tailwindcss ^3.4.17 / postcss ^8.5.6 / autoprefixer ^10.4.21（见 package.json）。
 * 未执行 npm install；安装由父任务/常规流程处理。
 */
module.exports = {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
