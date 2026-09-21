/*
 * ESLint 配置 - kikoai_plus（Electron + Vue 3 + TypeScript）
 * ------------------------------------------------------------------
 * 依赖安装（package.json devDependencies）：
 *   pnpm add -D eslint \
 *             @typescript-eslint/parser \
 *             @typescript-eslint/eslint-plugin \
 *             eslint-plugin-vue
 *
 * package.json scripts 建议：
 *   "lint": "eslint --ext .js,.ts,.vue src",
 *   "lint:fix": "eslint --ext .js,.ts,.vue src --fix"
 *
 * 说明：
 *   1. 本项目使用 ESLint 8 + .eslintrc.cjs（CommonJS）形式，便于 Electron 主进程/预加载脚本复用。
 *   2. 颜色硬编码由 stylelint 负责（CSS 层），ESLint 仅在此处保留规则注释说明，避免职责重叠。
 *   3. 禁止 any、强制 withDefaults、限制文件行数 800 等为团队约定阈值，可根据实际情况调整。
 * ------------------------------------------------------------------
 */

module.exports = {
  root: true,
  env: {
    browser: true,
    node: true,
    es2022: true,
  },
  // 扩展：Vue 3 + TS 官方推荐规则集
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:vue/vue3-recommended',
  ],
  // 解析器：使用 @typescript-eslint/parser 解析 .ts/.vue 文件
  parser: 'vue-eslint-parser',
  parserOptions: {
    parser: '@typescript-eslint/parser',
    ecmaVersion: 2022,
    sourceType: 'module',
    extraFileExtensions: ['.vue'],
  },
  // 插件注册
  plugins: ['@typescript-eslint', 'vue'],
  // 忽略路径（避免扫描构建产物与第三方依赖）
  ignorePatterns: ['dist/', 'node_modules/', 'release/', 'out/', '*.config.js'],
  rules: {
    /* ------------------------------------------------------------------
     * 自定义规则：禁止硬编码颜色
     * ------------------------------------------------------------------
     * 说明：
     *   - 颜色硬编码（如 #fff、rgb(0,0,0)）的检测应在 CSS 层进行，
     *     ESLint 无法可靠识别 template/style 中的颜色字面量。
     *   - 此规则仅作为团队约定记录，实际检测由 stylelint 配合
     *     （见 .stylelintrc.cjs 的 color-no-hex 规则）。
     *   - 如需在 JS/TS 中限制颜色字面量，可在此处启用 no-restricted-syntax
     *     或自定义 ESLint 规则（当前未启用）。
     * ------------------------------------------------------------------ */
    // 'kiko/no-hardcoded-color': 'warn', // 需自定义插件，暂以注释形式声明

    /* 禁止使用 any 类型，强类型约束（warn：渐进式迁移，避免阻塞开发） */
    '@typescript-eslint/no-explicit-any': 'warn',

    /* Vue 3 组件使用 defineProps 时强制使用 withDefaults（warn） */
    // 说明：vue-eslint-plugin 未直接提供 withDefaults 规则，
    //       通过 vue/define-emits-declaration 等辅助约束，withDefaults 检测依赖 code review。
    //       若需自动化检测，可引入 eslint-plugin-vue-scanner 或自定义规则。
    'vue/define-prop-types': 'off', // 不强制 props 类型声明方式
    // 自定义约定注释：所有 defineProps 调用应配对 withDefaults
    // eslint-disable-next-line no-unused-vars
    // 'vue/require-with-defaults': 'warn', // 等待社区规则，暂以 code review 把关

    /* 限制单个文件最大行数（warn 级别，阈值 800 行） */
    'max-lines': ['warn', { max: 800, skipBlankLines: true, skipComments: true }],

    /* 其他推荐规则（保持与 extends 一致，部分降级为 warn 以渐进迁移） */
    '@typescript-eslint/no-unused-vars': 'warn',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    'vue/multi-word-component-names': 'off', // 允许单词组件名（Electron 页面场景）
    'vue/no-v-html': 'off', // 桌面端受控环境，按需使用
    'no-console': process.env.NODE_ENV === 'production' ? 'warn' : 'off',
  },
  // 覆盖：Electron 主进程 / 预加载脚本允许 Node API
  overrides: [
    {
      files: ['electron/**/*.ts', 'electron/**/*.js', 'electron-preload/**/*.ts'],
      env: {
        node: true,
        browser: false,
      },
      rules: {
        '@typescript-eslint/no-var-requires': 'off', // 允许 require
      },
    },
    {
      files: ['*.vue'],
      rules: {
        'max-lines': ['warn', { max: 800, skipBlankLines: true, skipComments: true }],
      },
    },
  ],
};
