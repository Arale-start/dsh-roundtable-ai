# 圆桌ai · DeepSeek Harness 插件

`dsh-roundtable-ai` 把「AI 圆桌」搬进 DeepSeek Harness：在侧边栏打开原生圆桌面板，把多个 OpenAI 兼容模型放进固定座位，支持并行圆桌、项目组（规划 → 并行执行 → 验收 → 返工 → 汇总）与辩论会；同时把座位管理、项目组/辩论会问答注册为 Harness 可调用工具。

> 当前版本 **0.2.0**。本仓库只包含 DSH 插件（含其内置前端），不包含独立 Web 应用。完整说明、版本记录、开发日志与设计 PPT 仍在整理审阅，之后补充。

## 主要能力

- **原生圆桌面板**：侧边栏「圆桌ai」打开；多模型圆桌、项目组、辩论会、成员卡与座位管理。
- **项目组流水线**：谁先做完，谁的结果就立即交主管验收，不再等所有 worker 完成；未通过的任务立即返工再验收，最后统一汇总。
- **上游失败容错**：worker 上游失败时先等待 **5 秒**重试一次；仍失败则由主管改派给空闲的未失败 worker；如果其他 worker 都在忙，主管自己接管执行。只有 **2 个及以上不同成员**挂掉才中止整轮；失败成员不再被分配任务。
- **停止按钮**：一轮进行中可以随时停止（顶部「停止」或发送键位置）；在途请求会被取消，已生成内容保留，停止后显示「已停止于 HH:MM」。
- **每轮结束时间**：正常完成显示「完成于 HH:MM」，中止显示「中止于 HH:MM」，并保留用时与 token 用量。
- **交付物可直接点开**：回答、任务输出和最终汇总里的文件路径、`file://` 链接和 `http(s)` 链接都会渲染成可点击链接。
- **右侧预览栏**：点击文件路径会在右侧栏打开预览，顶部显示当前文件地址/网址，可复制、刷新、回车跳转、外部打开。支持 HTML（沙箱内嵌渲染）、PDF、Word（.doc/.docx）、PPT（.ppt/.pptx）、Excel（.xls/.xlsx）、图片、文本/代码；外部网页在右侧栏内嵌，无法内嵌时提供「在浏览器打开」。
- **产物集成**：右侧栏保留「本会话 / 工作区」文件列表，并汇总当前对话中出现过的链接与产物；迁移/历史会话里已经生成的文件也会出现在列表中，点击即可预览。
- **交付格式约束**：用户指定什么格式就交付什么格式；图表/数据类默认用 Excel 或 PPT（用户指定哪个用哪个）；除非用户明确要网页/交互页面，否则不会擅自用 HTML 替代 PPT/Excel。
- **文档/表格预览**：Word、PPT、Excel 由 DSH 内置 officeKit 转成 PDF 后在右侧栏显示；如果当前 DSH 版本没有可用 officeKit，会提示并允许下载/用本地应用打开。
- 经典面板「圆桌ai（经典）」保留为旧版兼容入口；新功能以原生面板为准。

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

1. 侧边栏点「圆桌ai」，打开原生面板；
2. 左下角「设置 → API 设置」添加你的模型座位（名称、接口地址、模型名、API Key）；
3. 新建会话，选择项目组或辩论会，开始使用；
4. 交付完成后直接点击答案里的文件路径/链接，在右侧栏预览；也可以点右上角「产物」查看本会话文件与对话链接。

数据边界：API Key 只保存在本机配置目录，不回显、不随插件仓库分发；应用数据保存在 DSH 的本机数据目录。

## 环境要求

- DeepSeek Harness `0.3.0-rc.2` 及以上（见 `package.json` 的 `engines.dsh`）；
- 可访问你的模型 API / 中转站；
- Office 预览依赖 DSH 内置的 officeKit；没有时文件仍可下载和用本地应用打开；
- 安装脚本需要本机 PowerShell 与网络；如果 GitHub 访问不畅，使用方法 C 手动安装。

## 开发与测试

```powershell
node --test test/*.test.mjs
node test/smoke.mjs
```

仓库内 `app/` 是插件内置前端；`test/` 包含工作区、预览、链接解析与桥接测试。

## 许可

[MIT](LICENSE)
