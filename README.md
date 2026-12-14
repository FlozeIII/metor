# Metor

纯本地、极轻常驻的 Windows 桌面 AI 额度与消耗小组件（基于 **Tauri v2 + React + TypeScript**），专为现代桌面（如 PearUI / macOS 风格浅色玻璃桌面）设计。

## 核心特性

- **三形态极简悬浮与 PearUI 原生融合**：
  - **PearUI 菜单栏原生融合（v1.6.8+）**：原生原子直写 `%LOCALAPPDATA%\PearUI\widgets\metor.json` 并自动注册 `metor://` 协议与单实例唤醒，平时完全隐藏独立胶囊；点击 PearUI 顶栏状态项即可在鼠标正下方丝滑弹出精简面板，支持 3 种顶栏展示模板与旧外挂脚本一键迁移。
  - **独立顶栏下拉模式**：未安装 PearUI 时可收缩为顶栏下方圆角浅白玻璃小胶囊（`● ¥41.41`），点一下正下方浮出完整面板，点外部或按 `Esc` 自动收起。
  - **桌面常驻卡片模式**：自由拖放至桌面任意位置并自动记忆坐标，支持一键切换「晴空浅白玻璃 / 夜幕深色玻璃」及「始终置顶 / 普通层级」。
- **14 类开箱即用平台 + 万能自定义扩展**：

| 分类 | 平台 | 采集方式 |
| :--- | :--- | :--- |
| **API 计费与中转站** | **DeepSeek / DeepSeek Harness** | 官方余额接口（自动兼容 `/anthropic`、`/v1` 路径及中转站回退） |
| **API 计费与中转站** | **硅基流动（SiliconFlow）** | 官方 `/v1/user/info`（支持国内站 CNY / 国际站 USD） |
| **API 计费与中转站** | **Moonshot / Kimi** | 官方 `/v1/users/me/balance`（支持 `.cn` 人民币 / `.ai` 美元） |
| **API 计费与中转站** | **OpenRouter** | 官方 `credits` / `key` 接口 |
| **API 计费与中转站** | **OpenAI API** | Admin Key 官方本月 Costs API 账单 / 普通 Key 健康与限流监测 |
| **API 计费与中转站** | **New API / One API 中转站** | API Key 账单接口 & Access Token + User ID 双模式 |
| **万能扩展** | **自定义 HTTP / JSON 接口** | 填任意 URL + 鉴权头 + JSON 取值路径（如 `data.balance`），零代码扩展 |
| **AI 编程工具（免 Key）** | **Claude Code** | 只读扫描 `~/.claude/projects`，自动识别 DeepSeek / 中转 / Anthropic 后端 |
| **AI 编程工具（免 Key）** | **Antigravity** | 只读解析 `~/.gemini/antigravity/brain` 公开会话日志统计 5h / 日 / 周用量 |
| **AI 编程工具（免 Key）** | **Codex CLI** | 只读扫描 `~/.codex/sessions` 会话日志统计 5h / 日 / 周 Token 消耗 |
| **AI 编程工具（免 Key）** | **Qwen Code（千问订阅）** | 只读扫描 `~/.qwen/usage/token-usage-*.jsonl` 统计 5h / 日 / 周 / 月 Token 消耗 |
| **订阅官方额度（免 Key）** | **千问 Token Plan（个人版）** | 通过阿里云百炼官方 CLI（`bl`）后台静默获取 5h / 周 / 月官方精确百分比与重置倒计时 |
| **AI 编程工具（免 Key）** | **Gemini CLI** | 只读读取 `~/.gemini` 登录态与本地会话请求计数 |
| **API 状态监测** | **Gemini API / AI Studio** | 密钥连通性、响应延迟与 429 限流监测 |

- **零明文密钥与开机自启**：所有 API Key 加密存储在 Windows 凭据管理器中；支持本机配置自动探测（经用户授权后导入）、SQLite 本地快照与趋势图、多币种汇率换算、低余额桌面/Webhook 提醒及 Windows 开机自启。

## 本地开发与正式打包

> **下载提示**：个人开源项目暂未购买商业代码签名证书，从 [Releases](https://github.com/FlozeIII/metor/releases) 下载首次运行如遇 Windows SmartScreen 提示，点击「更多信息 → 仍要运行」即可；如遇 `AppData` 写入受限，可直接使用绿色免安装版 `*_portable.exe`。

前置环境：Node.js 20+、pnpm、Rust 工具链（Windows 需安装 Visual Studio C++ 生成工具）。

```powershell
# 安装前端依赖
pnpm install

# 启动开发调试模式
pnpm tauri dev

# 打包正式独立版与 Windows 安装包（.exe / .msi）
pnpm tauri build
```

打包产物位于：
- 独立可执行程序：`src-tauri/target/release/metor.exe`
- Windows 安装包：`src-tauri/target/release/bundle/nsis/` 与 `msi/`

## 开源扩展：如何新增一个 AI 平台适配器

Metor 采用「Rust 轻底座 + TypeScript 适配层」架构，新增平台只需两步（无需编写 Rust）：

1. 在 `src/providers/` 下新建适配器文件，实现 `ProviderAdapter` 接口。
2. 在 `src/providers/registry.ts` 中注册适配器，并在 `src/types/quota.ts` 补充 `ProviderId`。

## License

[MIT](./LICENSE)
