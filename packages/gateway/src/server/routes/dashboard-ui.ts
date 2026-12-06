/**
 * Cleanroom self-contained Web Management Dashboard served directly by Swarm Gateway (`GET /dashboard`).
 * Provides live observability and control over Sessions, Channels (Feishu/QQ/WeChat/WebChat),
 * Approvals & Security Broker (Spaces/Vault/Taint/Egress), Harness Failover Priority, Knowledge Base, and WebChat.
 */
import type { ServerResponse } from "node:http";

export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Swarm Control Dashboard</title>
  <style>
    :root {
      --bg: #0b1020; --panel: #131b31; --panel-2: #192340; --border: #263459;
      --text: #e6edf7; --muted: #93a4c7; --accent: #60a5fa; --ok: #34d399;
      --warn: #fbbf24; --danger: #f87171;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
    header { display: flex; align-items: center; justify-content: space-between; padding: 14px 22px; background: var(--panel); border-bottom: 1px solid var(--border); }
    header h1 { margin: 0; font-size: 16px; letter-spacing: 0.3px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #1e2d52; color: var(--accent); border: 1px solid var(--border); }
    .badge.ok { color: var(--ok); } .badge.warn { color: var(--warn); } .badge.danger { color: var(--danger); }
    nav { display: flex; gap: 8px; padding: 12px 22px; border-bottom: 1px solid var(--border); background: #0f162a; flex-wrap: wrap; }
    nav button { background: transparent; color: var(--muted); border: 1px solid transparent; padding: 7px 14px; border-radius: 8px; cursor: pointer; font-size: 13px; }
    nav button.active { background: var(--panel-2); color: var(--text); border-color: var(--border); }
    main { max-width: 1180px; margin: 0 auto; padding: 20px 22px; }
    section { display: none; }
    section.active { display: block; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin-bottom: 16px; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
    .card h2, .card h3 { margin: 0 0 10px 0; font-size: 14px; color: var(--accent); }
    input, textarea, select { width: 100%; background: #0b1122; color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 13px; margin-bottom: 8px; }
    button.primary { background: var(--accent); color: #071022; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 13px; }
    button.danger { background: var(--danger); color: #1f0707; border: none; border-radius: 8px; padding: 6px 12px; font-weight: 600; cursor: pointer; font-size: 12px; }
    button.ghost { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 12px; }
    pre { background: #080d1a; border: 1px solid var(--border); border-radius: 8px; padding: 10px; overflow: auto; font-size: 12px; max-height: 280px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .item { padding: 10px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; background: var(--panel-2); }
    .muted { color: var(--muted); font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>Swarm Platform Control Dashboard</h1>
    <div class="row">
      <span id="healthBadge" class="badge">connecting...</span>
      <button class="ghost" onclick="refreshAll()">Refresh</button>
    </div>
  </header>
  <nav>
    <button class="active" onclick="showTab('overview', this)">Overview</button>
    <button onclick="showTab('channels', this)">Channels</button>
    <button onclick="showTab('broker', this)">Approvals & Broker</button>
    <button onclick="showTab('harnesses', this)">Harness Failover</button>
    <button onclick="showTab('knowledge', this)">Knowledge Base</button>
    <button onclick="showTab('webchat', this)">WebChat</button>
  </nav>
  <main>
    <section id="tab-overview" class="active">
      <div class="grid">
        <div class="card"><h2>Gateway Health</h2><pre id="healthOut">Loading...</pre></div>
        <div class="card"><h2>Recent Runs & Sessions</h2><pre id="sessionsOut">Loading...</pre></div>
      </div>
    </section>

    <section id="tab-channels">
      <div class="card">
        <h2>Channel Adapters (Feishu / QQ / WeChat / WebChat)</h2>
        <div id="channelsList" class="grid"></div>
      </div>
    </section>

    <section id="tab-broker">
      <div class="grid">
        <div class="card">
          <h2>Pending & Recent Approvals</h2>
          <div id="approvalsList"></div>
        </div>
        <div class="card">
          <h2>Spaces & Encrypted Vault (Redacted)</h2>
          <pre id="spacesOut"></pre>
          <h3>Egress SSRF / Read-Only Test</h3>
          <input id="egressUrl" placeholder="https://example.com or http://169.254.169.254" />
          <div class="row">
            <select id="egressMethod" style="width:120px"><option>GET</option><option>POST</option><option>DELETE</option></select>
            <button class="primary" onclick="testEgress()">Check Egress</button>
          </div>
          <pre id="egressOut"></pre>
        </div>
      </div>
    </section>

    <section id="tab-harnesses">
      <div class="card">
        <h2>Harness Priority Queue & Failover Cooldowns</h2>
        <p class="muted">Comma-separated priority order (e.g. claude,codex,kimi,opencode):</p>
        <div class="row">
          <input id="harnessOrder" style="max-width:420px" />
          <button class="primary" onclick="saveHarnessOrder()">Save Priority</button>
        </div>
        <pre id="harnessOut"></pre>
      </div>
    </section>

    <section id="tab-knowledge">
      <div class="grid">
        <div class="card">
          <h2>Chinese Trigram & Full-Text Search</h2>
          <div class="row">
            <input id="kbQuery" placeholder="搜索知识库（支持中文，如：飞书卡片审批）" />
            <button class="primary" onclick="searchKb()">Search</button>
            <button class="ghost" onclick="reindexKb()">Reindex</button>
          </div>
          <pre id="kbHits"></pre>
        </div>
        <div class="card">
          <h2>Write Knowledge Page (Git-Committed)</h2>
          <input id="kbScope" value="shared" placeholder="shared | private | space:acme" />
          <input id="kbPath" placeholder="guides/ops-runbook.md" />
          <input id="kbTitle" placeholder="Page Title" />
          <textarea id="kbBody" rows="5" placeholder="Markdown content..."></textarea>
          <button class="primary" onclick="writeKbPage()">Commit Page</button>
        </div>
      </div>
    </section>

    <section id="tab-webchat">
      <div class="card">
        <h2>WebChat Console</h2>
        <div id="wcMessages" style="min-height:180px;margin-bottom:10px"></div>
        <div class="row">
          <input id="wcInput" placeholder="Send a message to Swarm..." />
          <button class="primary" onclick="sendWebchat()">Send</button>
        </div>
      </div>
    </section>
  </main>

  <script>
    const api = async (path, opts = {}) => {
      const res = await fetch(path, { headers: { 'content-type': 'application/json', 'x-swarm-local-control': '1' }, ...opts });
      return res.json();
    };
    function showTab(name, btn) {
      document.querySelectorAll('section').forEach(s => s.classList.remove('active'));
      document.querySelectorAll('nav button').forEach(b => b.classList.remove('active'));
      document.getElementById('tab-' + name).classList.add('active');
      if (btn) btn.classList.add('active');
    }
    async function refreshAll() {
      const [h, s, ch, ap, sp, cr, hf, wc] = await Promise.all([
        api('/health'), api('/v1/sessions?limit=10').catch(() => ({})),
        api('/v1/channels'), api('/v1/broker/approvals'),
        api('/v1/broker/spaces'), api('/v1/broker/credentials'),
        api('/v1/harnesses/failover'), api('/v1/channels/webchat/messages?room=general')
      ]);
      const badge = document.getElementById('healthBadge');
      badge.textContent = h.ok ? 'Gateway Online' : 'Offline';
      badge.className = 'badge ' + (h.ok ? 'ok' : 'danger');
      document.getElementById('healthOut').textContent = JSON.stringify(h, null, 2);
      document.getElementById('sessionsOut').textContent = JSON.stringify(s, null, 2);
      document.getElementById('channelsList').innerHTML = (ch.channels || []).map(c =>
        '<div class="item"><strong>' + c.label + '</strong> <span class="badge">' + c.id + '</span>' +
        '<div class="muted" style="margin-top:6px">Capabilities: ' + Object.entries(c.capabilities).filter(([,v])=>v).map(([k])=>k).join(', ') + '</div></div>'
      ).join('');
      document.getElementById('approvalsList').innerHTML = (ap.approvals || []).length
        ? ap.approvals.map(a =>
          '<div class="item"><div><strong>' + a.code + '</strong> · ' + a.tool + ' <span class="badge">' + a.status + '</span></div>' +
          '<div class="muted" style="margin:6px 0">' + a.summary + '</div>' +
          (a.status === 'pending'
            ? '<div class="row"><button class="primary" onclick="decideAppr(\\'' + a.code + '\\',\\'approve\\')">批准</button><button class="danger" onclick="decideAppr(\\'' + a.code + '\\',\\'reject\\')">拒绝</button></div>'
            : '') + '</div>'
        ).join('')
        : '<div class="muted">No broker approval requests yet.</div>';
      document.getElementById('spacesOut').textContent = JSON.stringify({ spaces: sp.spaces, credentials: cr.credentials }, null, 2);
      document.getElementById('harnessOrder').value = (hf.priority || []).join(',');
      document.getElementById('harnessOut').textContent = JSON.stringify(hf, null, 2);
      document.getElementById('wcMessages').innerHTML = (wc.messages || []).map(m =>
        '<div class="item"><strong>' + m.authorName + '</strong> <span class="muted">' + m.at.slice(11,19) + '</span><div>' + m.text + '</div></div>'
      ).join('') || '<div class="muted">No WebChat messages yet.</div>';
    }
    async function decideAppr(code, action) {
      await api('/v1/broker/approvals/' + encodeURIComponent(code) + '/' + action, { method: 'POST', body: '{}' });
      refreshAll();
    }
    async function testEgress() {
      const url = document.getElementById('egressUrl').value;
      const method = document.getElementById('egressMethod').value;
      const res = await api('/v1/broker/egress/check', { method: 'POST', body: JSON.stringify({ url, method }) });
      document.getElementById('egressOut').textContent = JSON.stringify(res, null, 2);
    }
    async function saveHarnessOrder() {
      const priority = document.getElementById('harnessOrder').value.split(',').map(s => s.trim()).filter(Boolean);
      await api('/v1/harnesses/failover', { method: 'PUT', body: JSON.stringify({ priority }) });
      refreshAll();
    }
    async function searchKb() {
      const q = document.getElementById('kbQuery').value;
      const res = await api('/v1/knowledge/search?q=' + encodeURIComponent(q));
      document.getElementById('kbHits').textContent = JSON.stringify(res, null, 2);
    }
    async function reindexKb() {
      const res = await api('/v1/knowledge/reindex', { method: 'POST', body: '{}' });
      document.getElementById('kbHits').textContent = JSON.stringify(res, null, 2);
    }
    async function writeKbPage() {
      const scope = document.getElementById('kbScope').value;
      const path = document.getElementById('kbPath').value;
      const title = document.getElementById('kbTitle').value;
      const body = document.getElementById('kbBody').value;
      const res = await api('/v1/knowledge/page', { method: 'PUT', body: JSON.stringify({ scope, path, title, body }) });
      document.getElementById('kbHits').textContent = JSON.stringify(res, null, 2);
    }
    async function sendWebchat() {
      const text = document.getElementById('wcInput').value;
      if (!text.trim()) return;
      document.getElementById('wcInput').value = '';
      await api('/v1/channels/webchat/messages', { method: 'POST', body: JSON.stringify({ roomId: 'general', text }) });
      refreshAll();
    }
    refreshAll();
  </script>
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
