# KikoAI Agent

面向个人知识管理与长期协作的桌面智能体。基于 Electron + Vue 3 + TypeScript 构建，
数据保存在本地 SQLite，模型服务通过 OpenAI 兼容接口接入（DeepSeek、通义千问、智谱、OpenAI、Ollama 等）。

## 功能模块

工具箱中的扩展模块可自由启停，启用的模块会出现在侧边栏，同时作为 Agent 可调用的能力：

- 长期记忆与知识库（本地检索索引，Agent 对话中可引用）
- 笔记仓库（Markdown 文件，直接读写本地目录）
- 待办清单 / 备忘录 / 定时任务 / 心跳（Agent 主动检查与提醒）
- 内置浏览器、视觉识别、远程会话
- MCP 客户端、快捷指令、AI 应用运行时
- 仪表盘：聚合各模块状态的只读概览

## 开发

需要 Node.js 18 及以上（建议 20 LTS），Windows 或 macOS。

```bash
npm install       # 安装依赖（会自动 rebuild sqlite3 原生模块）
npm run dev       # 同时启动 Vite 与 Electron
npm run build     # 类型检查 + 前端构建 + 主进程编译 + 打包
```

## 技术栈

Electron 29、Vue 3、TypeScript、Vite、Pinia、SQLite（sqlite3）、MCP SDK。

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源，Copyright 2026 MOAONO。

本仓库为**完全免费版本**，不包含激活码、试用期或付费校验等商业化授权模块，
所有已注册功能对全部用户开放。授权模块的移除说明见
[OPEN-SOURCE-NOTICE.md](OPEN-SOURCE-NOTICE.md)。
