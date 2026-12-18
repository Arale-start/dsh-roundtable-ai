# 圆桌ai · DeepSeek Harness 插件

`dsh-roundtable-ai` 把「AI 圆桌」搬进 DeepSeek Harness：在侧边栏打开原生圆桌面板，把多个 OpenAI 兼容模型放进固定座位，支持并行圆桌、项目组（规划 → 并行执行 → 验收 → 返工 → 汇总）与辩论会；同时把座位管理、项目组/辩论会问答注册为 Harness 可调用工具。

> 本仓库只包含 DSH 插件（含其内置前端与 vendored app），不包含独立 Web 应用。完整说明、版本记录、开发日志与设计 PPT 仍在整理审阅，之后补充。

## 一键安装

### 方式 A：一行 PowerShell（推荐）

在 Windows PowerShell 中执行：

```powershell
irm https://raw.githubusercontent.com/Arale-start/dsh-roundtable-ai/main/install.ps1 | iex
```

脚本会找到本机 DeepSeek Harness 的 `dsh` 命令，把 `dsh-roundtable-ai` 安装到你的 DSH profile（默认 `desktop`，已设置 `DSH_PROFILE` 时用当前 profile），并把插件加入该 profile 的 bundle 列表。执行完成后**重启 DeepSeek Harness**（或刷新插件页），侧边栏会出现「圆桌ai」。

安装走的是 GitHub 源码包下载，**不需要本机安装 git**。

自定义 profile：

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Arale-start/dsh-roundtable-ai/main/install.ps1))) -ProfileName desktop
```

### 方式 B：DSH CLI 一行命令

如果 `dsh` 已在 PATH 中：

```powershell
dsh plugin --profile desktop add https://github.com/Arale-start/dsh-roundtable-ai/archive/refs/heads/main.tar.gz
```

把 `desktop` 换成你的 DSH profile 名。执行后重启 DeepSeek Harness 或刷新插件页。

### 方式 C：手动安装

1. 下载或克隆本仓库；
2. 打开 DSH 的 **Plugins → Add plugin**，选择仓库目录（包含 `package.json` 的那一层）；
3. 安装后重启 DSH 或刷新插件页。

## 安装后

1. 侧边栏出现「圆桌ai」，点击打开原生面板；
2. 左下角「设置 → API 设置」添加你的模型座位（名称、接口地址、模型名、API Key）；
3. 新建会话，选择项目组或辩论会，开始使用。

数据边界：API Key 只保存在本机配置目录，不回显、不随插件仓库分发；应用数据保存在 DSH 的本机数据目录。

## 环境要求

- DeepSeek Harness `0.3.0-rc.2` 及以上（见 `package.json` 的 `engines.dsh`）；
- 可访问你的模型 API / 中转站；
- 安装脚本需要本机 PowerShell 与网络；如果 GitHub 访问不畅，使用方法 C 手动安装。

## 许可

[MIT](LICENSE)
