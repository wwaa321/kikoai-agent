# Electron 打包常见问题排查与解决指南

本指南汇总了 KikoAI Plus 项目开发过程中遇到的典型打包问题及其解决方案，特别是关于 **SQLite 原生模块编译**、**Windows 签名工具下载失败** 以及 **白屏问题** 的处理。

## 1. 为什么我的 Electron 项目只能生成 `win-unpacked` 而无法生成 `.exe` 安装包？

这是一个非常经典的问题，通常由以下两个原因导致：

### 原因一：缺少明确的构建目标配置
`electron-builder` 需要明确的指令才会生成安装程序（Setup.exe）。如果配置缺失，它可能默认只执行解压测试。

**解决方案**：
在 `package.json` 的 `build` 字段中，明确指定 Windows 平台的 `target` 为 `nsis`。

```json
"build": {
  "win": {
    "target": "nsis"
  }
}
```

### 原因二：辅助工具 `winCodeSign` 下载失败
即使你没有购买数字签名证书，打包工具仍然需要下载一个名为 `winCodeSign` 的工具包（包含 `rcedit.exe`），用于给 `.exe` 文件修改图标、写入版本号和元数据。
*   **现象**：在国内网络环境下，这个工具包经常下载超时或失败，导致打包流程中断。
*   **误解**：开发者常误以为是自己没有签名证书导致报错。
*   **解决**：使用手动下载 + 本地缓存的技巧（详见下文第 3 点）。

---

## 2. 解决 SQLite3 原生模块编译错误

SQLite3 是原生 C++ 模块，默认会在打包时尝试重新编译（rebuild），这需要 Python 和 Visual Studio 环境。如果环境缺失，打包会报错。

**报错示例**：
```
npm error gyp ERR! find Python - "python" could not be run
npm error gyp ERR! find Python You need to install the latest version of Python.
```

**解决方案**：
1.  **禁用自动编译**：在 `package.json` 的 `build` 配置中设置 `"npmRebuild": false`。
2.  **使用预编译二进制**：添加一个专用脚本，手动下载适配 Electron 版本的预编译文件。

在 `package.json` 中添加：
```json
"scripts": {
  "fix:sqlite": "cd node_modules/sqlite3 && npx prebuild-install --runtime napi --target 6"
}
```
打包前运行一次：`npm run fix:sqlite`。

---

## 3. 解决 `winCodeSign` / `nsis` 下载失败问题（离线/缓存方案）

当构建日志卡在 `downloading winCodeSign...` 或报错权限不足时，使用此方案。

**步骤**：
1.  **手动下载资源**：
    *   winCodeSign: `https://npmmirror.com/mirrors/electron-builder-binaries/winCodeSign-2.6.0/winCodeSign-2.6.0.7z`
    *   nsis: `https://npmmirror.com/mirrors/electron-builder-binaries/nsis-3.0.4.1/nsis-3.0.4.1.7z`
    *   （版本号可能随 electron-builder 版本变化，请查看报错日志中的 URL）

2.  **解压到项目目录**：
    *   在项目根目录创建 `.cache` 文件夹。
    *   创建子目录 `.cache/winCodeSign` 和 `.cache/nsis`。
    *   将下载的 `.7z` 文件解压进去，确保路径结构正确（例如：`.cache/winCodeSign/winCodeSign-2.6.0/rcedit.exe`）。

3.  **配置环境变量强制使用本地缓存**：
    *   安装 `cross-env`：`npm install cross-env -D`
    *   修改 `package.json` 的打包命令：

```json
"scripts": {
  "build": "cross-env ELECTRON_BUILDER_CACHE=./.cache vue-tsc && vite build && electron-builder"
}
```

---

## 4. 打包后程序打开白屏（无界面）

**原因**：
代码中加载页面的逻辑没有正确区分“开发环境”和“生产环境”。如果在生产环境中仍然尝试加载 `localhost` 地址，就会导致连接失败而白屏。

**错误代码**：
```typescript
// 错误：字符串 'http://...' 永远为真，导致生产环境也去连 localhost
if (process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173') {
  win.loadURL('http://localhost:5173');
}
```

**正确代码**：
```typescript
if (process.env.VITE_DEV_SERVER_URL) {
  // 开发环境：加载 Vite 服务
  win.loadURL(process.env.VITE_DEV_SERVER_URL);
  win.webContents.openDevTools();
} else {
  // 生产环境：加载本地打包好的 HTML 文件
  win.loadFile(path.join(__dirname, '../dist/index.html'));
}
```

---

## 5. 总结：完整的 `package.json` 参考

```json
{
  "scripts": {
    "dev": "concurrently \"npm run dev:vite\" \"npm run dev:electron\"",
    "build": "cross-env ELECTRON_BUILDER_CACHE=./.cache vue-tsc && vite build && tsc -p electron/tsconfig.json && electron-builder",
    "fix:sqlite": "cd node_modules/sqlite3 && npx prebuild-install --runtime napi --target 6"
  },
  "build": {
    "appId": "com.kikoai.plus",
    "productName": "KikoAI Plus",
    "npmRebuild": false,
    "directories": {
      "output": "release"
    },
    "win": {
      "target": "nsis"
    }
  }
}
```
