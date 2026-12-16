/**
 * fetch-window.ts — 隐藏抓取窗口运行时（会话隔离 + 资源拦截 + 并发闸门）
 *
 * web_fetch 的正文提取与 web_search 的浏览器自动化都要开隐藏 BrowserWindow。
 * 这两处原先各自 new BrowserWindow，存在三个共同问题：
 * 1. 用的是默认 session，与主界面窗口共享 Cookie/缓存，且无法单独做请求拦截；
 * 2. 整页资源全量加载（图片/字体/视频），对"只要 DOM 文本"的场景纯属浪费带宽；
 * 3. 没有并发上限，Agent 一轮并行调用多个链接时会同时拉起多个渲染进程。
 *
 * 本模块把这三件事收口到一处，两个调用方共用同一套行为。
 *
 * ★ 关于 offscreen：早期实现用的是 `offscreen: true`（离屏渲染）。
 * 但离屏模式会为每一帧做离屏拷贝，重页面（门户站、长列表）CPU 被帧拷贝吃满，
 * 实测 163.com / qq.com 在离屏窗口下 15-20s 都等不到 did-finish-load；
 * 换成普通隐藏窗口后同样页面 3s 内完成，且 innerText 长度一致。
 * 抓取只需要 DOM + 布局（innerText 依赖布局），不需要像素，故弃用离屏渲染。
 */

import { BrowserWindow, session } from 'electron';

/**
 * 抓取专用内存分区
 *
 * 不写 `persist:` 前缀 → 内存态会话，进程退出即丢，不落盘。
 * 与主窗口默认 session 隔离：资源拦截只对本分区生效，绝不影响用户正在看的页面。
 * 同一分区内 Cookie 共享，连续抓同一站点时反而更接近真实浏览行为。
 */
export const FETCH_PARTITION = 'fetch-agent';

/** 同时存在的抓取窗口上限（兼顾吞吐与内存，实测 2 个并行不会再拖垮重页面） */
const MAX_CONCURRENT_FETCH = 2;

/**
 * 排队等待上限
 *
 * 每个抓取任务自身有 25-30s 的兜底超时，理论上必然释放；
 * 这里再设一道闸，防止调用方异常时排队无限堆积。
 */
const QUEUE_WAIT_TIMEOUT_MS = 20000;

/**
 * 需要拦截的资源类型
 *
 * 只拦"与正文文本无关"的重资源：
 * - image  图片：正文提取读的是文本，<img> 元素存在与否不影响 innerText
 * - font   字体：同理，且字体文件动辄数百 KB
 * - media  音视频：完全无关，且会持续占带宽
 * stylesheet / script / xhr 必须放行：SPA 的正文靠它们渲染出来，拦了就拿不到内容。
 */
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'font', 'media']);

// ========== 资源拦截 ==========

/** 幂等标记：同一分区的拦截器只装一次 */
let blockerInstalled = false;

/**
 * 给抓取分区安装资源拦截器
 *
 * onBeforeRequest 只能为同一会话注册一个监听器（后注册的会覆盖先注册的），
 * 因此这里用模块级标记保证只安装一次。
 */
function installResourceBlocking(): void {
  if (blockerInstalled) return;
  // 先置位，避免并发调用时重复安装
  blockerInstalled = true;

  try {
    const fetchSession = session.fromPartition(FETCH_PARTITION);

    fetchSession.webRequest.onBeforeRequest((details, callback) => {
      if (BLOCKED_RESOURCE_TYPES.has(details.resourceType)) {
        callback({ cancel: true });
        return;
      }
      callback({});
    });
  } catch (err: any) {
    // 拦截器安装失败不该让抓取整体失败：退化为全量加载即可
    blockerInstalled = false;
    console.warn('[fetch-window] 资源拦截器安装失败，退化为全量加载:', err?.message || err);
  }
}

// ========== 并发闸门 ==========

/** 当前占用中的抓取窗口数 */
let activeCount = 0;

/** 排队等待者（FIFO，保证先到先得） */
interface Waiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}
const waitQueue: Waiter[] = [];

/**
 * 生成一次性释放函数
 *
 * 调用方可能在 finally 与超时回调里重复释放，这里做成幂等，
 * 避免计数器被多减（漏减会永久占死并发额度）。
 */
function makeReleaser(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseSlot();
  };
}

/** 释放一个名额：优先交给排队最久的等待者，否则归还计数 */
function releaseSlot(): void {
  const next = waitQueue.shift();
  if (next) {
    clearTimeout(next.timer);
    // 名额直接转交，activeCount 不变
    next.resolve(makeReleaser());
    return;
  }
  if (activeCount > 0) activeCount -= 1;
}

/**
 * 申请一个抓取窗口名额
 *
 * 拿到额度后才能创建 BrowserWindow；用完必须调用返回的 release。
 * @returns release 函数（幂等）
 * @throws 排队超时（QUEUE_WAIT_TIMEOUT_MS 内没拿到名额）
 */
export function acquireFetchSlot(): Promise<() => void> {
  if (activeCount < MAX_CONCURRENT_FETCH) {
    activeCount += 1;
    return Promise.resolve(makeReleaser());
  }

  return new Promise<() => void>((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = waitQueue.findIndex((w) => w.timer === timer);
      if (idx >= 0) waitQueue.splice(idx, 1);
      reject(new Error(`抓取任务排队超时（${QUEUE_WAIT_TIMEOUT_MS / 1000}s 内无空闲名额）`));
    }, QUEUE_WAIT_TIMEOUT_MS);

    waitQueue.push({ resolve, reject, timer });
  });
}

// ========== 窗口创建 ==========

/**
 * 创建一个隐藏的抓取窗口（已绑定专用分区并启用资源拦截）
 *
 * 配置要点：
 * - show: false + paintWhenInitiallyHidden: true —— 不显示但照常布局与绘制，
 *   innerText 依赖布局所以必须保持绘制（默认为 true，此处显式声明防止后续误改）
 * - backgroundThrottling: false —— 隐藏窗口的定时器默认会被降频到 1Hz，
 *   SPA 的首屏渲染会被拖慢；抓取场景本就要"尽快拿到正文"，故关闭
 * - sandbox + contextIsolation + 无 nodeIntegration —— 抓的是不可信外部页面，
 *   绝不能让页面脚本摸到 Node 能力
 */
export function createFetchWindow(): BrowserWindow {
  // 拦截器必须先装好再加载页面，否则首个页面的图片请求会漏网
  installResourceBlocking();

  return new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    // 隐藏但照常布局与绘制：innerText 依赖布局，必须保持绘制（默认 true，显式声明防误改）
    paintWhenInitiallyHidden: true,
    webPreferences: {
      partition: FETCH_PARTITION,
      backgroundThrottling: false,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
}
