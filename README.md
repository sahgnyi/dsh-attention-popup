# DSH 待处理提醒

简体中文 | [English](README.en.md)

当 DeepSeek Harness 里的任务因为等待你**授权、确认或回答问题**而暂停，并且你不在 DSH 窗口时，在 Windows 屏幕右下角弹出一张黑白极简的原生交互卡片。你可以直接查看问题、说明和选项，在卡片里完成选择并提交，结果会同步回 DSH 页面，**不需要先切回 DSH**。

弹窗只提交你的明确选择，不自动作答、不改变权限策略，也不能让智能体代替你批准。

| 授权请求 | 问题与选项 | 计划审批 |
| --- | --- | --- |
| ![授权请求：允许运行 npm test](docs/screenshots/01-approval.png) | ![问题：选择部署环境](docs/screenshots/02-question.png) | ![计划审批：批准或请求修改](docs/screenshots/03-plan.png) |

## 安装

要求：**Windows 10/11 桌面版**、**DeepSeek Harness 0.4.0-rc.2 或更新版本**。插件没有第三方运行时依赖，辅助程序已随仓库提供，安装时无需批准或执行构建脚本。

- **插件市场**（收录后）：在 DSH 打开 **插件 → 插件市场**（`dshmarket`），搜索“待处理提醒”或 “Attention popup”后安装。
- **应用内添加**：在 DSH 的 **插件** 页面点击 **添加插件**，在“包名或地址”中输入：
  ```text
  github:sahgnyi/dsh-attention-popup
  ```
- **命令行**（Web 或自定义 profile）：
  ```sh
  dsh plugin --profile web add github:sahgnyi/dsh-attention-popup
  ```
  桌面端由应用自己的插件管理器管理，请使用应用内方式安装；命令行中的 `web` 仅指对应的 Web profile。
- **本地源码**：克隆本仓库后，在 **插件** 页面安装项目目录。

启用后刷新 DSH 页面以加载新的 Client 模块。

## 使用

1. 在需要授权提醒的会话中使用会询问的权限策略（“询问”）。如果策略是“从不询问”，请求会被直接拒绝，不会暂停，因此不会弹窗。
2. 当任务等待你处理且 DSH 不在前台时，当前鼠标所在显示器右下角会弹出交互卡片：
   - **授权请求**：显示工具名与原因，提供“允许一次”和“拒绝”。
   - **应用/系统权限问题**（通过 DSH 问题通道发起的固定许可问题）：显示问题、说明，以及对应的允许/拒绝按钮。
   - **计划审批**：显示问题与计划摘要，提供“批准”与“请求修改”。
   - **普通问题**：显示问题说明与全部选项；支持单选、多选、“其他回答”自定义输入、多问题分步填写，以及没有选项时的纯文本回答。
3. 多个会话同时等待时，可通过卡片右上角的 `‹ 1 / N ›` 切换；左上角的 `×` 表示本次等待暂时不再弹出，之后出现新的等待会重新提醒。
4. **在 DSH 中查看** 会把现有 DSH 窗口切回前台并隐藏弹窗；需要查看完整计划、选择“始终允许”等记住选项，或使用问题卡片的“跳过”等页面专属操作时，请使用此入口。
5. 提交后，弹窗等待 DSH 页面完成原请求；成功后卡片自动移除或切换到下一个等待。失败或超时会显示错误，可重试或回到 DSH 处理。

首次等待有 300ms 去抖。回到 DSH 前台时卡片自动隐藏，切走且等待仍在时自动恢复显示。

## 覆盖范围

- 由 DSH 页面 `pendingInteractions` 暴露、且仍处于活动 `waterfall` 通道的请求：工具授权、用户问题、计划审批、固定许可问题。
- 尚未同步到问题文本时，以及页面未连接时，仍保留原先的通用提醒（“任务已暂停 / 前往处理”）。
- 仅支持 Windows 桌面版。Host 侧以实际可执行文件判断运行环境；Client 侧需要 DSH 页面渲染进程仍在运行（窗口最小化、被其他程序遮挡或关闭到托盘都算运行中）。完全退出 DSH 后任务也会停止，不属于提醒范围。
- 不提醒普通任务完成、非阻塞提示、权限策略为“never”时被自动拒绝的请求。
- 独占全屏应用和 UAC 安全桌面可能覆盖置顶窗口，这是 Windows 的限制。
- 外部浏览器访问 DSH 时，后台标签页的定时器可能被浏览器限速，提交响应会变慢；推荐使用 DSH 桌面版。
- 弹窗中的“允许一次/拒绝/批准/请求修改”不提供记住选择；固定许可问题不展示“始终允许/始终拒绝”选项，这些需要在 DSH 页面中处理。
- 限时问题仍受原 DSH 倒计时约束，超时后卡片会移除并提示重试或在 DSH 中处理。
- 当前弹窗固定为简体中文；没有配置界面，如需临时停用，在 DSH 的 Plugins 页面关闭 **待处理提醒** 行。

## 隐私与安全

- Client 只在页面已生成对应的待处理交互时，把展示所需的标题、说明、问题、选项和状态同步给本机 Host；不发送会话历史、工具原始参数或工作区文件内容。
- Host 与本机辅助程序通过标准输入输出通信，不监听端口、不访问网络，也不把展示内容写入日志。
- Host 注册同源同步接口 `/api/attention-popup/sync`，通过 `ctx.connection.fetch.register` 注册并复用 DSH 的宿主连接准入与鉴权；请求体限制为 128 KiB，并对文本、数量做截断与校验。
- 用户的答案继续通过 DSH 页面原有的 `PendingApproval` / `PendingQuestion` 方法提交，因此保留 DSH 的一次作答、取消、超时和页面同步语义。弹窗和 DSH 页面同时打开时，任一处作答都会结束同一个请求。
- Host 仅做转发与超时提示，不直接调用 DSH 授权或提问服务，也不把任何“批准”能力暴露为模型工具。
- 辅助程序以当前用户权限运行（`asInvoker`），仅在展示时置顶且不抢键盘焦点；只有用户点击卡片后才会激活窗口以接受文本输入。
- 辅助程序未签代码证书；如本机安全策略禁止运行本地可执行文件，插件会记录一次警告并保持静默，不影响任务本身。

## 架构

- `index.js`：DSH Host 入口；注册等待监听、Client 同步路由、辅助进程和 2 秒一次的过期清理。
- `client.js`：DSH Client 模块；订阅 `ctx.uiSession.pendingInteractions`，把待处理卡片转换为统一交互项，轮询 Host 返回的操作并调用原 `pending.answer()` / `pending.dismiss()`。
- `src/interaction-hub.js`：聚合多个 Client 的交互项、按身份去重、路由答案、记录失败/超时与客户端 TTL。
- `src/reminder-controller.js`：把阻塞等待事件与交互项合并，处理 300ms 去抖、通用提醒兜底、关闭抑制和新请求重新提醒。
- `src/popup-process.js`：辅助进程生命周期与换行分隔 JSON 协议，对相同状态去重。
- `src/desktop-launcher.js`：不带 `ELECTRON_RUN_AS_NODE` 地重新启动 DSH 可执行文件，用于页面无法直接恢复现有窗口时。
- `native/AttentionPopup.cs`：WPF 黑白极简卡片；显示标题、选项、分步表单、自定义回答、错误提示和队列切换；直接恢复并聚焦现有 DSH 窗口。
- `bin/attention-popup.exe`：用系统自带的 .NET Framework 4.x C# 编译器构建的 x64 辅助程序。

辅助程序协议（换行分隔 JSON）：

- Host → 辅助程序：`{"type":"state","items":[...],"suppressed":false,"canOpen":true}`。
- 辅助程序 → Host：`{"type":"action","action":"respond","key":"…","response":{"actionId":"allow"}}`、`{"type":"action","action":"respond","key":"…","response":{"answers":[...]}}`、`{"type":"action","action":"dismiss"}` 或 `{"type":"action","action":"open"}`。

## 开发与测试

要求：Windows、.NET Framework 4.x（Windows 10/11 自带）、Node.js 20+。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/build-helper.ps1
npm test
```

测试覆盖：

- 等待状态机、去抖、通用提醒兜底与防闪烁、关闭抑制、多请求与重新提醒。
- 同步数据的截断与校验、操作去重、重试/超时/错误保留、客户端过期与多客户端切换。
- Client 对授权、固定许可、计划审批、单选/多选/自定义文本/多问题分步表单的标准化和答案回映射。
- 同步路由注册与鉴权前校验、插件卸载清理。
- 真实辅助程序的显示、隐藏、抑制、交互项列表与 EOF 退出。
- 市场展示资源：位图图标、`screenshots.json` 与截图文件存在且有效。

## 市场元数据

- 收录条目：`sahgnyi/dsh-attention-popup`，分类 `notify`（由 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 维护，dsh-market 自动同步）。
- 商店图标：`assets/icon.png`（512×512 位图）。
- 商店截图：`screenshots.json` 列出 `docs/screenshots/` 下的三张真实弹窗截图。

## 许可证

[MIT](LICENSE) © 2026 SHANG SHAOLONG (sahgnyi)
