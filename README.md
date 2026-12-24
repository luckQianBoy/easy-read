# ✨ 闪耀之书（EasyRead）

> *「相信的心就是你的魔法」*

一款面向 **iOS（兼顾 Android / Web）** 的开源移动小说与漫画阅读器，基于 **Expo SDK 58 + React Native 0.88** 构建。支持本地 TXT 导入、**Legado 3.0 书源**、**Venera JS 漫画源**、定期源订阅、三引擎后台情感听书、灵动岛/锁屏实时滚句歌词与整章进度拖拽，以及原生级仿真翻页体验。

---

## ✨ 核心功能

### 1. 书架、搜索与「精选」发现页
- **双视图书架 & 阅读历史**：支持宫格 / 列表切换、导入本地 `.txt` 自动识别章节目录、独立阅读历史记录；未加书架的在线书籍阅读满 5 分钟退出时智能提示加入书架。
- **「精选」发现页（小说 / 漫画双模式）**：
  - 支持 **精选 / 排行 / 标准分类 / 书荒盲盒** 四大频道，切换顶部「小说 / 漫画」标签自动回到精选。
  - **统一标准分类**：自动归一化书源原始杂乱标签，按玄幻、仙侠、都市、历史、科幻、悬疑、轻小说、言情、游戏、完本等标准分类聚合。
  - **跨源不重复「书荒盲盒」**：汇总多频道跨源书池随机抽选，抽取不重复。
  - **国内直连优先与竞速缓存**：无 VPN 国内直连源优先排序 + 6 源并发竞速 + SQLite 持久化记录可用延迟与上次所选书源；支持无按钮无限下滑自动加载下一页。
- **全网聚合搜书 & 稳定换源**：并发检索全部启用书源、按相关性与延迟聚合，支持阅读器内「一键换源」（稳定排序不闪烁，自动定位当前源并按章节名智能对齐进度）。

### 2. 沉浸式小说与漫画阅读器
- **番茄风一体沉浸页眉 / 页脚**：阅读时自动隐藏顶部系统状态栏，屏幕边缘与正文 100% 同一纸色融合；左上角常驻当前章节名，左下角显示 `章/总章 · 百分比`，右下角显示整分钟同步时钟与原生真实电量图标。
- **小说多模式翻页与精细排版**：
  - 5 种翻页模式：**仿真（iOS 原生 `EasyPageCurl` `UIPageViewController` / Skia 3D 圆柱卷页）**、覆盖、平移、上下滚动、无动画。
  - **上下滚动自动切章与精准锚点**：滑到底部继续上拉翻到下一章，顶部下拉回上一章自动定位到上一章末尾，配轻量触感震动与猫猫颜文字提示。
  - **4 套主题 · 4 款字体 · 独立亮度条 · 音量键翻页**：支持羊皮纸 / 默认白 / 护眼绿 / 深色夜间、系统默认 / 雅致宋体 / 温润楷体 / 圆润黑体（全 5 种翻页模式与原生仿真同步重排）、App 内柔和调光条（含一键跟随系统）、以及单手物理音量键翻页（听书时自动交还系统调音量）。
  - **目录搜索与秒跳**：目录顶部支持按章号/话数或标题关键词实时高亮过滤，支持一键定位当前章与正序/倒序切换。
  - **智能排版清洗与防乱码**：自动修复网页 HTML `<p>` 内源码折行断词与全角/半角空格粘连分段，内置 23,940 字纯 JS **GBK 解码器**彻底杜绝老书源中文乱码；支持自定义正文正则净化规则。
- **漫画阅读、反混淆还原与按话离线缓存**：
  - 支持条漫竖滑 / 横向翻页、双指缩放 / 双击放大、横竖屏切换。
  - 内置 **Skia 离屏图像还原引擎**：自动解析并还原禁漫天堂（`jm.js`）纵向切块打乱混淆图片。
  - **按话离线缓存高清漫图**：支持勾选指定话数 / 缓存后 10 话 / 缓存全本，禁漫加密图在离线缓存时直接反混淆成成品图落盘，实时显示已离线话数、图片张数与磁盘占用。
- **小说离线缓存与 iOS 容器路径自愈**：
  - 小说阅读时后台自动预读后 **5 章**，支持「缓存后 50 章 / 缓存全文」与单书清理；内置 iOS 沙箱容器 UUID 迁移路径自愈机制，重签或覆盖安装后本地 TXT、初始书与离线缓存永不失效。

### 3. 三引擎后台情感听书、定时关闭 & 锁屏/灵动岛实时歌词
- **三语音引擎自由切换**：
  - **微软 Edge 免费情感语音**（免注册、免绑卡、免费使用晓晓 / 云希 / 云健 / 晓伊 / 云扬 / 云夏 / 晓北 / 晓妮等神经网络音色）。
  - **Azure 官方情感语音**（支持自定义 Key / Region 及旁白、温柔、激昂等情感风格）。
  - **iOS 系统离线语音（AVSpeech）**（自动过滤 iOS `super-compact` 异常音色，无网可用）。
- **整章语义分块断句**：脱离屏幕虚拟分页，直接按整章完整自然段与句末标点语义成组（短中段整段合成、超长段平滑切块），彻底杜绝跨页/折行断词；支持跨行精准高亮、自动翻页与滚屏跟随，从当前所见段落起播。
- **触感语速滑块**：支持 `0.60x – 2.50x`（`0.05x` 精度）拖动实时预览、每 `0.1x` 轻微震动、松手生效、`−/+` 微调与 `0.8x / 1.0x / 1.2x / 1.5x / 2.0x` 快捷档位；听书面板展开时自动锁定 iOS 边缘右滑返回，防止调速误触退出。
- **睡眠定时关闭（按时长 / 按章节）**：支持 `15 / 30 / 45 / 60 / 90 分钟`、5–120 分钟自定义滑块、`+10 分钟` 快捷加时，以及「播完本章 / 2 章 / 3 章」按章停播；支持「播完当前句再停止」，倒计时实时同步在顶栏、听书面板与悬浮听书条。
- **原生 `EasyNowPlaying` 锁屏 & 灵动岛实时歌词**：
  - 复用系统「正在播放」通道（零 Widget 扩展、不额外占用免费 Apple ID 名额、完全兼容 Sideloadly / AltStore）。
  - 锁屏媒体卡片与长按灵动岛展开态**按音频进度实时逐句滚动当前朗读文字**，自动缓存并展示书籍封面。
  - 支持 **0% – 100% 整章进度条任意拖拽**（正文高亮同步跳转）以及锁屏 **⏮ 上一段 / ⏭ 下一段 / ⏸ 暂停 / ▶ 继续** 控制。
- **熄屏长听不断播保护**：原生静音保活轨防止 iOS 后台挂起进程、音频中断与媒体服务重置自愈、Edge WebSocket 每 4 分钟主动轮换防静默半开、同步零延迟切章接力（`< 20ms`）、下一章开头 5 段提前预合成到本地、章节网络波动自动退避重试与播放看门狗自愈。

### 4. 双协议书源、定期订阅与一键精简
- **Legado 3.0 + Venera JS 双协议**：
  - Legado 规则支持 CSS / Jsoup 简写、JSONPath、Regex（含 `###` 精准提取）、严格模式隔离 `@js:` 沙箱（防全局 `URL` 污染）。
  - Venera 运行时支持 `index.json` 仓库批量导入、账号登录态与分流配置持久化、内置纯 JS AES / MD5 / HMAC 加密库。
- **内置全量定期订阅**：
  - 预置 **Tickmao 扩充小说源**（约 1044 条，已完整包含精选）与 **Venera 漫画源**（中文直连 64 源 + 官方库 33 源全量同步，含 `Picacg` 哔咔漫画与 `jm` 禁漫天堂，重复源自动保留直连修复版），支持按天 / 3 天 / 每周自动静默更新并保留账号登录态。
- **书源健康检测与一键精简**：
  - 支持全量 / 单组并发连通性测速、分组一键全开/全关、单源链路调试日志。
  - **一键「精简」**：自动清理已测失效源与停用源、按域名/源 Key 去重（优先保留已登录和延迟最低副本），支持合并为 **1 组（精选书源）** 或 **2 组（精选小说源 / 精选漫画源）**。
  - **删除与订阅自动联动**：删除单个源、删整组或精简合并后，订阅数量实时更新，已删空分组的关联订阅自动取消。

### 5. 专属视觉、昼夜开屏与戴安娜魔法研习记录
- 戴安娜主题 App 图标，搭配全屏昼夜动态开屏插画（`06:00–18:59` 晨光魔法书阁 / `19:00–05:59` 星夜图书馆，底部展示「相信的心就是你的魔法」，轻点可跳过）。
- **戴安娜 · 魔法研习记录**：SQLite 本地无感统计每日看书与听书时长（含熄屏听书），展示连续研习打卡天数、戴安娜动态评语、近 7 天双色堆叠柱状图与本周最沉迷作品排行。

---

## 🛠 技术栈与原生模块

| 类别 | 技术选型 |
| :--- | :--- |
| 框架与路由 | Expo SDK 58 (`~58.1.4`) · React Native `0.88.2` · React `19.3` · Expo Router |
| 状态与存储 | Zustand · `expo-sqlite` · `expo-file-system` |
| 图形与动效 | `@shopify/react-native-skia` · `react-native-reanimated` · `react-native-gesture-handler` · `expo-image` |
| 音频与语音 | `expo-audio` · `expo-speech` · Microsoft Edge Read-Aloud WebSocket DRM v2 · Azure Speech SSML |
| 解析与加密 | `htmlparser2` · `css-select` · `domutils` · 纯 JS GBK 解码器 · 纯 JS AES/MD5/HMAC |
| 本地 iOS 原生模块 | [`modules/easy-page-curl`](./modules/easy-page-curl)（原生仿真翻页与多字体）· [`modules/easy-now-playing`](./modules/easy-now-playing)（整章锁屏进度条、静音保活、音量键翻页与真实电量） |
| 质量保障 | TypeScript `6.0` · ESLint (React Compiler) · Vitest（80 项单元测试） |

---

## 📂 目录结构

```text
easy-read/
├── app.json                          # Expo 配置（应用名「闪耀之书」、图标、昼夜开屏、后台音频与 ATS）
├── assets/images/                    # App 图标与日/夜全屏开屏插画
├── modules/
│   ├── easy-page-curl/               # iOS 原生 UIPageViewController(.pageCurl) 仿真翻页模块
│   └── easy-now-playing/             # iOS 原生 MPNowPlayingInfoCenter 整章拖动与切段模块
├── releases/
│   └── EasyRead-1.0.0.ipa            # 预构建的无签名 iOS Release 真机安装包（可直接自签安装）
├── docs/
│   └── IOS_SIDELOAD_WINDOWS.md       # Windows / macOS 自签安装与同 Wi-Fi 自动续签指南
├── src/
│   ├── app/                          # Expo Router 页面（书架 / 精选 / 搜索 / 书源 / 设置 / 历史 / 研习统计 / 阅读器）
│   ├── components/                   # 阅读器舞台、HUD、触感语速滑块、开屏浮层、封面组件
│   ├── db/                           # SQLite 数据库与本地章节文件缓存
│   ├── engine/                       # Legado / Venera 引擎、精选服务、书源测速/精简/订阅、三引擎 TTS
│   ├── parsers/                      # TXT 分章解析、CoreText 分页与整章语义 TTS 分块
│   ├── store/                        # Zustand 书架/书源/订阅与阅读器设置状态管理
│   └── utils/                        # 纯 JS GBK 解码、禁漫图片反混淆、锁屏歌词与时间轴、上下翻页手势
└── tests/                            # Vitest 单元测试套件
```

---

## 🚀 开发与运行

### 1. 安装依赖与启动开发服

```bash
npm install
npx expo start
```

> 本项目包含本地 Swift 原生模块（`EasyPageCurl`、`EasyNowPlaying`）及 Skia，推荐使用 **Development Build** 或真机编译运行（而非 Expo Go）：

```bash
# iOS 真机 / 模拟器开发构建（需 macOS + Xcode）
npx expo run:ios

# 或打开生成的 Xcode 工作区
open ios/app.xcworkspace
```

### 2. 类型检查、代码规范与单元测试

```bash
npx tsc --noEmit
npx expo lint
npm test
```

---

## 📱 iOS 真机安装与自签

仓库 [`releases/EasyRead-1.0.0.ipa`](./releases/EasyRead-1.0.0.ipa) 提供已打包好的**无签名 Release 离线 `.ipa`**（内置完整 `main.jsbundle`，无需连接 Metro）：

- **Windows / macOS 使用 Sideloadly 或 AltStore / SideStore 自签安装与 Wi-Fi 自动续签**：详见 [`docs/IOS_SIDELOAD_WINDOWS.md`](./docs/IOS_SIDELOAD_WINDOWS.md)。
- **macOS 重新编译无签名 Release `.ipa`**：
  ```bash
  npx expo prebuild --platform ios --clean --no-install
  pod install --project-directory=ios
  xcodebuild -workspace ios/app.xcworkspace -scheme app -configuration Release \
    -sdk iphoneos -derivedDataPath ios/build \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY=
  ```
