# AIHUB (MuseHub)

[![Electron](https://img.shields.io/badge/Electron-35-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?logo=windows&logoColor=white)](#环境要求)
[![License](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Tests](https://img.shields.io/badge/Regression%20Tests-39%2F39%20Passing-16a34a.svg)](./tests/regression.test.js)

> **Muse 多号管理 + AI 账号社交矩阵工具**（Electron 35 · Windows）

![AIHUB Overview](./docs/images/hero-overview.png)

AIHUB 将多账号隔离 AI Agent（Muse / ChatGPT / Claude / DeepSeek / Gemini / Grok / 豆包）与 10+ 社交/视频矩阵浮窗整合至同一桌面工作台，提供独立的 Chromium Partition 隔离、指纹伪装、代理池多地区分配、多号共享技能仓库、主控防撞车台账、多 Muse DAG 创作画布、原生独立 OS 弹窗以及本地 SQLite 持久化。

- **终端用户完整操作手册**：[使用说明书.md](./使用说明书.md)
- **界面设计规范与 Token 说明**：[DESIGN.md](./DESIGN.md) · [`design/tokens.json`](./design/tokens.json)

---

## 功能海报一览

<table>
  <tr>
    <td align="center"><img src="./docs/images/features-overview.png" width="280" alt="核心功能全景"/><br/><sub>核心功能全景</sub></td>
    <td align="center"><img src="./docs/images/floating-matrix.png" width="280" alt="浮窗排列与社交矩阵"/><br/><sub>10+ 浮窗一键排列与社交矩阵</sub></td>
    <td align="center"><img src="./docs/images/protocol-engine.png" width="280" alt="协议引擎与主控协同"/><br/><sub>Muse 协议直连与主控协同</sub></td>
  </tr>
</table>

---

## 核心特性

- **多账号物理隔离**：每账号独立 `persist:<accountId>` 分区 + 独立代理（Clash / Tailscale / HTTP / SOCKS5）+ 独立浏览器指纹（UA / Canvas / WebGL / Audio / 时区 / WebRTC 防泄漏）+ 独立 Chromium 容器启动。
- **多号共享技能仓库**：内置本地技能库与批量导入中心，本地已装技能可一键复用调用，未装技能支持批量下发到多个 Muse 账号，告别重复安装配置。
- **Muse 原生 Noise 协议极速模式**：免渲染重网页即可直连流式对话、拉取历史消息、同步真实头像/额度/重置时间、图片高清灯箱与 `.webp → .png` 一键保存。
- **10+ 自由浮窗与指纹浏览器式一键排列**：四角缩放手柄、浮窗内子页覆盖层（点击链接不丢首页位置）、AI/社媒智能字号缩放、自适应平铺/自定义行列/级联排列。
- **主控指挥台与防撞车体系**：`🔗 主控自动总线`、按行一对一拆单自动查重、60 秒后台视频巡检、跨 Muse 共享选题台账、2×3 实时画面墙与 60fps 2D 办公室看板。
- **创作工作台（无限画布 DAG）**：可视化节点连线与多 Muse 分工流水线，内置短片故事、图生视频、30s 竖屏多镜头模板。
- **原生独立 OS 弹窗**：顶栏各业务模块（运行总览 / 协作 / 批次任务 / 复盘 / 审批 / 代理池 / 笔记本 / 创作工作台 / 设置）均可弹出为系统级独立窗口，支持拖至副屏。
- **SQLite 本地持久化与一键备份恢复**：基于 `<userData>/aihub.db` 存储核心配置与业务数据（兼容旧版 `musehub-config.json` 自动无损迁移与 JSON 镜像），同时提供 AES-256-GCM 全局加密备份与本地双向 MCP Server（12 个编排工具）。
- **4 套主题皮肤**：暖米白护眼（默认）、macOS 液态玻璃、macOS 钛金暗、visionOS 空间岛。

---

## 系统架构

```text
+------------------------------------------------------------------+
|                   Renderer Process (renderer/)                   |
|  index.html + styles.css + utils.js                              |
|  ├── app.js              主工作台、账号管理、主控指挥台、协议 UI    |
|  ├── stage-drag.js       自由浮窗、四角缩放、子页覆盖层、一键排列   |
|  ├── workbench-views.js  顶栏模块、独立 OS 弹窗、设置/备份/主题     |
|  ├── proxy-pool.js       代理池管理、订阅解析、地区多选与测速       |
|  ├── protocol-studio.js  全局笔记本、富文本气泡与工作流提案卡片     |
|  ├── creative-studio.js  无限画布 DAG 编辑器与多 Muse 分工执行      |
|  ├── studio-features.js  群聊接力、{{item}} 分片派单、模板库        |
|  ├── office-canvas.js    60fps 2D 办公室实时看板                   |
|  ├── batch-skills.js     技能中心（对话式/页面式批量装技能与技能库） |
|  ├── pro-tools.js        指纹体检、IP对齐时区、分屏预设、加密备份   |
|  └── ai-copilot.js       AI 管家抽屉与全局快捷翻译                 |
+------------------------------------------------------------------+
                       ▲  Context-Isolated IPC (preload.js)
                       ▼
+------------------------------------------------------------------+
|                     Main Process (electron/)                     |
|  ├── main.js             窗口生命周期、独立弹窗、Proxy/Cookie/IPC   |
|  ├── store.js            配置读写与状态管理                         |
|  ├── sqliteStore.js      SQLite 持久化、自动迁移、一键备份与恢复    |
|  ├── museNoiseClient.js  Muse 原生 Noise 协议客户端（流式收发）     |
|  ├── museProtocol.js     Muse 额度/重置时间解析与媒体转存           |
|  ├── proxyPool.js        Clash/VLESS/VMess/Trojan 订阅解析与测速    |
|  ├── fingerprint.js      独立设备指纹生成与时区/语言预设            |
|  ├── fingerprintPreload.js Webview 隔离预加载指纹注入脚本           |
|  ├── mcpServer.js        本地 127.0.0.1 双向 MCP Server (12 工具)   |
|  ├── desktopBridge.js    受控桌面 AI 窗口扫描与安全唤起             |
|  └── updater.js          自动更新检查与安装包更新 IPC               |
+------------------------------------------------------------------+
```

---

## 目录结构

```text
muse-hub/
├── electron/                    # Electron 主进程与核心协议/存储模块
│   ├── main.js                  # 主进程入口、IPC 路由、Session/Proxy 与独立弹窗
│   ├── preload.js               # 渲染进程安全桥接 API (window.musehub)
│   ├── store.js                 # 配置状态层
│   ├── sqliteStore.js           # SQLite 数据库引擎、迁移、备份与恢复
│   ├── museNoiseClient.js       # Muse 原生 Noise 协议通信客户端
│   ├── museProtocol.js          # Muse 额度查询与媒体下载转存
│   ├── proxyPool.js             # 代理订阅拉取、解析与 TCP Ping 测速
│   ├── fingerprint.js           # 浏览器指纹生成与地区时区映射
│   ├── fingerprintPreload.js    # <webview> 指纹与 WebRTC 防泄漏注入
│   ├── mcpServer.js             # 本地双向 MCP Server
│   ├── desktopBridge.js         # Windows 桌面 AI 窗口枚举与剪贴板唤起
│   └── updater.js               # 版本检查与自动更新模块
├── renderer/                    # 渲染进程界面与各业务模块
│   ├── index.html               # 主界面结构与弹窗模板
│   ├── styles.css               # 4 套主题变量与组件样式
│   ├── utils.js                 # 通用纯工具函数 (window.AIHUBUtils)
│   ├── app.js                   # 主控制器、账号/监控/巡检/台账/协议对话
│   ├── stage-drag.js            # 浮窗拖拽、四角缩放、Dock 与一键排列
│   ├── workbench-views.js       # 顶栏 9 大视图、独立弹窗与设置面板
│   ├── proxy-pool.js            # 代理池视图与地区多选分配
│   ├── protocol-studio.js       # 全局笔记本与协议富文本增强
│   ├── creative-studio.js       # 创作工作台 DAG 画布
│   ├── studio-features.js       # 群聊接力、分片派单与提示词模板
│   ├── office-canvas.js         # 2D 办公室看板 Canvas 渲染
│   ├── batch-skills.js          # 技能中心与本地 SKILL.md 扫描
│   ├── pro-tools.js             # 专业工具箱（体检/时区/预设/备份/提醒）
│   └── ai-copilot.js            # AI 管家与全局翻译
├── design/
│   └── tokens.json              # 标准 Design Tokens（可导入 Figma / Style Dictionary）
├── assets/                      # 应用图标、办公室工位与角色素材
├── tests/
│   └── regression.test.js       # 自动化回归测试（语法、IPC 对齐、SQLite 与协议单测）
├── DESIGN.md                    # 完整 UI 设计系统与组件规范
├── 使用说明书.md                 # 面向终端用户的完整使用手册与 FAQ
├── 启动AIHUB.bat                # Windows 一键启动脚本
├── 一键打包安装包.bat            # Windows 安装包一键构建脚本
└── package.json                 # 依赖与构建脚本配置
```

---

## 开发、测试与构建命令

### 环境要求
- **OS**：Windows 10 / 11 (x64)
- **Node.js**：v20+（推荐 v22 LTS）
- **Electron**：`^35.0.0`

### 1. 安装依赖与本地启动

```powershell
# 安装依赖
npm install

# 启动开发模式（或直接双击 启动AIHUB.bat）
npm start
```

### 2. 运行自动化回归测试

```powershell
# 运行全量回归测试（含全文件语法检查、IPC 对齐、SQLite 迁移/备份恢复与协议解析单测）
npm test
# 或直接执行
node tests/regression.test.js
```

### 3. 打包 Windows 安装包

```powershell
# 仅打包免安装目录（用于快速本地验证）
npm run pack:dir

# 构建 NSIS 安装包，输出到 dist-installer/
npm run dist:win
```

也可直接双击项目根目录下的 **`一键打包安装包.bat`**，脚本会自动执行 `npm.cmd run dist:win` 并在构建完成后自动打开 `dist-installer` 目录。

---

## 数据目录与安全说明

- **默认数据目录**：`%APPDATA%\muse-hub`（含 SQLite 数据库 `aihub.db`、JSON 镜像备份与各账号独立 `Partitions/`）。支持通过 `%APPDATA%\muse-hub-path.json` 指向其他磁盘目录。
- **凭据安全**：代理认证凭据优先通过 Electron `safeStorage` 系统级加密存储；全局备份支持 AES-256-GCM 密码加密。
- **本地安全边界**：本地 MCP Server 仅监听 `127.0.0.1` 并强制 Bearer Token 鉴权；桌面 AI 联动仅通过「剪贴板 + 窗口唤起」完成，不执行任何静默 Shell 命令。

---

## 致谢与免责声明

- **致谢**：本项目在交互与协议探索过程中借鉴了「叠号」及 GitHub 开源社区的多项优秀思路，感谢开源生态的启发。
- **免责声明**：本软件仅供个人学习、多账号效率管理与合规创作使用。请严格遵守各 AI 及社交平台的服务条款与当地法律法规，因违规使用产生的风险由使用者自行承担。
- **开源协议**：本项目基于 [MIT License](./LICENSE) 开源。
