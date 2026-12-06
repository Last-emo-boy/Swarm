/**
 * Cleanroom ChatGPT-style Web Management Dashboard served directly by Swarm Gateway (`GET /dashboard` / `GET /ui`).
 * Composes `DASHBOARD_STYLES` and `DASHBOARD_SCRIPT` into a zero-bundler, zero-CDN interactive web application.
 */
import type { ServerResponse } from "node:http";
import { DASHBOARD_SCRIPT } from "./dashboard-script.js";
import { DASHBOARD_STYLES } from "./dashboard-styles.js";

export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Swarm Control Dashboard</title>
  <meta name="description" content="Swarm Platform Control Dashboard" />
  <style>${DASHBOARD_STYLES}</style>
</head>
<body>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <div class="app">
    <aside id="sidebar" class="sidebar" aria-label="Swarm Platform Control Dashboard Navigation">
      <div class="sb-top">
        <div class="brand">
          <span class="brand-mark">S</span>
          <span>Swarm</span>
        </div>
        <button id="toggleSidebarBtn" class="icon-btn" title="折叠侧栏" aria-label="折叠侧栏">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
        </button>
      </div>

      <button id="newChatBtn" class="sb-new">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        <span>新对话</span>
      </button>

      <div class="sb-scroll">
        <div class="sb-label">工作区</div>
        <button class="nav-item active" data-view="chat">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            <span>对话工作台</span>
          </span>
        </button>
        <button class="nav-item" data-view="broker">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            <span>审批与 Broker</span>
          </span>
          <span id="apprBadge" class="pill-count">0</span>
        </button>
        <button class="nav-item" data-view="knowledge">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
            <span>知识库</span>
          </span>
        </button>
        <button class="nav-item" data-view="channels">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            <span>通道适配器</span>
          </span>
        </button>
        <button class="nav-item" data-view="harnesses">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/></svg>
            <span>执行器容灾</span>
          </span>
        </button>
        <button class="nav-item" data-view="live">
          <span class="nav-left">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
            <span>会话与事件流</span>
          </span>
        </button>

        <div class="sb-label">最近会话</div>
        <div id="recentList"></div>
      </div>

      <div class="sb-footer">
        <div class="status-chip">
          <span id="statusDot" class="dot"></span>
          <span id="statusText">连接中…</span>
        </div>
        <button id="themeBtn" class="btn sm" title="切换深浅色主题">
          <span id="themeLabel">浅色</span>
        </button>
      </div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="topbar-left">
          <button id="topbarMenuBtn" class="icon-btn" title="展开/收起侧栏" aria-label="展开侧栏">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <h1 id="topbarTitle" class="topbar-title">Swarm 对话工作台</h1>
          <select id="modeSelect" class="mode-select" aria-label="执行模式">
            <option value="auto">Swarm Agent · auto</option>
            <option value="chat">Swarm Chat</option>
            <option value="coding_loop">Coding Loop</option>
            <option value="full_swarm">Full Swarm</option>
            <option value="webchat">WebChat 房间</option>
          </select>
        </div>
        <div class="row">
          <button id="refreshBtn" class="btn sm">刷新</button>
        </div>
      </header>

      <!-- View 1: ChatGPT-style Conversation Workspace -->
      <section id="view-chat" class="view active">
        <div id="chatScroll" class="chat-scroll">
          <div class="chat-inner">
            <div id="chatHero" class="hero">
              <h2>有什么我可以帮你的？</h2>
              <p>Swarm Platform Control Dashboard · 直连本地 Runtime、多机 Mesh 与安全 Broker</p>
              <div class="starter-grid">
                <button class="starter-card" data-starter="检查当前工作区代码状态并总结最近变更">
                  <strong>检查工作区状态</strong>
                  <span>分析仓库结构与最新提交</span>
                </button>
                <button class="starter-card" data-starter="列出当前所有可用工具、远端 Mesh 节点和能力">
                  <strong>查看集群与能力</strong>
                  <span>巡检 mac / ovh / netcup / kube</span>
                </button>
                <button class="starter-card" data-starter="帮我梳理当前项目的架构边界并找出可优化点">
                  <strong>架构审查</strong>
                  <span>检查模块边界与潜在技术债</span>
                </button>
                <button class="starter-card" data-starter="运行快速诊断并汇报模型、存储与通道健康状态">
                  <strong>系统体检</strong>
                  <span>验证 Provider、存储与通道状态</span>
                </button>
              </div>
            </div>
            <div id="chatMessages"></div>
          </div>
        </div>
        <div class="composer-dock">
          <div class="composer-wrap">
            <textarea id="composerInput" class="composer-input" rows="1" placeholder="给 Swarm 发消息…（Enter 发送，Shift+Enter 换行）"></textarea>
            <div class="composer-bar">
              <div class="composer-hints">
                <span>本地控制面直连 · SSE 实时流</span>
              </div>
              <button id="sendBtn" class="send-btn" disabled aria-label="发送"></button>
            </div>
          </div>
        </div>
      </section>

      <!-- View 2: Approvals & Broker -->
      <section id="view-broker" class="view">
        <div class="panel-scroll">
          <div class="panel-inner">
            <div class="panel-head">
              <div>
                <h2>审批中心与安全 Broker</h2>
                <p>单项阻塞审批、Space 空间隔离、AES-256-GCM 加密金库、Taint 污点与 SSRF 出口守卫</p>
              </div>
            </div>
            <div class="cards-grid">
              <div class="card">
                <h3>审批队列（支持飞书卡片与网页同步结算）</h3>
                <div id="brokerApprovalsList"></div>
              </div>
              <div class="card">
                <h3>新建 / 更新空间（Space）</h3>
                <input id="spaceIdInput" class="field-input" placeholder="空间 ID，例如 acme" />
                <input id="spaceLabelInput" class="field-input" placeholder="显示名称，例如 Acme Corp" />
                <select id="spaceKindSelect" class="field-select">
                  <option value="company">company（公司隔离空间）</option>
                  <option value="personal">personal（私人空间）</option>
                  <option value="shared">shared（共享空间）</option>
                  <option value="guest">guest（访客空间）</option>
                </select>
                <input id="spaceChatsInput" class="field-input" placeholder="绑定飞书群 ID（逗号分隔，如 oc_xxx）" />
                <button id="saveSpaceBtn" class="btn primary">保存空间</button>
              </div>
            </div>
            <div class="cards-grid">
              <div class="card">
                <h3>出站 SSRF 与只读策略检测</h3>
                <input id="egressUrl" class="field-input" placeholder="https://example.com 或 http://169.254.169.254/latest/meta-data" />
                <div class="row">
                  <select id="egressMethod" class="field-select" style="width:120px;margin-bottom:0">
                    <option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option>
                  </select>
                  <button id="egressCheckBtn" class="btn primary">检测出口策略</button>
                </div>
                <pre id="egressOut" class="json-box">输入 URL 测试 SSRF 与默认只读规则…</pre>
              </div>
              <div class="card">
                <h3>Spaces · Vault（脱敏）· Taint 快照</h3>
                <pre id="spacesOut" class="json-box">Loading…</pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- View 3: Knowledge Base -->
      <section id="view-knowledge" class="view">
        <div class="panel-scroll">
          <div class="panel-inner">
            <div class="panel-head">
              <div>
                <h2>中文知识库（Git + SQLite Trigram）</h2>
                <p>按空间隔离托管 Markdown 文档，每次提交自动更新 INDEX.md 并重建中文 Trigram 索引</p>
              </div>
              <div class="row">
                <button id="kbReindexBtn" class="btn">重建磁盘索引</button>
              </div>
            </div>
            <div class="card" style="margin-bottom:16px">
              <div class="row">
                <input id="kbQuery" class="field-input" style="flex:1;margin-bottom:0" placeholder="输入关键词搜索知识库（原生支持中文子串，如：飞书卡片审批）" />
                <button id="kbSearchBtn" class="btn primary">检索</button>
              </div>
              <pre id="kbSearchOut" class="json-box">输入关键词点击检索…</pre>
            </div>
            <div class="split-grid">
              <div class="card">
                <h3>文档目录</h3>
                <div id="kbPageList"></div>
              </div>
              <div class="card">
                <h3>编写 / 编辑文档（自动 Git 提交）</h3>
                <div class="row">
                  <input id="kbScope" class="field-input" style="width:180px" value="shared" placeholder="shared | private | space:acme" />
                  <input id="kbPath" class="field-input" style="flex:1" placeholder="guides/feishu-runbook.md" />
                </div>
                <input id="kbTitle" class="field-input" placeholder="文档标题" />
                <textarea id="kbBody" class="field-textarea" rows="9" placeholder="# 标题&#10;&#10;在这里编写 Markdown 正文…"></textarea>
                <button id="kbCommitBtn" class="btn primary">提交并索引</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- View 4: Channels -->
      <section id="view-channels" class="view">
        <div class="panel-scroll">
          <div class="panel-inner">
            <div class="panel-head">
              <div>
                <h2>多通道适配器</h2>
                <p>基于统一 Channel Adapter 契约：飞书（Card 2.0 + 表情 + 办公工具）、QQ、微信/企微与 WebChat</p>
              </div>
            </div>
            <div id="channelsGrid" class="cards-grid"></div>
          </div>
        </div>
      </section>

      <!-- View 5: Harness Failover -->
      <section id="view-harnesses" class="view">
        <div class="panel-scroll">
          <div class="panel-inner">
            <div class="panel-head">
              <div>
                <h2>执行器优先级与自动容灾（Failover）</h2>
                <p>配额耗尽、鉴权过期、模型报错或安全拒答时，按下列顺序自动携带工作树与上下文无缝接棒</p>
              </div>
            </div>
            <div class="card">
              <div id="harnessList"></div>
            </div>
          </div>
        </div>
      </section>

      <!-- View 6: Live Sessions & SSE Stream -->
      <section id="view-live" class="view">
        <div class="panel-scroll">
          <div class="panel-inner">
            <div class="panel-head">
              <div>
                <h2>运行会话与实时事件流</h2>
                <p>实时订阅 Gateway SSE（/v1/events）与本地控制面健康状态</p>
              </div>
            </div>
            <div class="cards-grid">
              <div class="card"><h3>Gateway 状态</h3><pre id="gatewayHealthOut" class="json-box">Loading…</pre></div>
              <div class="card"><h3>实时 SSE 事件流</h3><pre id="liveStreamOut" class="json-box">等待实时事件…</pre></div>
            </div>
            <div class="card"><h3>会话列表（JSON）</h3><pre id="sessionsJsonOut" class="json-box">Loading…</pre></div>
          </div>
        </div>
      </section>
    </div>
  </div>
  <script>${DASHBOARD_SCRIPT}</script>
</body>
</html>`;
}

export function serveDashboardUi(response: ServerResponse): void {
  const html = renderDashboardHtml();
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html)
  });
  response.end(html);
}
