<script setup lang="ts">
/**
 * MarkdownText Widget — Markdown 文本渲染
 *
 * 使用 markdown-it 将 content 渲染为 HTML 并通过 v-html 绑定。
 * - full 模式：完整渲染整段内容
 * - preview 模式：截取前 200 字符后再渲染（在原始文本层截断，避免破坏 HTML 标签）
 *
 * 安全与健壮性：
 * - markdown-it 配置 html: false，禁用原始 HTML 注入
 * - linkify 自动识别链接，typographer 优化排版引号
 * - 渲染异常时 try/catch 回退为转义纯文本，确保界面不崩
 */
import { computed } from 'vue';
import MarkdownIt from 'markdown-it';

defineOptions({ name: 'MarkdownText' });

const props = withDefaults(defineProps<{
  /** Markdown 原文 */
  content: string;
  /** 渲染模式：full 完整 / preview 仅前 200 字符 */
  mode?: 'full' | 'preview';
}>(), {
  mode: 'full',
});

/** markdown-it 实例（模块级单例，避免每次渲染重复创建） */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
});

/** preview 模式截断的字符数 */
const PREVIEW_LIMIT = 200;

/** 实际参与渲染的文本：preview 模式截断前 200 字符并追加省略号 */
const sourceText = computed(() => {
  const text = props.content ?? '';
  if (props.mode === 'preview' && text.length > PREVIEW_LIMIT) {
    return text.slice(0, PREVIEW_LIMIT) + '…';
  }
  return text;
});

/** 渲染后的 HTML；渲染失败时回退为转义纯文本 */
const html = computed(() => {
  try {
    return md.render(sourceText.value);
  } catch (err) {
    console.error('[MarkdownText] 渲染失败：', err);
    return escapeHtml(sourceText.value);
  }
});

/** 简单 HTML 转义，作为渲染失败的兜底输出 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
</script>

<template>
  <div class="tw-markdown-text" v-html="html"></div>
</template>

<style scoped>
.tw-markdown-text {
  font-size: var(--fs-md);
  line-height: 1.7;
  color: var(--text);
  word-break: break-word;
}

.tw-markdown-text :deep(h1),
.tw-markdown-text :deep(h2),
.tw-markdown-text :deep(h3),
.tw-markdown-text :deep(h4),
.tw-markdown-text :deep(h5),
.tw-markdown-text :deep(h6) {
  margin: 14px 0 8px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text);
}

.tw-markdown-text :deep(h1) { font-size: var(--fs-xl); }
.tw-markdown-text :deep(h2) { font-size: var(--fs-xl); }
.tw-markdown-text :deep(h3) { font-size: var(--fs-lg); }
.tw-markdown-text :deep(h4),
.tw-markdown-text :deep(h5),
.tw-markdown-text :deep(h6) { font-size: var(--fs-md); }

.tw-markdown-text :deep(p) {
  margin: 8px 0;
}

.tw-markdown-text :deep(ul),
.tw-markdown-text :deep(ol) {
  margin: 8px 0;
  padding-left: 22px;
}

.tw-markdown-text :deep(li) {
  margin: 4px 0;
}

.tw-markdown-text :deep(a) {
  color: var(--accent);
  text-decoration: none;
}

.tw-markdown-text :deep(a:hover) {
  opacity: 0.8;
}

.tw-markdown-text :deep(blockquote) {
  margin: 8px 0;
  padding: 4px 12px;
  border-left: 3px solid var(--border);
  color: var(--text-2);
}

.tw-markdown-text :deep(code) {
  padding: 2px 5px;
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: var(--fs-base);
}

.tw-markdown-text :deep(pre) {
  margin: 10px 0;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--panel-2);
  overflow-x: auto;
}

.tw-markdown-text :deep(pre code) {
  padding: 0;
  background: none;
}

.tw-markdown-text :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 10px 0;
  font-size: var(--fs-base);
}

.tw-markdown-text :deep(th),
.tw-markdown-text :deep(td) {
  padding: 8px 10px;
  border: 1px solid var(--border);
  text-align: left;
}

.tw-markdown-text :deep(th) {
  background: var(--panel-2);
  font-weight: 500;
}

.tw-markdown-text :deep(img) {
  max-width: 100%;
  border-radius: var(--radius-sm);
}

.tw-markdown-text :deep(hr) {
  margin: 16px 0;
  border: none;
  border-top: 1px solid var(--border);
}
</style>
