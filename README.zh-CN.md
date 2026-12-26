<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.svg">
  <img alt="swarm" src="docs/images/banner-light.svg" width="880">
</picture>

一个在终端里写代码的 agent；它也能把团队的需求当作工单接下来，放到你自己的设备上去做。

[![CI](https://img.shields.io/github/actions/workflow/status/Last-emo-boy/Swarm/ci.yml?branch=main&label=CI&labelColor=24292f)](https://github.com/Last-emo-boy/Swarm/actions/workflows/ci.yml)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-c4682a?labelColor=24292f)](LICENSE)
[![Node.js 24 或更新](https://img.shields.io/badge/node-%E2%89%A5%2024-5a5e64?labelColor=24292f)](https://nodejs.org/)

[English](README.md) · 简体中文

<img src="docs/images/tui-approval.zh.svg" width="880" alt="终端里的 Swarm：前一个问题折叠成一行，接着对 src/mesh/pair.ts 的编辑在等一张显示 diff 的简短审批卡片。">

<sub>由真实的应用配合脚本化的模型渲染（<code>npm run docs:images</code>）。</sub>

## 它能做什么

- **在你的仓库里干活。** 读代码、改代码、跑测试和构建，说“做完了”之前先自己检查一遍改动。
- **有风险的操作先问你。** 编辑文件、执行命令、安装依赖都会先停在一张带 diff 的小卡片上，你按 `y`、`a` 或 `n`。
- **记得上次做到哪。** `/continue` 接着上一个会话继续；它记得的内容会先对照现在的文件核实一遍。
- **接工单。** 大家在 GitHub、飞书或用 `/ticket` 提需求；每个需求有自己的 worker 和目录，愿意的话还有自己的 VM，答复回到提问的地方。
- **像团队群里的一员。** 在飞书上它知道谁是谁、跟得上对话，能替你私聊或 @ 人，记得重要的事，替你问的问题会把回答带回来。
- **用上你已有的 agent。** 工单或子代理可以跑在 Claude Code、Codex、Kimi Code 或 OpenCode 上，不必用 Swarm 自己的循环。
- **把设备连成网格。** 笔记本、服务器、GPU 主机用一串短码配对，活儿交给具备所需条件的那台。

## 安装

需要 Node.js 24 或更新版本。

```bash
git clone https://github.com/Last-emo-boy/Swarm.git
cd Swarm
npm install
npm run build
npm install -g .
swarm onboard   # 选服务商和模型，填入 API key
swarm           # 在当前目录打开 Swarm
```

以后用 `swarm update` 拉取更新、重新构建并重启本机的节点服务；`swarm update --check` 只检查不动手。手动设置模型、不开 TUI 直接运行，见指南的[安装和配置](docs/GUIDE.zh-CN.md#安装和配置)。

## 第一次使用

1. 在项目目录里运行 `swarm`。
2. 用自己的话问一个关于项目的问题，或者提一个改动。
3. 编辑或命令需要你批准时，卡片会写明要做什么、为什么：`y` 允许这一次，`a` 本次会话内都允许，`n` 拒绝，`?`
   看这次请求的全部信息。
4. 读答复。答复下面那一行写着改了什么、哪些检查通过了，`/revert last` 可以撤销这次改动。

<img src="docs/images/tui-done.zh.svg" width="880" alt="终端里的 Swarm：两个回合各折叠成一行，下面是回答和一行页脚：改了一个文件，一项检查通过。">

| 按键 | 作用 |
| --- | --- |
| `?` | 输入框为空时，列出所有按键。 |
| `Esc` | 从空输入框移到对话记录；再按 Esc 或直接打字就回到输入框。 |
| `↑` `↓` 再按 `Enter` | 在对话记录里选一行，折叠或展开它。 |
| `Ctrl+O` | 打开最近一条的详情，或选中那一行的详情。 |
| `Ctrl+F` | 搜索对话记录。 |
| `Ctrl+C` | 打断正在运行的任务；没有任务时退出。 |
| `/` | 开始输入命令；`/help` 列出所有命令。 |

`swarm run "总结一下这个仓库"` 不开 TUI 处理一个请求，`--json` 和 `--stream-json` 给脚本用（见 [CLI](docs/GUIDE.zh-CN.md#cli)）。

## 工单

`swarm superagent` 把需求变成工单。有人在 GitHub 上 @ 这个 agent、在私聊或它所在的任何群里给它的飞书机器人发消息，或者在 TUI 里输入
`/ticket <需求>`。在任何模型看到需求之前，先有一道固定的检查确认是谁发的；之后每张工单有一个 worker，在自己的目录（通常是一个 git 工作树）里干活，答复回到需求来的那个对话里。

<img src="docs/images/tickets.zh.svg" width="880" alt="工单怎么跑：来自 GitHub、飞书或 TUI 的需求先过门禁，成为工单，在装有对应 harness 的设备上由 worker 执行，答复回到提问的地方。">

```bash
swarm superagent config init      # 写入 ~/.swarm/superagent/settings.json
swarm superagent run              # 运行宿主：接收来源、分派、worker、答复
swarm superagent request "fix the typo in README"
swarm superagent tickets          # 等人处理的排在前面
```

在 TUI 里 `/tickets` 显示同一份列表，需要你的排在最前：

<img src="docs/images/tui-tickets.zh.svg" width="880" alt="工单视图：需要你的工单排在前面，然后是本机和配对设备上正在进行的工单。">

GitHub 和飞书在配好 agent 账号和机器人之前一直关闭。详见[工单](docs/GUIDE.zh-CN.md#工单)。

- **谁能提、能做到哪一步。** 设置里有 `access` 时，每个人有一个角色：`owner`、`maintainer` 或 `everyone`，它决定这个人的工单能做什么、能提多少。用 `/link` 绑定了 GitHub 的人，工单会以他自己的身份推送到他自己的仓库、开拉取请求；其余的工单以补丁交付。详见[角色和机器人命令](docs/GUIDE.zh-CN.md#角色和机器人命令)和 [access](docs/SUPERAGENT.md#access)（英文）。
- **worker 在哪儿跑。** 默认每个 worker 是你系统用户下的一个进程。设置 `executor.isolation: "vm"` 后，每张工单有自己的 VM，除了自己的网关碰不到宿主机上的任何东西；VM 在本机，本机的忙不过来时也可以在 Kubernetes 集群里。详见 [ticket VMs](docs/SUPERAGENT.md#ticket-vms)（英文）。

### 在团队群里

飞书机器人能听到它所在的每个群，有人 @ 它就回答。它读得懂谁是谁、一条消息周围在聊什么，能替你私聊或 @ 人（“帮我私聊小王…”），等对方回答，不管回答的是人还是别的机器人，再把回答带回来。开了 `chatter.everywhere`，它还会像群成员一样插话：没人回答的问题、别的机器人 @ 它、有人叫它名字或回复它。开了 `memory.enabled`，它会在不同的对话和工单之间记住人、群和它自己，也会兑现“两分钟后提醒我…”这样的承诺；`/memory` 让每个人看到它记得自己什么，`/forget` 删掉。详见 [conversation](docs/SUPERAGENT.md#conversation) 和 [memory](docs/SUPERAGENT.md#memory)（英文）。

### 用其他 agent 做 worker

工单的 worker，或者主 Swarm 委派出去的子代理，可以跑在设备上装好的 agent harness 上：

| Harness | 配置名 | 检查方式 |
| --- | --- | --- |
| Claude Code | `claude` | `claude auth status` |
| Codex | `codex` | `codex login status` |
| Kimi Code | `kimi` | `kimi provider list` |
| OpenCode | `opencode` | `opencode auth list` |
| 跑在 GLM 上的 Claude Code | `claude-glm` | 设置了 `ZHIPU_API_KEY` |
| 跑在 DeepSeek 上的 Claude Code | `claude-deepseek` | 设置了 `DEEPSEEK_API_KEY` |

```bash
swarm harness check                                   # 看这台设备上哪些 harness 能用
swarm superagent request --harness claude "add a dark theme to the settings page"
```

Swarm 自己的权限规则管不到别的 harness 内部：那里由 harness 自己的模式、分类器或沙箱决定。详见
[Harness worker](docs/GUIDE.zh-CN.md#harness-worker) 和[Harness 子代理](docs/GUIDE.zh-CN.md#harness-子代理)。

## 网格

你的设备可以连成一个网格。一台设备显示配对码，新设备用它加入，每台加入的设备都会和所有成员配对。配对设备上的工单会和本机的显示在一起，工单的 worker 也可以去具备所需 harness 或能力（`gpu`、`macos`）的那台设备上运行。

<img src="docs/images/mesh.zh.svg" width="880" alt="网格里的三台设备：laptop 运行 swarm mesh invite，显示配对码 K7QM-4ZX2；gpu 用这个码加入，并和每个成员配对；常开的 ovh 服务器作为节点服务运行。设备能直连就直连，否则走中继。">

```bash
swarm mesh invite               # 在任一成员上：打印一个配对码，比如 K7QM-4ZX2
swarm mesh join K7QM-4ZX2       # 在要加入的设备上
swarm node install              # 把本机节点装成服务，保持在线
swarm mesh status               # 每台设备：怎么连上的、有什么能力、忙不忙
swarm mesh lend shell ~/work    # 让配对设备在这个文件夹里执行命令
```

配对码 15 分钟内有效，输错 3 次作废。配对设备可以操作本机的工单，所以只配对你自己掌控的设备。一台设备可以把它指定的文件夹里的 shell 或文件访问借给其他设备：那些设备上的 Swarm 会话把它们当工具用，每张工单的 worker 也能经宿主机用上，在工单 VM 里也一样。借出的 shell 以那台设备的用户身份运行，带着那个用户的凭据。详见[网格](docs/GUIDE.zh-CN.md#网格)。

## 用量和预算

每次模型调用和每轮 harness 运行，都记在发起它的那台设备上，带着服务商、模型和 token 数。

```bash
swarm usage                          # 本机最近 7 天，按模型汇总
swarm usage --since 30d --by harness
swarm usage --by purpose             # 工单宿主自己的调用（分派、闲聊、记忆）和 worker 的分开算
swarm usage --all-devices            # 加上所有有回应的配对设备
```

按服务商或 harness、按天或按月、按金额或 token 设置的上限写在 `usage.budgets` 里；一旦用到上限，新的调用就会停下，提示里会说明哪个设置可以调高它。详见[用量、价格和预算](docs/GUIDE.zh-CN.md#用量价格和预算)。

## 自动化

`swarm serve` 启动一个本地 HTTP 和事件流 [Gateway](docs/GUIDE.zh-CN.md#本地-gateway)，供脚本和编辑器使用。[Symphony](docs/GUIDE.zh-CN.md#symphony) 从仓库的 `WORKFLOW.md` 读取工作项，在后台用和 TUI 相同的运行器执行。

## 文档

- [指南](docs/GUIDE.zh-CN.md)：所有命令、TUI、权限、扩展、Gateway、Symphony、工单、网格和配置。
- 以下文档只有英文：[Superagent](docs/SUPERAGENT.md)（工单宿主如何分派、评估和执行）、[能力平面](docs/EXTENSION_CAPABILITY_PLANE.md)（工具、MCP、技能、命令、agent 规格和插件）、[TUI 产品规格](docs/TUI_PRODUCT_SPEC.md)、[TUI 渲染器](docs/TUI_RENDERER.md)、[Work Kernel](docs/WORK_KERNEL.md)、[产品需求](docs/PRD.md)和 [Swarm v2 协议 RFC](docs/SWARM_V2_PROTOCOL_RFC.md)。

## 现状和边界

能否发布由离线发布门禁（`npm run release:gate`）决定，它不需要付费的模型调用；一项功能只有同时有源码锚点和专门的测试，才算实现。完整列表见指南的[产品状态](docs/GUIDE.zh-CN.md#产品状态)。有意保留的边界：

- 有一个有边界的 Gateway 检查点路由，可以为服务端工作区列出、创建和回退检查点；更大范围的检查点编排仍然推迟：没有按会话或按运行划分的检查点 API，也没有分布式检查点传输。
- 有证据支撑的本地 Swarm v2 协作（身份、信箱、所有权租约、交接、黑板）已经实现，并有本地测试和评测覆盖。
- 更大范围的分布式 ASP 传输仍在计划中：跨主机路由、分布式 worker 模型和分布式追踪都不算产品承诺。
- 单次运行的跨主机分布式执行（网格是把整个工单 worker 放到配对设备上，不是把一个计划的 worker 拆到多台主机）、超出本地协议用例的复杂共识，以及外部服务商的实地试用，仍然推迟或可选。
- Hook 竞争下的审批仲裁和更丰富的 WorkSource 写入仍然推迟。

## 开发

```bash
npm run check          # 类型检查
npm test               # 单元测试和契约测试
npm run release:gate   # 构建并运行离线发布门禁
npm run docs:images    # 重新渲染本 README 里的终端截图
```

详见[开发](docs/GUIDE.zh-CN.md#开发)。

## 许可证

MITNC-1.0，见 [LICENSE](LICENSE)。`packages/superagent/src/` 包含改编自
[dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 的代码，遵循 MIT 许可证，见
[packages/superagent/src/LICENSE.dsh-superagent](packages/superagent/src/LICENSE.dsh-superagent)。
