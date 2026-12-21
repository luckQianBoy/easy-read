# 易读（EasyRead）iOS 免费自签安装与 Windows 续期指南

本指南用于在 **Windows 电脑**上使用**免费 Apple ID** 将「易读」离线独立安装包（`.ipa`）安装到新 iPhone/iPad 设备，并配置后续 7 天自动续期（不丢书架、书源和阅读进度）。

---

## 一、已准备好的材料清单

直接 `git pull` 拉取本仓库后，以下材料已在仓库内就绪：

| 材料 | 路径 / 来源 | 说明 |
| --- | --- | --- |
| 离线独立 Release 安装包 | [`releases/EasyRead-1.0.0.ipa`](../releases/EasyRead-1.0.0.ipa) | 无签名真机 Release 包（已内置 JS Bundle、新图标、桌面名「易读」、原生仿真翻页 `EasyPageCurl`、SQLite 与离线听书） |
| 固定 Bundle ID | `com.thousander.easyread` | 已与 [`app.json`](../app.json) 对齐 |
| 最低系统要求 | iOS 16.4+ | 本地原生模块与 Expo SDK 58 要求 |
| 免费 Apple ID | 你自己的普通 Apple 账号 | 无需付费 \$99/年开发者账号；免费账号限制：**单次签名有效期 7 天、最多同时装 3 个自签 App** |
| 数据线 | USB-C / Lightning 数据线 | 首次安装与开启 Wi-Fi 同步时需要 |

### Windows 端需要下载安装的 3 个工具

全部可在 [Sideloadly 官网](https://sideloadly.io/) 下载页获取（**强烈注意：iTunes 和 iCloud 必须安装官网 `.exe` 版，绝对不要装微软商店 Microsoft Store 版**）：

1. **iTunes（Windows 64-bit 官方 `.exe` 版）** — Sideloadly 官网下载页下方自带苹果官方直链
2. **iCloud（Windows 官方 `.exe` 版）** — 同上，装上提供驱动即可（不用登录）
3. **Sideloadly（Windows 64-bit）** — 免费自签与 Wi-Fi 自动续期主工具

---

## 二、Windows 首次安装到新 iOS 设备

### 第 1 步：安装驱动并开启 Wi-Fi 同步
1. 在 Windows 上依次安装官网版 **iTunes**、**iCloud** 和 **Sideloadly**。
2. 用数据线将 iPhone 连接到 Windows，解锁手机并在弹框点 **「信任此电脑」**。
3. 打开一次 **iTunes**，点左上角手机图标进入设备页 → 勾选 **「通过 Wi-Fi 与此 iPhone 同步」** → 点击右下角 **「应用」**（这是后续免插线 Wi-Fi 自动续期的关键）。

### 第 2 步：在 iPhone 上开启开发者模式
1. 打开 iPhone **设置 → 隐私与安全性**，滑到最底部点 **开发者模式**。
2. 打开开关，按提示 **重新启动** iPhone。
3. 重启解锁后在弹窗点 **打开** 并输入锁屏密码。

> 如果手机里之前用 Mac 的 Xcode 装过旧版且没有重要数据，建议先卸载掉旧版，直接用 Windows 的 Sideloadly 全新安装，后续自动续期最干净。

### 第 3 步：使用 Sideloadly 签名安装
1. 打开 **Sideloadly**，确认 **iDevice** 一栏已识别出你的 iPhone。
2. 将仓库里的 `releases/EasyRead-1.0.0.ipa` 拖进左侧 **IPA** 框中。
3. 在 **Apple ID** 框输入你的免费 Apple ID。
4. 点开下方的 **Advanced Options**：
   - 勾选 **Automatic Refresh / Enable Wi-Fi sideloading**（开启到期自动续期）。
   - **如果手机上已有之前用 Xcode 装的「易读」且想保留原数据直接覆盖续签**：取消勾选 **Use automatic bundle ID**，确保签名后的 Bundle ID 仍为 `com.thousander.easyread`，并使用**同一个 Apple ID**。
   - **如果是新设备或全新安装**：保持默认即可。
5. 点击 **Start**，首次会提示输入 Apple ID 密码及苹果 6 位双重验证码；等底部进度条显示 **`Done.`** 即安装完成。

### 第 4 步：在 iPhone 上信任开发者证书
1. 打开 iPhone **设置 → 通用 → VPN 与设备管理**。
2. 点击你的 Apple ID 开发者账号 → 点击 **信任**。
3. 回到桌面即可离线打开 **「易读」** 使用（无需连接电脑）。

---

## 三、后续 7 天自动续期（不丢数据）

### 方式 A：Sideloadly 自动 Wi-Fi 续期（默认推荐）
- 安装完成后，Windows 右下角系统托盘会自动常驻 **Sideloadly Daemon**（默认开机自启）。
- 只要满足以下条件，7 天到期前 Sideloadly 会自动帮你静默续签：
  1. iPhone 和 Windows 电脑连在**同一个 Wi-Fi**；
  2. Windows 开着且右下角托盘里的 Sideloadly Daemon 在运行。
- **手动立即续期**：右键托盘里的 Sideloadly 图标 → 点击对应设备下的 **Refresh**，或者插上数据线重新拖入同一个 `.ipa`、使用同一个 Apple ID 点 **Start** 覆盖安装即可。
- **数据保留原则**：只要**不卸载 App**，且续签时 **Apple ID 与 Bundle ID 与原来一致**，书架、书源、本地导入的书籍、阅读进度和缓存都会 **100% 保留**。

### 方式 B：备选方案 —— SideStore（纯手机免电脑续期）
如果你平时不常开 Windows 电脑，也可以改用 **SideStore**：
1. 首次在 Windows 上用 AltServer / Sideloadly 将 SideStore 装到 iPhone，并按 SideStore 官网指引在手机配置本地回环 VPN（如 StosVPN）。
2. 将 `releases/EasyRead-1.0.0.ipa` 发送到 iPhone，在 SideStore 中导入安装。
3. 以后每 7 天内只需在 iPhone 上打开回环 VPN + SideStore 点一次 **Refresh**，即可完全脱离电脑独立续期（注意 SideStore 会占 3 个免费名额中的 1 个）。

---

## 四、给其他新 iPhone / iPad 安装

只需把新设备插上 Windows 电脑：
1. 新设备开启 **开发者模式** 并信任电脑；
2. 打开 Sideloadly → 在 **iDevice** 下拉框选中新设备 → 拖入同一份 `releases/EasyRead-1.0.0.ipa` → 填免费 Apple ID 点 **Start**；
3. 在新设备的 **设置 → 通用 → VPN 与设备管理** 中信任证书即可。

---

## 五、常见问题排查

- **Sideloadly 提示找不到设备 / 驱动异常**：检查是否误装了微软商店版 iTunes/iCloud；卸载商店版，改用 Sideloadly 官网提供的苹果官方 `.exe` 安装包，重启电脑后再插线。
- **超过 7 天没续期打不开（闪退）**：**千万不要卸载 App**！直接插线连 Windows，用同一个 Apple ID 和同一份 `.ipa` 重新点一次 **Start** 覆盖签名，即可恢复打开且原有数据全在。
- **提示 `Maximum number of apps for free development profiles has been reached`**：免费 Apple ID 同时最多装 3 个自签 App，删掉手机上不用的其他自签 App 后重试。
- **提示 `Guru Meditation` / 苹果登录报错**：通常需要开启网络代理或检查 Apple ID 密码/双重验证；如提示需先在网页登录同意条款，用浏览器登录一次 https://appleid.apple.com 后再试。

---

## 六、后续代码更新后在 Mac 重新打包（备忘）

在 macOS 上修改完代码后，在项目根目录执行一键打包脚本即可重新生成最新的无签名 `.ipa`：

```bash
chmod +x scripts/build-unsigned-ipa.sh
./scripts/build-unsigned-ipa.sh
```

脚本会自动完成 `expo prebuild` → `pod install` → 无签名 `Release` 真机编译 → 输出最新包到 `releases/EasyRead-<version>.ipa`。提交推送后，回家在 Windows 拉取最新 `.ipa` 用 Sideloadly 覆盖安装即可升级版本且保留全部数据。
