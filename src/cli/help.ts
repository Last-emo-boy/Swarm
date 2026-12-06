export function printHelp(args: string[] = []): void {
  const binary = process.platform === "win32" ? "swarm" : "swarm";
  console.log(`Agent Swarm Protocol CLI

Usage:
  ${binary} [--debug] [--debug-trace]
  ${binary} --version
  ${binary} update [--check]
  ${binary} usage [--since 24h|7d|30d|<date>] [--by model|provider|harness|device|ticket|day|source|purpose] [--all-devices] [--json]
  ${binary} --yolo
  ${binary} yolo
  ${binary} chat [--debug]
  ${binary} run [--mode auto|chat|coding_loop|full_swarm] [--resume <session_id>|--continue] [--max-turns N] [--max-tool-calls N] [--allowed-tools A,B] [--disallowed-tools A,B] [--add-dir DIR] [--skill NAME] [--skills A,B] [--mcp-config JSON_OR_FILE] [--strict-mcp-config] [--system-prompt TEXT] [--append-system-prompt TEXT] [--permission-mode ask|auto-edit|full-auto|yolo] [--approval-mode fail|wait] [--approval-timeout-ms N] [--sandbox workspace-write|read-only] [--read-only] [--json|--stream-json|--output-format text|json|stream-json] [--report <path>] [--telemetry <path>] [--trajectory <path>] <objective>
  ${binary} work [run flags] <objective>
  ${binary} watch [--gateway-url <url>] [--protocol runtime|work] [--jsonl]
  ${binary} live [--gateway-url <url>] [--json]
  ${binary} reply <message> [--gateway-url <url>] [--request-id <id>] [--json]
  ${binary} interrupt [message] [--gateway-url <url>] [--request-id <id>] [--json]
  ${binary} attach [session_id|latest] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]
  ${binary} resume <session_id|latest> [message] [--workspace <path>] [resume flags]
  ${binary} continue [message] [--workspace <path>] [resume flags]
  ${binary} runs [list] [--gateway-url <url>] [--json]
  ${binary} runs show <run_id|latest> [--gateway-url <url>] [--json]
  ${binary} runs watch [run_id|latest] [--gateway-url <url>] [--protocol runtime|work] [--jsonl]
  ${binary} checkpoints [list] [--workspace <path>] [--json]
  ${binary} checkpoints create <name> [--reason <text>] [--workspace <path>] [--json]
  ${binary} checkpoints revert [checkpoint_id|last] [--workspace <path>] [--json]
  ${binary} sessions [list] [--limit N] [--workspace <path>] [--json]
  ${binary} sessions show [session_id|latest] [--workspace <path>] [--json]
  ${binary} sessions watch|attach <session_id|latest> [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]
  ${binary} sessions resume <session_id|latest> [message] [--workspace <path>] [resume flags]
  ${binary} sessions continue [message] [--workspace <path>] [resume flags]
  ${binary} sessions execute <session_id|latest> [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} sessions fork <session_id|latest> [message] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} sessions reply <session_id|latest> <message> [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]
  ${binary} sessions interrupt|stop|kill <session_id|latest> [message] [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]
  ${binary} workers [list] [--session <session_id|latest>] [--limit N] [--workspace <path>] [--json]
  ${binary} workers show <worker_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]
  ${binary} workers watch <worker_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]
  ${binary} workers stop <worker_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} workers continue <worker_id|latest> <message> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} handoffs [list] [--session <session_id|latest>] [--limit N] [--workspace <path>] [--json]
  ${binary} handoffs show <handoff_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]
  ${binary} handoffs watch <handoff_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]
  ${binary} handoffs take-back <handoff_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} approvals [list] [--session <session_id|latest>] [--status pending|approved|denied] [--limit N] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} approvals show <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} approvals pending [--session <session_id|latest>] [--limit N] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} approvals approve <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} approvals deny <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]
  ${binary} ps [--limit N] [--workspace <path>] [--json]
  ${binary} doctor [workflow_path] [--workflow WORKFLOW.md] [--workspace <path>]
  ${binary} logs [latest|log_name] [--tail N] [--limit N]
  ${binary} capabilities [list] [kind:<kind>|provider:<provider>|query...] [--all] [--include-disabled] [--workspace <path>] [--json]
  ${binary} capabilities show <capability_id> [--workspace <path>] [--json]
  ${binary} capabilities refresh [provider_id] [kind:<kind>|provider:<provider>|query...] [--all] [--include-disabled] [--workspace <path>] [--json]
  ${binary} capabilities enable <capability_id> [--workspace <path>] [--json]
  ${binary} capabilities disable <capability_id> [--workspace <path>] [--json]
  ${binary} capabilities hide <capability_id> [--workspace <path>] [--json]
  ${binary} capabilities unhide <capability_id> [--workspace <path>] [--json]
  ${binary} capabilities invoke <capability_id> [key=value...] [--session <session_id>] [--write-policy workspace_write|scoped_write|read_only] [--file-scope path1,path2] [--workspace <path>] [--json]
  ${binary} plugins [list] [--workspace <path>] [--json]
  ${binary} plugins show <plugin_id> [--workspace <path>] [--json]
  ${binary} plugins install <root_path> [--workspace <path>] [--json]
  ${binary} plugins remove-root <root_path> [--workspace <path>] [--json]
  ${binary} plugins refresh [--workspace <path>] [--json]
  ${binary} plugins enable <plugin_id> [--workspace <path>] [--json]
  ${binary} plugins disable <plugin_id> [--workspace <path>] [--json]
  ${binary} plugins validate [plugin_id] [--workspace <path>] [--json]
  ${binary} skills [list] [--workspace <path>] [--json]
  ${binary} skills show <skill_name> [--workspace <path>] [--json]
  ${binary} skills activate <skill_name> [--session <session_id>] [--reason <text>] [--workspace <path>] [--json]
  ${binary} mcp [list] [--workspace <path>] [--json]
  ${binary} mcp show <server_id> [--workspace <path>] [--json]
  ${binary} mcp refresh <server_id> [--workspace <path>] [--json]
  ${binary} mcp resources <server_id> [--workspace <path>] [--json]
  ${binary} mcp read <server_id> <uri> [--session <session_id>] [--workspace <path>] [--json]
  ${binary} mcp prompts <server_id> [--workspace <path>] [--json]
  ${binary} mcp prompt <server_id> <name> [key=value...] [--session <session_id>] [--workspace <path>] [--json]
  ${binary} lsp status|restart|logs [--provider typescript|python|rust|go] [--workspace <path>] [--json]
  ${binary} tui-artifact [--out <dir>] [--columns N] [--rows N] [--json]
  ${binary} tui-smoke [--out <dir>] [--columns N] [--rows N] [--json]
  ${binary} smoke [--swarm-home <dir>] [--json]
  ${binary} onboard
  ${binary} init
  ${binary} serve [--host 127.0.0.1] [--port 38171]
  ${binary} bench run <suite> [--workspace <path>]
  ${binary} bench report <run_id> [--workspace <path>]
  ${binary} bench compare <run_a> <run_b> [--workspace <path>]
  ${binary} symphony preview [--workflow WORKFLOW.md] [--workspace <path>] [--no-create]
  ${binary} symphony tick [--workflow WORKFLOW.md] [--workspace <path>] [--no-create]
  ${binary} symphony run-once [--workflow WORKFLOW.md] [--workspace <path>] [--max-turns 12]
  ${binary} symphony status [--workflow WORKFLOW.md] [--max-ticks 20]
  ${binary} symphony cleanup [--workflow WORKFLOW.md] [--execute]
  ${binary} symphony daemon [--workflow WORKFLOW.md] [--workspace <path>] [--execute] [--max-ticks 3]
  ${binary} config path
  ${binary} auth set-key [provider] <api-key>
  ${binary} providers list
  ${binary} providers add-openai <id> --name <name> --base-url <url> [--model <model>] [--api-key <key>]
  ${binary} providers add-claude <id> --name <name> --base-url <url> [--model <model>] [--api-key <key>]
  ${binary} providers refresh [provider]
  ${binary} providers models <provider>
  ${binary} models set --planner <provider/model> --worker <provider/model> --aggregator <provider/model>

Commands:
  chat       Open the interactive swarm TUI (also the default)
  version    Print the Swarm CLI version
  update     Update a clone install: pull, npm install, build, restart the node service; --check only looks
  usage      What model calls and harness turns used and cost, by model, provider, harness, device, ticket or day
  run        Run one objective non-interactively. Defaults to the local coding loop in auto mode.
  watch      Follow the live Gateway event stream for the current workspace
  live       Show the active Gateway-controlled live target and its current session summary
  reply      Send a live reply to the active Gateway-controlled run
  interrupt  Request an interrupt for the active Gateway-controlled coding loop
  runs       Inspect and watch Gateway runs
  checkpoints
             List, create, and revert local workspace checkpoints
  sessions   List, inspect, resume, execute, and fork persisted WorkSessions
  workers    Inspect, watch, stop, and continue persisted worker contracts
  handoffs   Inspect, watch, and take back persisted handoff contracts
  approvals  Inspect approval records and answer live Gateway approval requests
  ps         Alias for swarm sessions
  doctor     Diagnose local model setup, stores, extensions, logs, and Symphony preflight
  logs       List recent debug logs or tail the latest matching log file
  capabilities
             List, inspect, refresh, toggle, and invoke capability-plane surfaces
  plugins    List, inspect, validate, and manage plugin roots and plugin enablement
  skills     List, inspect, and activate discovered Agent Skills
  mcp        List, inspect, refresh, and read configured MCP servers, resources, and prompts
  lsp        Inspect local Language Server Protocol providers and logs
  superagent Run the ticket host and manage tickets from GitHub, Feishu and this terminal
  mesh       Join devices into a swarm with a pairing code, and see them
  node       Run this device's node: the ticket host and the mesh server peers call; install it as a service
  directory  Who can do what now: nodes, harnesses, tool servers, Sources and commands, with who may run each
  tui-artifact
             Generate cc-grade TUI plain/ANSI/profile-diff visual artifacts
  tui-smoke  Run local-only TUI smoke and capture ANSI/log/checklist evidence
  smoke      Run global-install smoke checks without touching the user's real ~/.swarm
  bench      Run, report, or compare optimization benchmarks
  yolo       Open chat with temporary yolo permissions for this process
  onboard    Configure provider, model, and plaintext API key
  init       Create ~/.swarm with user-level settings and state folders
  serve      Start the local Swarm Gateway HTTP/event-stream server
  symphony   Preview, dispatch, run once, or poll local WorkItems into the shared Work Kernel
  config     Print config paths
  auth       Manage plaintext API keys in ~/.swarm/config.json
  providers  List built-in model providers
  models     Show or update selected models

Debug:
  --debug, --verbose, -v    Write one JSONL log per chat session to ~/.swarm/logs/
  --debug-trace             Same but with trace-level detail (envelope payloads, etc.)
                            Logs roll to .part-N when a file exceeds 1MB

Headless run artifacts:
  swarm run --json ...              Print a machine-readable run report to stdout
  swarm run --stream-json ...       Print JSONL run_start/runtime_event/run_end records to stdout
  swarm run --output-format FORMAT  Select text, json, or stream-json output
  swarm run --resume SESSION ...    Continue a previous WorkSession from headless mode
  swarm run --continue ...          Continue the latest WorkSession for this workspace
  swarm run --max-turns N ...       Cap local coding-loop turns for this run
  swarm run --max-tool-calls N ...  Cap local coding-loop tool calls for this run
  swarm run --allowed-tools LIST    Restrict this run to comma-separated tool names
  swarm run --disallowed-tools LIST Deny comma-separated tool names for this run
  swarm run --add-dir DIR ...       Add an extra read-only directory for this run
  swarm run --skill NAME ...        Activate a trusted skill for this run
  swarm run --skills LIST           Activate comma-separated trusted skills
  swarm run --mcp-config JSON_OR_FILE
                                    Load MCP servers for this run from JSON or a file
  swarm run --strict-mcp-config     Use only MCP servers from --mcp-config for this run
  swarm run --system-prompt TEXT    Replace the run's default behavior prompt
  swarm run --system-prompt-file FILE
                                    Read the replacement behavior prompt from FILE
  swarm run --append-system-prompt TEXT
                                    Append extra instructions to the run prompt
  swarm run --append-system-prompt-file FILE
                                    Read appended instructions from FILE
  swarm run --permission-mode MODE  Override approvals for this run: ask, auto-edit, full-auto, yolo
  swarm run --approval-mode wait    Wait for local \`swarm approvals approve|deny\` decisions instead of failing on approval
  swarm run --approval-timeout-ms N Timeout for --approval-mode wait, default 600000
  swarm run --sandbox MODE ...      Select workspace-write or read-only tool sandbox
  swarm run --read-only ...         Alias for --sandbox read-only
  swarm run --report FILE ...       Write the run report JSON to FILE
  swarm run --telemetry FILE ...    Write structured telemetry JSON to FILE
  swarm run --trajectory FILE ...   Write an ATIF-v1.7 trajectory JSON to FILE

Environment:
  SWARM_HOME             Override the user-level ~/.swarm directory
  SWARM_GATEWAY_URL      Override the default local Gateway URL for live-control commands
  SWARM_PERMISSION_MODE  Override permissions for this process: ask, auto-edit, full-auto, yolo
  SWARM_DEBUG=1          Equivalent to --debug
  SWARM_DEBUG_SESSION_ID Override the debug log session filename stem
  OPENAI_API_KEY          Environment key source if no plaintext key is configured
  SWARM_MODEL             Override the configured planner model
  SWARM_WORKER_MODEL      Override the configured worker model
  SWARM_AGGREGATOR_MODEL  Override the configured aggregator model
`);
  if (args.length > 0) {
    console.log(`Ignored arguments: ${args.join(" ")}`);
  }
}
