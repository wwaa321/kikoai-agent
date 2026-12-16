/**
 * search-parsers 单测 —— 固定 HTML 样本 + 相关性判定
 *
 * 运行：npm run test:electron（先 tsc 编译 electron 到 dist-electron，再用 Node 内置 test runner 跑）
 * 目的：搜索引擎 HTML 结构一变，解析就会静默返回空结果；有了这些样本，失效会立刻暴露。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PARSERS_PATH = path.join(
  __dirname,
  '..',
  'dist-electron',
  'browser',
  'search-parsers.js'
);

let parsers;
try {
  parsers = require(PARSERS_PATH);
} catch (e) {
  throw new Error(
    `未找到编译产物，请用 npm run test:electron 运行（原始错误：${e.message}）`
  );
}

const {
  parseBingHtml,
  parseBingRss,
  parseBaiduHtml,
  resolveBingRedirect,
  stripHtmlTags,
  computeRelevance,
  normalizeResultCount,
  isBaiduRedirect,
  MIN_RELEVANCE,
} = parsers;

// ========== Bing 样本 ==========

const BING_TARGET = 'https://example.com/article';
const BING_REDIRECT = `https://www.bing.com/ck/a?!&&p=abc&u=a1${Buffer.from(BING_TARGET).toString('base64url')}&ntb=1`;

const BING_HTML = `<ol id="b_results">
<li class="b_algo"><h2><a href="${BING_REDIRECT.replace(/&/g, '&amp;')}">示例&#x27;标题&#x27; &#183; 站点</a></h2><div class="b_caption"><p>这里是摘要&nbsp;文本</p></div></li>
<li class="b_algo"><h2><a href="https://example.org/b">第二篇</a></h2><div class="b_caption"><p>第二段摘要</p></div></li>
<li class="b_algo"><h2><a href="javascript:alert(1)">非法协议</a></h2><div class="b_caption"><p>应被丢弃</p></div></li>
</ol>`;

test('parseBingHtml：提取标题/摘要、解包重定向链、丢弃非法协议', () => {
  const results = parseBingHtml(BING_HTML, 10);

  assert.equal(results.length, 2, '非法协议的那条应被丢弃');
  assert.equal(results[0].url, BING_TARGET, 'u=a1<base64url> 应还原为真实地址');
  assert.equal(results[0].title, "示例'标题' · 站点", '数字实体应被解码');
  assert.equal(results[0].snippet, '这里是摘要 文本');
  assert.equal(results[1].url, 'https://example.org/b');
});

test('parseBingHtml：count 上限生效', () => {
  assert.equal(parseBingHtml(BING_HTML, 1).length, 1);
});

// ========== 百度样本 ==========

const BAIDU_HTML = `<div class="result c-container xpath-log new-pmd" mu="https://example.cn/real?x=1&amp;y=2">
<h3 class="t"><a href="https://www.baidu.com/link?url=abc">百度&#x27;标题&#x27;</a></h3>
<span class="content-right_8Zs40">百度摘要 &amp; 内容</span>
</div>
<div class="result c-container xpath-log">
<h3 class="t"><a href="https://www.baidu.com/link?url=def">跳转链结果</a></h3>
<span class="c-abstract">c-abstract 摘要</span>
</div>`;

test('parseBaiduHtml：优先 mu 属性、按前缀匹配摘要类名（不写死 hash）', () => {
  const results = parseBaiduHtml(BAIDU_HTML, 10);

  assert.equal(results.length, 2);
  assert.equal(results[0].url, 'https://example.cn/real?x=1&y=2', 'mu 属性应优先且还原 &amp;');
  assert.equal(results[0].title, "百度'标题'");
  assert.equal(results[0].snippet, '百度摘要 & 内容', 'content-right_<hash> 应能匹配到');
  assert.equal(results[1].snippet, 'c-abstract 摘要', 'c-abstract 兜底应生效');
  assert.equal(isBaiduRedirect(results[1].url), true);
});

// ========== Bing RSS 样本（首选后端）==========

const BING_RSS = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>
<item><title>第一篇 &amp; 标题</title><link>https://example.com/1</link><description>摘要 &lt;b&gt;加粗&lt;/b&gt;</description></item>
<item><title><![CDATA[第二篇]]></title><link><![CDATA[https://example.com/2]]></link><description><![CDATA[CDATA 摘要]]></description></item>
<item><title>非法链接</title><link>javascript:alert(1)</link><description>x</description></item>
</channel></rss>`;

test('parseBingRss：解 CDATA/实体、丢弃非法协议', () => {
  const results = parseBingRss(BING_RSS, 10);

  assert.equal(results.length, 2);
  assert.equal(results[0].title, '第一篇 & 标题');
  assert.equal(results[0].url, 'https://example.com/1');
  assert.equal(results[0].snippet, '摘要 加粗', 'description 里的转义 HTML 应被剥离');
  assert.equal(results[1].title, '第二篇', 'CDATA 包裹应被解开');
  assert.equal(results[1].url, 'https://example.com/2');
});

// ========== 重定向解包 ==========

test('resolveBingRedirect：uddg 形态', () => {
  const raw = 'https://www.bing.com/ck/a?x=1&uddg=https%3A%2F%2Fexample.com%2Fp%3Fq%3D1';
  assert.equal(resolveBingRedirect(raw), 'https://example.com/p?q=1');
});

test('resolveBingRedirect：无法解析时原样返回，不丢结果', () => {
  const raw = 'https://www.bing.com/ck/a?x=1&u=a1%%%broken';
  assert.equal(resolveBingRedirect(raw), raw);
});

test('stripHtmlTags：去除标签与常见实体', () => {
  assert.equal(stripHtmlTags('<b>标题</b>&nbsp;&amp;&#x27;x&#x27;'), "标题 &'x'");
});

// ========== 相关性判定 ==========

const QUERY = '国产手机发布';

// 实测的正常结果（Bing 完整词返回）
const LEGIT_RESULTS = [
  { title: '11天五场发布会，2026国产旗舰手机混战背后_腾讯新闻', url: 'https://a.cn', snippet: '' },
  { title: '2026年国产旗舰手机累计销量排行榜已正式发布！ - 今日头条', url: 'https://b.cn', snippet: '' },
  { title: '国产安卓智能手机编年史（简史） - 知乎', url: 'https://c.cn', snippet: '' },
  { title: '【即时】手机新品手机频道-中关村在线', url: 'https://d.cn', snippet: '' },
  { title: '国产手机_百度百科', url: 'https://e.cn', snippet: '' },
];

// 实测的垃圾结果（查询被缩写/反爬时返回的那批影视站）
const SPAM_RESULTS = [
  { title: '国产视频_优质深度视频社区_国产短剧纪录片动画一站看', url: 'https://x.cn', snippet: '国产' },
  { title: '国产综合区 - 精选国产影视剧集·综艺·动漫·电影一站式平台', url: 'https://y.cn', snippet: '' },
  { title: '国产电影推荐 - 经典佳作与热门新片排行榜 | 国产电影大全', url: 'https://z.cn', snippet: '' },
];

test('computeRelevance：正常结果应达标，垃圾结果应低于阈值', () => {
  const legit = computeRelevance(QUERY, LEGIT_RESULTS);
  const spam = computeRelevance(QUERY, SPAM_RESULTS);

  assert.ok(legit >= MIN_RELEVANCE, `正常结果相关度 ${legit.toFixed(2)} 应 ≥ ${MIN_RELEVANCE}`);
  assert.ok(spam < MIN_RELEVANCE, `垃圾结果相关度 ${spam.toFixed(2)} 应 < ${MIN_RELEVANCE}`);
});

test('computeRelevance：英文查询按单词判定', () => {
  const score = computeRelevance('electron ipc tutorial', [
    { title: 'Electron IPC tutorial for beginners', url: 'https://a', snippet: '' },
  ]);
  assert.ok(score > 0.6, `英文相关度应较高，实际 ${score}`);
});

test('computeRelevance：空查询/空结果为 1，避免误伤', () => {
  assert.equal(computeRelevance('', LEGIT_RESULTS), 1);
  assert.equal(computeRelevance(QUERY, []), 1);
});

// ========== 数量钳制 ==========

test('normalizeResultCount：负数/0 取下限 1，超大取上限 10', () => {
  assert.equal(normalizeResultCount(-1), 1);
  assert.equal(normalizeResultCount(0), 1);
  assert.equal(normalizeResultCount(100), 10);
  assert.equal(normalizeResultCount(7), 7);
  assert.equal(normalizeResultCount(2.9), 2);
});

test('normalizeResultCount：非数值回退默认 5', () => {
  assert.equal(normalizeResultCount(undefined), 5);
  assert.equal(normalizeResultCount(null), 5);
  assert.equal(normalizeResultCount(''), 5);
  assert.equal(normalizeResultCount('abc'), 5);
  assert.equal(normalizeResultCount('7'), 7, '数字字符串应可用');
});
