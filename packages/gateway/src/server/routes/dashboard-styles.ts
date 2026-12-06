/**
 * ChatGPT-inspired design system for Swarm's local Gateway Dashboard.
 * Supports authentic Dark (#171717 / #212121 / #2f2f2f) and Light (#f9f9f9 / #ffffff / #f4f4f4) themes.
 */
export const DASHBOARD_STYLES = `
:root {
  --sidebar-bg: #171717;
  --bg: #212121;
  --surface: #2f2f2f;
  --surface-hover: #383838;
  --surface-subtle: #262626;
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text: #ececec;
  --text-secondary: #b4b4b4;
  --text-muted: #8e8e8e;
  --btn-primary-bg: #ffffff;
  --btn-primary-fg: #0d0d0d;
  --ok: #10a37f;
  --warn: #f59e0b;
  --danger: #ef4444;
  --info: #3b82f6;
  --code-bg: #0d0d0d;
  --shadow-composer: 0 6px 24px rgba(0, 0, 0, 0.28);
  --radius-md: 12px;
  --radius-lg: 18px;
  --radius-pill: 26px;
}

[data-theme="light"] {
  --sidebar-bg: #f9f9f9;
  --bg: #ffffff;
  --surface: #f4f4f4;
  --surface-hover: #ececec;
  --surface-subtle: #fafafa;
  --border: rgba(0, 0, 0, 0.08);
  --border-strong: rgba(0, 0, 0, 0.15);
  --text: #0d0d0d;
  --text-secondary: #4a4a4a;
  --text-muted: #737373;
  --btn-primary-bg: #0d0d0d;
  --btn-primary-fg: #ffffff;
  --code-bg: #f5f5f5;
  --shadow-composer: 0 4px 20px rgba(0, 0, 0, 0.07);
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; padding: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  background: var(--bg);
  color: var(--text);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
}

.app { display: flex; height: 100dvh; width: 100vw; overflow: hidden; }

/* Sidebar */
.sidebar {
  width: 260px;
  min-width: 260px;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  transition: margin-left 0.2s ease, transform 0.2s ease;
  z-index: 30;
}
.sidebar.collapsed { margin-left: -260px; }

.sb-top {
  height: 52px;
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 8px;
  font-weight: 600;
  font-size: 14px;
  letter-spacing: -0.01em;
}
.brand-mark {
  width: 24px; height: 24px; border-radius: 7px;
  background: var(--btn-primary-bg); color: var(--btn-primary-fg);
  display: inline-flex; align-items: center; justify-content: center;
  font-weight: 700; font-size: 13px;
}
.icon-btn {
  width: 34px; height: 34px; border-radius: 8px;
  border: none; background: transparent; color: var(--text-secondary);
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; transition: background 0.15s, color 0.15s;
}
.icon-btn:hover { background: var(--surface); color: var(--text); }

.sb-new {
  margin: 4px 10px 10px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  display: flex; align-items: center; gap: 9px;
  font-size: 13.5px; font-weight: 500;
  cursor: pointer; transition: background 0.15s;
}
.sb-new:hover { background: var(--surface); }

.sb-scroll { flex: 1; overflow-y: auto; padding: 0 10px 12px; }
.sb-label {
  font-size: 11px; font-weight: 600; color: var(--text-muted);
  padding: 12px 10px 6px; text-transform: uppercase; letter-spacing: 0.04em;
}
.nav-item {
  width: 100%; border: none; background: transparent; color: var(--text-secondary);
  padding: 8px 10px; border-radius: 9px;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  cursor: pointer; font-size: 13.5px; text-align: left;
  transition: background 0.14s, color 0.14s;
}
.nav-item:hover { background: var(--surface); color: var(--text); }
.nav-item.active { background: var(--surface); color: var(--text); font-weight: 500; }
.nav-left { display: flex; align-items: center; gap: 9px; min-width: 0; }
.nav-left span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.pill-count {
  font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px;
  background: var(--surface-hover); color: var(--text-secondary);
}
.pill-count.warn { background: rgba(245, 158, 11, 0.2); color: var(--warn); }

.sb-footer {
  padding: 10px 12px;
  border-top: 1px solid var(--border);
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.status-chip { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-secondary); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-muted); }
.dot.ok { background: var(--ok); box-shadow: 0 0 0 3px rgba(16, 163, 127, 0.18); }
.dot.err { background: var(--danger); }

/* Main Viewport */
.main { flex: 1; display: flex; flex-direction: column; min-width: 0; position: relative; background: var(--bg); }
.topbar {
  height: 52px; padding: 0 16px;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
  flex-shrink: 0;
}
.topbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
.topbar-title { font-size: 15px; font-weight: 600; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mode-select {
  appearance: none; background: transparent; color: var(--text);
  border: 1px solid var(--border); border-radius: 9px;
  padding: 5px 10px; font-size: 13px; font-weight: 500; cursor: pointer;
}
.mode-select:hover { background: var(--surface); }
.mode-select option { background: var(--bg); color: var(--text); }

.view { display: none; flex: 1; min-height: 0; flex-direction: column; }
.view.active { display: flex; }

/* Chat View (ChatGPT Centerpiece) */
.chat-scroll { flex: 1; overflow-y: auto; padding: 24px 16px 140px; scroll-behavior: smooth; }
.chat-inner { max-width: 768px; margin: 0 auto; width: 100%; }

.hero {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  min-height: calc(100dvh - 260px); text-align: center; padding: 20px 0;
}
.hero h2 { font-size: 28px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 8px; }
.hero p { color: var(--text-muted); margin: 0 0 28px; font-size: 14px; }
.starter-grid {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px;
  width: 100%; max-width: 640px;
}
.starter-card {
  text-align: left; padding: 13px 15px; border-radius: 14px;
  border: 1px solid var(--border); background: transparent; color: var(--text);
  cursor: pointer; transition: background 0.15s, border-color 0.15s;
}
.starter-card:hover { background: var(--surface); border-color: var(--border-strong); }
.starter-card strong { display: block; font-size: 13.5px; margin-bottom: 2px; font-weight: 500; }
.starter-card span { font-size: 12px; color: var(--text-muted); }

.msg { display: flex; margin-bottom: 22px; gap: 14px; animation: fadeUp 0.18s ease; }
@keyframes fadeUp { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
.msg.user { justify-content: flex-end; }
.msg.user .bubble {
  max-width: 78%; background: var(--surface); color: var(--text);
  padding: 11px 16px; border-radius: 20px; white-space: pre-wrap; word-break: break-word;
}
.msg.assistant { align-items: flex-start; }
.avatar {
  width: 28px; height: 28px; border-radius: 50%; flex-shrink: 0; margin-top: 2px;
  background: var(--btn-primary-bg); color: var(--btn-primary-fg);
  display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700;
}
.assistant-body { flex: 1; min-width: 0; }
.assistant-meta { font-size: 11.5px; color: var(--text-muted); margin-bottom: 4px; display: flex; gap: 8px; align-items: center; }
.md p { margin: 0 0 10px; }
.md p:last-child { margin-bottom: 0; }
.md ul, .md ol { margin: 6px 0 10px; padding-left: 20px; }
.md code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px; background: var(--surface); padding: 2px 5px; border-radius: 5px;
}
.code-wrap { margin: 10px 0; border-radius: 10px; overflow: hidden; border: 1px solid var(--border); background: var(--code-bg); }
.code-head {
  display: flex; justify-content: space-between; align-items: center;
  padding: 6px 12px; font-size: 11.5px; color: var(--text-muted); background: var(--surface-subtle);
}
.code-copy { border: none; background: transparent; color: var(--text-secondary); cursor: pointer; font-size: 11.5px; }
.code-copy:hover { color: var(--text); }
.code-wrap pre { margin: 0; padding: 12px; overflow-x: auto; font-size: 12.5px; line-height: 1.5; }
.code-wrap pre code { background: transparent; padding: 0; }

/* Floating Composer */
.composer-dock {
  position: absolute; bottom: 0; left: 0; right: 0;
  padding: 12px 16px 18px;
  background: linear-gradient(to top, var(--bg) 72%, transparent);
  pointer-events: none;
}
.composer-wrap {
  max-width: 768px; margin: 0 auto; pointer-events: auto;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius-pill); padding: 10px 12px 10px 18px;
  box-shadow: var(--shadow-composer);
  display: flex; flex-direction: column; gap: 8px;
}
.composer-wrap:focus-within { border-color: var(--border-strong); }
.composer-input {
  width: 100%; border: none; outline: none; resize: none; background: transparent;
  color: var(--text); font: inherit; font-size: 14.5px; line-height: 1.5;
  max-height: 180px; min-height: 24px;
}
.composer-input::placeholder { color: var(--text-muted); }
.composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.composer-hints { font-size: 11.5px; color: var(--text-muted); display: flex; align-items: center; gap: 8px; }
.send-btn {
  width: 34px; height: 34px; border-radius: 50%; border: none;
  background: var(--btn-primary-bg); color: var(--btn-primary-fg);
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; transition: opacity 0.15s, transform 0.12s;
}
.send-btn:hover { opacity: 0.88; }
.send-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.send-btn.stop { background: var(--danger); color: #fff; }

/* Panel Views (Approvals, Knowledge, Channels, Harnesses, Live) */
.panel-scroll { flex: 1; overflow-y: auto; padding: 24px; }
.panel-inner { max-width: 1020px; margin: 0 auto; width: 100%; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; flex-wrap: wrap; }
.panel-head h2 { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.015em; }
.panel-head p { margin: 2px 0 0; font-size: 13px; color: var(--text-muted); }

.cards-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; margin-bottom: 18px; }
.split-grid { display: grid; grid-template-columns: 320px 1fr; gap: 16px; align-items: start; }
.card {
  background: var(--surface-subtle); border: 1px solid var(--border);
  border-radius: var(--radius-md); padding: 16px;
}
.card h3 { margin: 0 0 10px; font-size: 14.5px; font-weight: 600; }
.item-row {
  padding: 12px; border-radius: 10px; border: 1px solid var(--border);
  background: var(--bg); margin-bottom: 10px;
}
.item-row:last-child { margin-bottom: 0; }
.rich-card {
  border-radius: 12px; border: 1px solid var(--border); background: var(--surface-subtle);
  padding: 12px 14px; margin-top: 8px; border-left: 3px solid var(--info);
}
.rich-card.tone-decide { border-left-color: var(--warn); }
.rich-card.tone-done { border-left-color: var(--ok); }
.rich-card.tone-fail { border-left-color: var(--danger); }

.field-input, .field-textarea, .field-select {
  width: 100%; background: var(--bg); color: var(--text);
  border: 1px solid var(--border); border-radius: 9px;
  padding: 8px 11px; font: inherit; font-size: 13px; margin-bottom: 8px;
}
.field-input:focus, .field-textarea:focus { outline: none; border-color: var(--border-strong); }
.btn {
  border-radius: 9px; padding: 7px 13px; font-size: 13px; font-weight: 500;
  cursor: pointer; border: 1px solid var(--border); background: var(--surface); color: var(--text);
  display: inline-flex; align-items: center; gap: 6px; transition: background 0.14s;
}
.btn:hover { background: var(--surface-hover); }
.btn.primary { background: var(--btn-primary-bg); color: var(--btn-primary-fg); border-color: transparent; }
.btn.ok { background: var(--ok); color: #fff; border-color: transparent; }
.btn.danger { background: rgba(239, 68, 68, 0.14); color: var(--danger); border-color: rgba(239, 68, 68, 0.3); }
.btn.sm { padding: 4px 10px; font-size: 12px; }

.tag {
  display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text-secondary);
}
.tag.ok { color: var(--ok); border-color: rgba(16, 163, 127, 0.35); background: rgba(16, 163, 127, 0.1); }
.tag.warn { color: var(--warn); border-color: rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.1); }
.tag.danger { color: var(--danger); border-color: rgba(239, 68, 68, 0.35); background: rgba(239, 68, 68, 0.1); }

.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.between { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.muted { color: var(--text-muted); font-size: 12.5px; }
pre.json-box {
  background: var(--code-bg); border: 1px solid var(--border); border-radius: 10px;
  padding: 11px; overflow: auto; max-height: 280px; font-size: 12px; margin: 8px 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.toast {
  position: fixed; top: 14px; left: 50%; transform: translateX(-50%) translateY(-16px);
  background: var(--btn-primary-bg); color: var(--btn-primary-fg);
  padding: 8px 16px; border-radius: 999px; font-size: 13px; font-weight: 500;
  opacity: 0; pointer-events: none; transition: opacity 0.2s, transform 0.2s; z-index: 90;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}
.toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

@media (max-width: 820px) {
  .sidebar { position: fixed; top: 0; bottom: 0; left: 0; }
  .sidebar.collapsed { margin-left: 0; transform: translateX(-100%); }
  .starter-grid { grid-template-columns: 1fr; }
  .split-grid { grid-template-columns: 1fr; }
}
`;
