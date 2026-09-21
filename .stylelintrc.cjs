/*
 * Stylelint 配置 - kikoai_plus
 * ------------------------------------------------------------------
 * 依赖安装（package.json devDependencies）：
 *   pnpm add -D stylelint \
 *             stylelint-config-standard \
 *             stylelint-config-recommended-vue
 *
 * package.json scripts 建议：
 *   "lint:style": "stylelint \"src/**/*.{css,vue,scss}\"",
 *   "lint:style:fix": "stylelint \"src/**/*.{css,vue,scss}\" --fix"
 *
 * 重要说明：
 *   stylelint 原生规则不支持"必须使用某变量"这类语义规则
 *   （如 z-index 必须用 --z-*、padding 必须用 --space-* 等）。
 *   实现这些规则需要：
 *     1. 自定义 stylelint 插件（推荐，工程化保证）；或
 *     2. 通过 code review + 设计系统文档（docs/design-system.md）把关。
 *   下面以注释 + 部分可执行规则的形式给出，可执行规则用于兜底。
 *
 * 变量规范（详见 docs/design-system.md）：
 *   - 颜色：必须使用 var(--bg/--panel/--text/--muted/--accent/...) 等令牌
 *   - 间距：必须使用 var(--space-1) ~ var(--space-12)
 *   - 圆角：必须使用 var(--radius-xs) ~ var(--radius-full)
 *   - 字号：必须使用 var(--fs-xs) ~ var(--fs-3xl)
 *   - 层叠：必须使用 var(--z-base) ~ var(--z-max)，禁止硬编码 z-index
 * ------------------------------------------------------------------
 */

module.exports = {
  extends: [
    'stylelint-config-standard',
    'stylelint-config-recommended-vue',
  ],
  // 忽略路径
  ignoreFiles: [
    'dist/**',
    'node_modules/**',
    'release/**',
    'out/**',
    '**/*.min.css',
  ],
  rules: {
    /* ============================================================
     * 可执行规则：禁止硬编码颜色
     * ============================================================
     * color-no-hex：禁止使用 #fff 等十六进制颜色，必须用 CSS 变量
     * 说明：本项目所有颜色已沉淀为 :root 变量（见 src/style.css）。
     */
    'color-no-hex': true,

    /* 限制颜色函数：禁止 hsl/rgb 直接调用，统一使用变量
     * （rgba() 用于透明度叠加等场景，单独允许） */
    'color-function-notation': ['never', { ignore: 'rgb' }],

    /* ============================================================
     * 可执行规则：限制属性允许的值（强制使用变量）
     * ============================================================
     * declaration-property-value-allowed-list：
     *   对 z-index / padding / margin / border-radius / font-size
     *   仅允许 var(...) 形式或特定关键字。
     *
     * 注意：
     *   - 此规则会限制所有相关属性，包括 reset/reset.css 中的全局重置。
     *   - src/style.css 中的 :root 变量定义本身可豁免（用 stylelint-disable 注释）。
     *   - 0、inherit、unset 等关键字允许，避免影响合理使用场景。
     */
    'declaration-property-value-allowed-list': {
      // z-index 必须使用 --z-* 变量
      'z-index': ['/var\\(--z-/', '0', 'auto', 'inherit', 'unset', 'initial'],

      // 间距类属性：必须使用 --space-* 变量（允许 0/auto 等关键字）
      '/padding/': ['/var\\(--space-/', '0', 'auto', 'inherit', 'unset', 'initial'],
      '/margin/': ['/var\\(--space-/', '0', 'auto', 'inherit', 'unset', 'initial'],

      // 圆角：必须使用 --radius-* 变量
      '/border-radius/': ['/var\\(--radius-/', '0', 'inherit', 'unset', 'initial', '50%'],

      // 字号：必须使用 --fs-* 变量
      'font-size': ['/var\\(--fs-/', 'inherit', 'unset', 'initial', 'larger', 'smaller'],
    },

    /* ============================================================
     * 语义规则：以下规则 stylelint 原生不支持，需自定义插件或 code review 把关
     * ============================================================
     * 1. z-index 必须使用 --z-* 系列变量（已在上面用 allowed-list 部分覆盖，
     *    但 var() 内变量名是否为 --z-* 无法强制，需 code review 或自定义插件）。
     *
     * 2. 颜色必须使用设计令牌变量（--bg/--panel/--text/...），
     *    allowed-list 仅能限制 var() 形式，不能限制变量名。
     *
     * 3. 间距必须使用 --space-1 ~ --space-12（命名约束）。
     * 4. 圆角必须使用 --radius-xs ~ --radius-full（命名约束）。
     * 5. 字号必须使用 --fs-xs ~ --fs-3xl（命名约束）。
     *
     * 自定义插件示例（占位，未实现）：
     *   'kiko/design-token-usage': [true, {
     *     color: '^--(bg|panel|text|muted|accent|success|warning|error|info|purple|...)$',
     *     space: '^--space-[1-9]|1[0-2]$',
     *     radius: '^--radius-(xs|sm|md|lg|xl|2xl|full)$',
     *     fontSize: '^--fs-(xs|sm|base|md|lg|xl|2xl|3xl)$',
     *     zIndex: '^--z-(base|dropdown|sticky|modal|modal-high|overlay|toast|popover|max)$',
     *   }]
     * ============================================================
     */

    /* 其他规范 */
    'at-rule-no-unknown': [true, { ignoreAtRules: ['tailwind', 'use', 'forward'] }],
    'no-descending-specificity': null, // 桌面端应用 CSS 复杂度高，关闭
    'selector-class-pattern': null,    // 不限制类名规范（与现有代码风格保持一致）
    'no-empty-source': null,            // 允许空 .vue style 块
    'comment-no-empty': true,
    'block-no-empty': true,
    'declaration-block-no-duplicate-properties': true,
    'declaration-block-no-redundant-longhand-properties': true,
    'shorthand-property-no-redundant-values': true,
  },
};
