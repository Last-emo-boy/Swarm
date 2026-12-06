/**
 * Client-side controller for Swarm's ChatGPT-style local Gateway Dashboard.
 * Connects to Gateway REST + SSE APIs (`/v1/sessions`, `/v1/live/*`, `/v1/events`,
 * `/v1/broker/*`, `/v1/knowledge/*`, `/v1/channels/*`, `/v1/harnesses/failover`).
 */
export const DASHBOARD_SCRIPT = `
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

  const state = {
    view: 'chat',
    mode: 'auto',
    room: 'general',
    activeSessionId: null,
    streaming: false,
    messages: [],
    sseLog: [],
    harnessPriority: [],
    kbPages: [],
    theme: localStorage.getItem('swarm-theme') || 'dark'
  };

  function applyTheme(t) {
    state.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('swarm-theme', t);
    const lbl = $('themeLabel');
    if (lbl) lbl.textContent = t === 'dark' ? '浅色' : '深色';
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        'content-type': 'application/json',
        'x-swarm-local-control': '1',
        ...(opts.headers || {})
      }
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) throw new Error(data?.error?.message || data?.error || ('HTTP ' + res.status));
    return data;
  }

  function renderMd(raw) {
    const src = String(raw || '');
    const blocks = [];
    let safe = src.replace(/\`\`\`([a-zA-Z0-9_-]*)[\\r\\n]+([\\s\\S]*?)\`\`\`/g, (_m, lang, code) => {
      const idx = blocks.length;
      blocks.push({ lang: lang || 'code', code: code.replace(/\\n$/, '') });
      return '@@CODEBLOCK_' + idx + '@@';
    });
    safe = esc(safe);
    safe = safe.replace(/\`([^\`]+)\`/g, '<code>$1</code>');
    safe = safe.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    safe = safe.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--info)">$1</a>');
    const paras = safe.split(/\\n{2,}/).map((p) => {
      if (p.trim().startsWith('- ')) {
        const items = p.trim().split('\\n').map((l) => '<li>' + l.replace(/^-\\s+/, '') + '</li>').join('');
        return '<ul>' + items + '</ul>';
      }
      return '<p>' + p.replace(/\\n/g, '<br/>') + '</p>';
    }).join('');
    return paras.replace(/@@CODEBLOCK_(\\d+)@@/g, (_m, i) => {
      const b = blocks[Number(i)];
      return '<div class="code-wrap"><div class="code-head"><span>' + esc(b.lang) +
        '</span><button class="code-copy" data-copy="' + encodeURIComponent(b.code) + '">复制</button></div><pre><code>' +
        esc(b.code) + '</code></pre></div>';
    });
  }

  function renderRichCard(card) {
    if (!card || typeof card !== 'object') return '';
    const tone = card.tone || 'info';
    const fields = Array.isArray(card.fields)
      ? '<div class="row" style="margin-top:6px">' + card.fields.map((f) => '<span class="tag">' + esc(f.label) + ': ' + esc(f.value) + '</span>').join('') + '</div>'
      : '';
    const actions = Array.isArray(card.actions) && card.actions.length
      ? '<div class="row" style="margin-top:10px">' + card.actions.map((a) =>
          '<button class="btn sm ' + (a.decision === 'approved' ? 'ok' : a.decision === 'rejected' ? 'danger' : '') +
          '" data-card-code="' + esc(a.approvalCode || a.approvalId || '') + '" data-card-decision="' + esc(a.decision || '') + '">' +
          esc(a.label) + '</button>'
        ).join('') + '</div>'
      : '';
    return '<div class="rich-card tone-' + esc(tone) + '"><strong>' + esc(card.title || 'Card') + '</strong>' +
      (Array.isArray(card.lines) && card.lines.length ? '<div class="muted" style="margin-top:4px">' + esc(card.lines.join(' / ')) + '</div>' : '') +
      fields + actions + '</div>';
  }

  function renderMessages() {
    const box = $('chatMessages');
    const hero = $('chatHero');
    if (!box || !hero) return;
    if (state.messages.length === 0) {
      hero.style.display = 'flex';
      box.innerHTML = '';
      return;
    }
    hero.style.display = 'none';
    box.innerHTML = state.messages.map((m) => {
      if (m.role === 'user') {
        return '<div class="msg user"><div class="bubble">' + esc(m.text) + '</div></div>';
      }
      return '<div class="msg assistant"><div class="avatar">S</div><div class="assistant-body">' +
        '<div class="assistant-meta"><strong>' + esc(m.author || 'Swarm') + '</strong><span>' + esc((m.at || '').slice(11, 19)) + '</span>' +
        (m.tag ? '<span class="tag">' + esc(m.tag) + '</span>' : '') + '</div>' +
        '<div class="md">' + renderMd(m.text) + '</div>' +
        (m.card ? renderRichCard(m.card) : '') +
        '</div></div>';
    }).join('');
    const scroller = $('chatScroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  function updateComposerButton() {
    const btn = $('sendBtn');
    const inp = $('composerInput');
    if (!btn || !inp) return;
    if (state.streaming) {
      btn.classList.add('stop');
      btn.disabled = false;
      btn.title = '停止当前运行';
      btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="2"/></svg>';
    } else {
      btn.classList.remove('stop');
      btn.disabled = !inp.value.trim();
      btn.title = '发送 (Enter)';
      btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
    }
  }

  function showView(name) {
    state.view = name;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = $('view-' + name);
    if (target) target.classList.add('active');
    document.querySelectorAll('.nav-item[data-view]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-view') === name);
    });
    const titles = {
      chat: 'Swarm 对话工作台',
      broker: '审批中心与安全 Broker',
      knowledge: '中文知识库（Git + Trigram）',
      channels: '多通道适配器',
      harnesses: '执行器优先级与容灾',
      live: '运行会话与实时事件流'
    };
    const titleEl = $('topbarTitle');
    if (titleEl) titleEl.textContent = titles[name] || 'Swarm Control Dashboard';
    const modeSel = $('modeSelect');
    if (modeSel) modeSel.style.display = name === 'chat' ? 'inline-block' : 'none';
    if (window.innerWidth <= 820) $('sidebar')?.classList.add('collapsed');
  }

  async function sendFromComposer(preset) {
    const inp = $('composerInput');
    if (state.streaming && !preset) {
      try {
        await api('/v1/live/interrupt', { method: 'POST', body: JSON.stringify({ content: 'Interrupted from Dashboard' }) });
        toast('已发送停止请求');
      } catch (e) { toast('停止失败：' + e.message); }
      state.streaming = false;
      updateComposerButton();
      return;
    }
    const text = (preset !== undefined ? preset : (inp?.value || '')).trim();
    if (!text) return;
    if (inp) { inp.value = ''; inp.style.height = 'auto'; }
    updateComposerButton();

    const nowIso = new Date().toISOString();
    state.messages.push({ role: 'user', text, at: nowIso });
    renderMessages();

    if (state.mode === 'webchat') {
      try {
        await api('/v1/channels/webchat/messages', {
          method: 'POST',
          body: JSON.stringify({ roomId: state.room, text })
        });
        toast('已写入 WebChat 房间 #' + state.room);
      } catch (e) {
        state.messages.push({ role: 'assistant', author: 'System', text: '发送失败：' + e.message, at: new Date().toISOString() });
        renderMessages();
      }
      return;
    }

    // Live Swarm Runtime Agent mode (auto, chat, coding_loop, full_swarm)
    state.streaming = true;
    const assistantMsg = { role: 'assistant', author: 'Swarm (' + state.mode + ')', text: '正在思考与编排…', at: new Date().toISOString(), tag: 'running' };
    state.messages.push(assistantMsg);
    renderMessages();
    updateComposerButton();
    try {
      const live = await api('/v1/live').catch(() => ({ status: 'idle' }));
      if (live.status === 'active') {
        await api('/v1/live/messages', { method: 'POST', body: JSON.stringify({ content: text }) });
        assistantMsg.text = '已将指令实时插入当前活跃会话（' + (live.active_target?.session_id || 'active') + '）。';
      } else {
        const started = await api('/v1/sessions', {
          method: 'POST',
          body: JSON.stringify({ objective: text, mode: state.mode })
        });
        state.activeSessionId = started.session?.session_id || started.run?.session_id || null;
        assistantMsg.text = '已启动运行 \`' + (started.run?.run_id || state.activeSessionId || 'session') + '\`（模式：' + state.mode + '），实时输出将流式更新在此。';
      }
      renderMessages();
      refreshSidebarSessions();
    } catch (e) {
      assistantMsg.tag = 'error';
      assistantMsg.text = '启动失败：' + e.message + '\\n\\n可切换顶部模式为 **WebChat 房间** 或检查模型 Provider 配置（\`swarm doctor\`）。';
      state.streaming = false;
      renderMessages();
      updateComposerButton();
    }
  }

  function connectSse() {
    try {
      const es = new EventSource('/v1/events');
      es.onmessage = (ev) => {
        let parsed = null;
        try { parsed = JSON.parse(ev.data); } catch { return; }
        state.sseLog.unshift({ at: new Date().toISOString().slice(11, 19), type: parsed.type || 'event', data: parsed });
        if (state.sseLog.length > 60) state.sseLog.length = 60;
        const livePre = $('liveStreamOut');
        if (livePre && state.view === 'live') {
          livePre.textContent = state.sseLog.map((x) => '[' + x.at + '] ' + x.type + ' ' + JSON.stringify(x.data).slice(0, 260)).join('\\n');
        }
        const last = state.messages[state.messages.length - 1];
        if (last && last.role === 'assistant' && state.streaming) {
          if (parsed.type === 'text' && parsed.delta) {
            if (last.text.startsWith('正在思考') || last.text.startsWith('已启动运行')) last.text = '';
            last.text += parsed.delta;
            renderMessages();
          } else if (parsed.type === 'complete' || parsed.type === 'done' || parsed.type === 'error') {
            if (parsed.content) last.text = parsed.content;
            if (parsed.error) last.text += '\\n\\n错误：' + parsed.error;
            last.tag = parsed.type === 'error' ? 'error' : 'done';
            state.streaming = false;
            renderMessages();
            updateComposerButton();
            refreshAll();
          }
        }
      };
    } catch { /* EventSource optional */ }
  }

  async function refreshSidebarSessions() {
    try {
      const [sess, wc] = await Promise.all([
        api('/v1/sessions?limit=10').catch(() => ({ sessions: [] })),
        api('/v1/channels/webchat/messages?room=' + encodeURIComponent(state.room)).catch(() => ({ rooms: [], messages: [] }))
      ]);
      const list = $('recentList');
      if (!list) return;
      const items = (sess.sessions || []).slice(0, 8);
      list.innerHTML = items.length
        ? items.map((s) =>
            '<button class="nav-item" data-session-id="' + esc(s.session_id) + '">' +
            '<span class="nav-left"><span>' + esc(s.objective || s.session_id) + '</span></span>' +
            '<span class="pill-count">' + esc(s.status || '') + '</span></button>'
          ).join('')
        : '<div class="muted" style="padding:6px 10px">暂无历史会话</div>';
      if (state.mode === 'webchat' && state.messages.length === 0 && (wc.messages || []).length > 0) {
        state.messages = wc.messages.map((m) => ({
          role: m.direction === 'inbound' ? 'user' : 'assistant',
          author: m.authorName,
          text: m.text,
          card: m.card,
          at: m.at
        }));
        renderMessages();
      }
    } catch {}
  }

  async function refreshAll() {
    try {
      const [health, sess, ch, brAppr, rtAppr, sp, cr, taint, hf, kb] = await Promise.all([
        api('/health'),
        api('/v1/sessions?limit=12').catch(() => ({ sessions: [] })),
        api('/v1/channels'),
        api('/v1/broker/approvals'),
        api('/v1/approvals?limit=20').catch(() => ({ pending_requests: [] })),
        api('/v1/broker/spaces'),
        api('/v1/broker/credentials'),
        api('/v1/broker/taint'),
        api('/v1/harnesses/failover'),
        api('/v1/knowledge/pages')
      ]);

      const dot = $('statusDot');
      const txt = $('statusText');
      if (dot) dot.className = 'dot ' + (health.ok ? 'ok' : 'err');
      if (txt) txt.textContent = health.ok ? 'Gateway 在线' : 'Gateway 离线';

      const pendingCount = (brAppr.approvals || []).filter((a) => a.status === 'pending').length + (rtAppr.pending_requests || []).length;
      const badge = $('apprBadge');
      if (badge) {
        badge.textContent = String(pendingCount);
        badge.className = 'pill-count' + (pendingCount > 0 ? ' warn' : '');
      }

      // Approvals & Broker view
      const apEl = $('brokerApprovalsList');
      if (apEl) {
        const all = brAppr.approvals || [];
        apEl.innerHTML = all.length
          ? all.map((a) =>
              '<div class="item-row"><div class="between"><strong>' + esc(a.code) + ' · ' + esc(a.tool) + '</strong>' +
              '<span class="tag ' + (a.status === 'approved' ? 'ok' : a.status === 'pending' ? 'warn' : 'danger') + '">' + esc(a.status) + '</span></div>' +
              '<div class="muted" style="margin:6px 0">' + esc(a.summary) + '</div>' +
              (a.status === 'pending'
                ? '<div class="row"><button class="btn sm ok" data-decide-code="' + esc(a.code) + '" data-decide-act="approve">批准</button>' +
                  '<button class="btn sm danger" data-decide-code="' + esc(a.code) + '" data-decide-act="reject">拒绝</button></div>'
                : '<div class="muted">决定人：' + esc(a.decidedBy || '-') + '</div>') +
              '</div>'
            ).join('')
          : '<div class="muted">当前无待处理审批，高危飞书办公操作或 Broker 请求会自动出现在这里。</div>';
      }
      if ($('spacesOut')) $('spacesOut').textContent = JSON.stringify({ spaces: sp.spaces, credentials: cr.credentials, taint: taint.taint }, null, 2);

      // Channels view
      const chEl = $('channelsGrid');
      if (chEl) {
        chEl.innerHTML = (ch.channels || []).map((c) => {
          const caps = Object.entries(c.capabilities || {}).filter(([, v]) => v).map(([k]) => '<span class="tag ok">' + esc(k) + '</span>').join(' ');
          return '<div class="card"><div class="between"><h3>' + esc(c.label) + '</h3><span class="tag">' + esc(c.id) + '</span></div>' +
            '<div class="row" style="margin:8px 0 10px">' + (caps || '<span class="muted">基础收发</span>') + '</div>' +
            '<div class="muted">已绑定凭据空间：' + ((c.configuredSpaces || []).length ? esc(c.configuredSpaces.join(', ')) : '尚未在 Vault 配置') + '</div>' +
            (c.consoleUrl ? '<div style="margin-top:10px"><a class="btn sm" href="' + esc(c.consoleUrl) + '" target="_blank" rel="noopener">打开飞书开放平台 ↗</a></div>' : '') +
            '</div>';
        }).join('');
      }

      // Harnesses view
      state.harnessPriority = [...(hf.priority || [])];
      renderHarnesses(hf.states || []);

      // Knowledge view
      state.kbPages = kb.pages || [];
      renderKbList(state.kbPages);

      // Live & Health view
      if ($('gatewayHealthOut')) $('gatewayHealthOut').textContent = JSON.stringify({ ok: health.ok, service: health.service, routesCount: (health.routes || []).length, sessions: (sess.sessions || []).length }, null, 2);
      if ($('sessionsJsonOut')) $('sessionsJsonOut').textContent = JSON.stringify(sess.sessions || [], null, 2);
      refreshSidebarSessions();
    } catch (e) {
      const dot = $('statusDot');
      const txt = $('statusText');
      if (dot) dot.className = 'dot err';
      if (txt) txt.textContent = '连接断开';
    }
  }

  function renderHarnesses(states) {
    const byId = new Map(states.map((s) => [s.harnessId, s]));
    const el = $('harnessList');
    if (!el) return;
    el.innerHTML = state.harnessPriority.map((id, idx) => {
      const st = byId.get(id) || { failures: 0 };
      const degraded = Boolean(st.degradedUntil);
      return '<div class="item-row between"><div class="row"><span class="tag">#' + (idx + 1) + '</span><strong>' + esc(id) + '</strong>' +
        (degraded ? '<span class="tag warn">冷却中 · ' + esc(st.reason || 'degraded') + '</span>' : '<span class="tag ok">健康</span>') +
        '</div><div class="row">' +
        '<button class="btn sm" data-hmv="' + idx + '" data-hdir="-1"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button class="btn sm" data-hmv="' + idx + '" data-hdir="1"' + (idx === state.harnessPriority.length - 1 ? ' disabled' : '') + '>↓</button>' +
        (degraded ? '<button class="btn sm ok" data-hreset="' + esc(id) + '">恢复健康</button>' : '') +
        '</div></div>';
    }).join('');
  }

  function renderKbList(pages) {
    const el = $('kbPageList');
    if (!el) return;
    el.innerHTML = pages.length
      ? pages.map((p) =>
          '<button class="nav-item" data-kb-scope="' + esc(p.scope) + '" data-kb-path="' + esc(p.path) + '">' +
          '<span class="nav-left"><span>' + esc(p.title || p.path) + '</span></span>' +
          '<span class="pill-count">' + esc(p.scope) + '</span></button>'
        ).join('')
      : '<div class="muted" style="padding:8px">知识库为空，可在右侧创建第一篇 Markdown 文档。</div>';
  }

  // Event bindings
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.view) { showView(t.dataset.view); return; }
    if (t.dataset.starter) { showView('chat'); await sendFromComposer(t.dataset.starter); return; }
    if (t.dataset.copy) {
      navigator.clipboard?.writeText(decodeURIComponent(t.dataset.copy));
      toast('代码已复制');
      return;
    }
    if (t.dataset.decideCode) {
      try {
        await api('/v1/broker/approvals/' + encodeURIComponent(t.dataset.decideCode) + '/' + t.dataset.decideAct, { method: 'POST', body: '{}' });
        toast((t.dataset.decideAct === 'approve' ? '已批准 ' : '已拒绝 ') + t.dataset.decideCode);
        refreshAll();
      } catch (e) { toast('操作失败：' + e.message); }
      return;
    }
    if (t.dataset.cardCode && t.dataset.cardDecision) {
      try {
        await api('/v1/channels/feishu/card-action', {
          method: 'POST',
          body: JSON.stringify({ approvalCode: t.dataset.cardCode, decision: t.dataset.cardDecision })
        });
        toast('审批卡片状态已更新');
        refreshAll();
      } catch (e) { toast('卡片回调失败：' + e.message); }
      return;
    }
    if (t.dataset.hmv !== undefined) {
      const i = Number(t.dataset.hmv);
      const j = i + Number(t.dataset.hdir);
      if (j >= 0 && j < state.harnessPriority.length) {
        const tmp = state.harnessPriority[i];
        state.harnessPriority[i] = state.harnessPriority[j];
        state.harnessPriority[j] = tmp;
        const next = await api('/v1/harnesses/failover', { method: 'PUT', body: JSON.stringify({ priority: state.harnessPriority }) });
        state.harnessPriority = next.priority;
        renderHarnesses(next.states || []);
        toast('执行器容灾顺序已保存');
      }
      return;
    }
    if (t.dataset.hreset) {
      const next = await api('/v1/harnesses/failover', { method: 'PUT', body: JSON.stringify({ markHealthy: t.dataset.hreset }) });
      renderHarnesses(next.states || []);
      toast(t.dataset.hreset + ' 已恢复健康');
      return;
    }
    if (t.dataset.kbScope && t.dataset.kbPath) {
      try {
        const res = await api('/v1/knowledge/page?scope=' + encodeURIComponent(t.dataset.kbScope) + '&path=' + encodeURIComponent(t.dataset.kbPath));
        if (res.page) {
          $('kbScope').value = res.page.scope;
          $('kbPath').value = res.page.path;
          $('kbTitle').value = res.page.title;
          $('kbBody').value = res.page.body;
          toast('已载入 ' + res.page.path);
        }
      } catch (e) { toast('读取失败：' + e.message); }
      return;
    }
    if (t.dataset.sessionId) {
      try {
        const detail = await api('/v1/sessions/' + encodeURIComponent(t.dataset.sessionId));
        showView('chat');
        state.activeSessionId = t.dataset.sessionId;
        state.messages = [
          { role: 'user', text: detail.objective || t.dataset.sessionId, at: detail.created_at || '' },
          { role: 'assistant', author: 'Session Snapshot', text: detail.final_summary || ('状态：**' + (detail.status || 'unknown') + '**\\n\\n\`\`\`json\\n' + JSON.stringify(detail, null, 2).slice(0, 1800) + '\\n\`\`\`'), at: detail.updated_at || '', tag: detail.status }
        ];
        renderMessages();
      } catch (e) { toast('加载会话失败：' + e.message); }
    }
  });

  $('newChatBtn')?.addEventListener('click', () => {
    state.messages = [];
    state.activeSessionId = null;
    showView('chat');
    renderMessages();
    $('composerInput')?.focus();
  });
  $('toggleSidebarBtn')?.addEventListener('click', () => $('sidebar')?.classList.toggle('collapsed'));
  $('topbarMenuBtn')?.addEventListener('click', () => $('sidebar')?.classList.toggle('collapsed'));
  $('themeBtn')?.addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
  $('refreshBtn')?.addEventListener('click', () => { refreshAll(); toast('已刷新状态'); });
  $('modeSelect')?.addEventListener('change', (e) => {
    state.mode = e.target.value;
    toast('已切换模式：' + state.mode);
  });

  const composer = $('composerInput');
  composer?.addEventListener('input', () => {
    composer.style.height = 'auto';
    composer.style.height = Math.min(composer.scrollHeight, 180) + 'px';
    updateComposerButton();
  });
  composer?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!state.streaming) void sendFromComposer();
    }
  });
  $('sendBtn')?.addEventListener('click', () => void sendFromComposer());

  $('egressCheckBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/broker/egress/check', {
        method: 'POST',
        body: JSON.stringify({ url: $('egressUrl').value.trim(), method: $('egressMethod').value })
      });
      $('egressOut').textContent = JSON.stringify(res, null, 2);
    } catch (e) { $('egressOut').textContent = e.message; }
  });

  $('saveSpaceBtn')?.addEventListener('click', async () => {
    try {
      const id = $('spaceIdInput').value.trim();
      const label = $('spaceLabelInput').value.trim() || id;
      const kind = $('spaceKindSelect').value;
      const chatIds = $('spaceChatsInput').value.split(',').map((s) => s.trim()).filter(Boolean);
      await api('/v1/broker/spaces', {
        method: 'POST',
        body: JSON.stringify({ id, kind, label, channels: chatIds.length ? [{ source: 'feishu', chatIds }] : [] })
      });
      toast('空间 ' + id + ' 已保存');
      refreshAll();
    } catch (e) { toast('保存失败：' + e.message); }
  });

  $('kbSearchBtn')?.addEventListener('click', async () => {
    try {
      const q = $('kbQuery').value.trim();
      const res = await api('/v1/knowledge/search?q=' + encodeURIComponent(q));
      $('kbSearchOut').textContent = (res.hits || []).length
        ? JSON.stringify(res.hits, null, 2)
        : '未命中结果';
    } catch (e) { toast('检索失败：' + e.message); }
  });
  $('kbReindexBtn')?.addEventListener('click', async () => {
    const res = await api('/v1/knowledge/reindex', { method: 'POST', body: '{}' });
    toast('已重建索引（更新 ' + res.indexed + ' 篇）');
    refreshAll();
  });
  $('kbCommitBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/v1/knowledge/page', {
        method: 'PUT',
        body: JSON.stringify({
          scope: $('kbScope').value.trim() || 'shared',
          path: $('kbPath').value.trim(),
          title: $('kbTitle').value.trim(),
          body: $('kbBody').value
        })
      });
      toast('已提交至 Git：' + res.page.path);
      refreshAll();
    } catch (e) { toast('提交失败：' + e.message); }
  });

  applyTheme(state.theme);
  updateComposerButton();
  connectSse();
  refreshAll();
})();
`;
