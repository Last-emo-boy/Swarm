# Swarm Workspace Architecture

`agent-swarm-cli` is organized as an acyclic npm workspaces monorepo with 16 focused `@swarm/*` packages and a thin root CLI shell (`src/index.ts`).

## Workspace Package Topology

```mermaid
flowchart TD
  CLI["root CLI shell (src/index.ts)"]
  TUI["@swarm/tui"]
  GW["@swarm/gateway"]
  SA["@swarm/superagent"]
  SYM["@swarm/symphony"]
  RT["@swarm/runtime"]
  DIR["@swarm/directory"]
  TOOL["@swarm/tooling"]
  MESH["@swarm/mesh"]
  PROV["@swarm/providers"]
  USAGE["@swarm/usage"]
  STORE["@swarm/storage"]
  KB["@swarm/knowledge"]
  BRK["@swarm/broker"]
  REN["@swarm/tui-renderer"]
  PROTO["@swarm/protocol"]
  CFG["@swarm/config"]

  CLI --> TUI
  CLI --> GW
  CLI --> SA
  CLI --> SYM
  CLI --> RT

  TUI --> GW
  TUI --> SA
  TUI --> SYM
  TUI --> RT
  TUI --> DIR
  TUI --> REN

  GW --> SYM
  GW --> RT
  GW --> KB
  GW --> BRK
  SA --> RT
  SA --> DIR
  SA --> MESH
  SA --> TOOL
  SA --> KB
  SA --> BRK
  SYM --> RT
  KB --> BRK
  KB --> CFG
  BRK --> PROTO
  BRK --> CFG

  RT --> TOOL
  RT --> MESH
  RT --> PROV
  RT --> USAGE
  RT --> STORE

  DIR --> TOOL
  DIR --> MESH
  TOOL --> STORE
  TOOL --> PROTO
  TOOL --> CFG
  MESH --> PROTO
  MESH --> CFG
  PROV --> USAGE
  PROV --> CFG
  USAGE --> STORE
  USAGE --> CFG
  STORE --> PROTO
  STORE --> CFG
```

### Package Inventory

| Layer | Package | Responsibility |
| --- | --- | --- |
| Foundation | `@swarm/config` | Settings schema, defaults, normalization, provider catalog, Swarm home/root paths, version lookup |
| Foundation | `@swarm/protocol` | Swarm v2 envelopes, task/work/handoff contracts, tool action schemas, path-boundary & person-command contracts |
| Foundation | `@swarm/tui-renderer` | Zero-runtime-dependency DOM terminal renderer, layout engine, screen diffing, mouse/input/selection primitives |
| Core Infra | `@swarm/storage` | SQLite persistence (`node:sqlite`) for sessions, tasks, traces, envelopes, blackboard, approvals, workers, handoffs, memory |
| Core Infra | `@swarm/usage` | Token usage ledger, pricing resolution, budget tracking, and usage summaries |
| Core Infra | `@swarm/providers` | Model provider adapters (`OpenAIProvider`, chat/messages protocols, streaming, usage reporting) |
| Core Infra | `@swarm/broker` | Spaces isolation, AES-256-GCM credential vault, taint disclosure guard, immutable capability policy table, blocking action approvals, idempotency ledger, SSRF/read-only egress policy |
| Core Infra | `@swarm/knowledge` | Git-backed Markdown knowledge base per scope, automatic `INDEX.md`, CJK-friendly SQLite trigram search (`node:sqlite`), taint-enforced reads/writes, background `distill` |
| Core Infra | `@swarm/mesh` | Paired-node identity, Ed25519 grants, peer RPC/health, lending & borrowing tool surfaces |
| Capabilities | `@swarm/tooling` | Four layered sub-domains: `lsp` → `tools` → `extensions` & `harness` (LSP clients, local tools, sandbox/permissions, MCP/skills/plugins, external harnesses) |
| Capabilities | `@swarm/directory` | Pure deterministic capability directory builder and prompt/card renderers |
| Orchestration | `@swarm/runtime` | `SwarmRuntime`, envelope router, coding agent loop, orchestrator, live control, worker/handoff lifecycle, checkpoints |
| Domains | `@swarm/symphony` | Workflow parser, local WorkItem scheduler, preview/daemon lifecycle, workspace manager |
| Domains | `@swarm/superagent` | Pure ticket state core (`src/core/`), host daemon, router/assessor, memory/chatter, unified Channel Adapters (Feishu Card 2.0/Reactions/Scopes/Workspace Tools, QQ, WeChat, WebChat, GitHub), Harness failover, taint-guarded outbox, ticket VM gateway |
| Surfaces | `@swarm/gateway` | Local HTTP/SSE control-plane server, auth/CORS guards, session/run/approval/doctor/checkpoint/Symphony/Broker/Knowledge/Channels/Failover APIs, and self-contained Web Control Dashboard (`/dashboard`) |
| Surfaces | `@swarm/tui` | Interactive terminal UI (`SwarmChatApp`), conversation viewport, slash commands, approval overlays, tickets/kernel panes |
| Entrypoint | `src/` (root) | Thin CLI dispatcher (`src/index.ts`), smoke runner (`src/smoke.ts`), local evals (`src/evals/`), architecture & doc contract tests |

## Layering & Boundary Rules

1. **Strict Acyclic Package DAG**: Workspace dependencies in both `packages/*/package.json` and actual TypeScript source imports must form a DAG, and every cross-package import must be declared in the importing package's `package.json`.
2. **No Cross-Package Relative Escapes**: No file under `packages/<pkg>/src/` may escape its package root via `../..` relative imports; cross-package access goes exclusively through declared `@swarm/*` export subpaths.
3. **`@swarm/tooling` Sub-Domain Layering**: Internal imports inside `packages/tooling/src/` follow a strict hierarchy:
   - `lsp/` has no dependency on `tools/`, `extensions/`, or `harness/`.
   - `tools/` may depend on `lsp/`.
   - `extensions/` and `harness/` may depend on `lsp/` and `tools/`, never on each other.
4. **Zero Internal Value-Import Cycles**: Every one of the 14 workspace packages and root `src/` maintains a strictly acyclic file-level value-import graph (preventing ESM TDZ hazards).
5. **Pure Superagent Core (`packages/superagent/src/core/`)**: Non-test source files inside `packages/superagent/src/core/` may only import relative files inside `core/` and `node:crypto` — no filesystem, network, SQLite, child-process, or `@swarm/*` runtime I/O.
6. **Dependency-Inversion Hooks**:
   - `@swarm/runtime/hooks` lets higher-level packages (`@swarm/symphony`, root evals) register system-loop factories without introducing reverse imports from `@swarm/runtime`.
   - `@swarm/tui/evals-hook` decouples the TUI slash `/eval` surface from `src/evals/`.

## Extension Points

- **Model Providers (`@swarm/providers`, `@swarm/config`)**: Add provider catalog definitions and protocol adapters without touching orchestration or UI layers.
- **Agent Harnesses (`@swarm/tooling/harness`)**: Register external CLI harnesses (e.g., Codex, Claude, OpenCode) with uniform sign-in checks and execution adapters.
- **Tools, MCP, Skills, Plugins & LSP (`@swarm/tooling`)**: Expose new capabilities through the unified capability plane (`@swarm/tooling/extensions`), backed by path-boundary checks (`@swarm/protocol`) and risk/sandbox policies (`@swarm/tooling/tools`).
- **Control Plane & Frontends (`@swarm/gateway`, `@swarm/tui`, `@swarm/tui-renderer`)**: Build alternative UIs or automation clients against `@swarm/runtime` and `@swarm/gateway` without duplicating storage or orchestration logic.

## Development Commands

### Per-Package Commands

Every `@swarm/*` package defines uniform `build`, `check`, and `test` scripts:

```bash
npm run check -w @swarm/runtime
npm run build -w @swarm/tui-renderer
npm test -w @swarm/tooling

# Run across all 14 workspace packages
npm run check --workspaces
npm test --workspaces
```

### Repository-Wide Gates

```bash
npm run check          # Typecheck src/, packages/*/src/, and scripts/
npm run build          # Composite TypeScript build (tsc -b tsconfig.build.json)
npm test               # Full unit + integration + architecture test suite
npm run smoke          # End-to-end local CLI/TUI/Gateway/Symphony smoke suite
npm run release:gate   # Parity & evidence release gate
```

## Automated Architectural Guardrails

`src/architecture.test.ts` continuously enforces all structural invariants as part of `npm test`:

- Acyclic workspace dependency graph in both `package.json` manifests and TypeScript source imports, with no undeclared `@swarm/*` imports.
- Zero relative path escapes outside any package root.
- Strict `@swarm/tooling` internal sub-domain layering (`lsp -> tools -> extensions & harness`).
- Zero internal value-import cycles across all 14 workspace packages and root `src/`.
- Pure `packages/superagent/src/core/` boundary (core-relative imports and `node:crypto` only).
- Non-test TypeScript source file ceiling of **900 lines** across the entire repository.
- Every workspace package exposes `build`, `check`, and `test` scripts and owns at least one `*.test.ts(x)` file.
- Dead `ink` dependency and obsolete `src/types/node-sqlite.d.ts` shim remain removed.

## Scope & Claim Boundaries

Swarm is a **local CLI/TUI-first**, evidence-bounded runtime providing an evidence-backed local Swarm v2 protocol surface. As documented in `README.md`, `docs/PRD.md`, `docs/WORK_KERNEL.md`, and `docs/SWARM_V2_PROTOCOL_RFC.md`, cross-host distributed network transport hardening, hook-race approval arbitration, broader checkpoint orchestration beyond the bounded Gateway checkpoint route, and richer WorkSource write operations remain deferred or bounded.
