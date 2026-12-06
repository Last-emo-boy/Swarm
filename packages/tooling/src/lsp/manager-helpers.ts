import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getSwarmPaths } from "@swarm/config";
import type { LspSemanticPlanningStatus } from "@swarm/protocol";
import type { LspCapabilityFact } from "./capabilities.js";

export type LspProviderId = "typescript" | "python" | "rust" | "go";

export type LspServerState =
  | "stopped"
  | "starting"
  | "ready"
  | "failed"
  | "exited"
  | "unavailable"
  | "external";

export type LspProviderStatus = {
  providerId: LspProviderId;
  root: string;
  status: LspServerState;
  languageIds: string[];
  command?: string;
  args?: string[];
  pid?: number;
  startedAt?: string;
  readyAt?: string;
  exitedAt?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  logPath: string;
  metadataPath: string;
  lastError?: string;
  detected: boolean;
  available: boolean;
  reason?: string;
  capabilities?: LspCapabilityFact[];
};

export type LspStatusReport = {
  workspace: string;
  generatedAt: string;
  providers: LspProviderStatus[];
  semanticPlanning?: LspSemanticPlanningStatus;
};

export type LspLogReport = {
  providerId: LspProviderId;
  logPath: string;
  content: string;
  bytesTotal: number;
  bytesRead: number;
  truncated: boolean;
};

export type LspPosition = {
  line: number;
  character: number;
};

export type LspRange = {
  start: LspPosition;
  end: LspPosition;
};

export type LspProviderConfig = {
  id: LspProviderId;
  title: string;
  command: string;
  args: string[];
  envPrefix: string;
  languageIds: string[];
  extensions: string[];
  manifestFiles: string[];
};

export type LspClientResult = unknown;

export const PROVIDERS: LspProviderConfig[] = [
  {
    id: "typescript",
    title: "TypeScript",
    command: "typescript-language-server",
    args: ["--stdio"],
    envPrefix: "SWARM_LSP_TYPESCRIPT",
    languageIds: ["typescript", "typescriptreact", "javascript", "javascriptreact"],
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
    manifestFiles: ["tsconfig.json", "jsconfig.json", "package.json"]
  },
  {
    id: "python",
    title: "Python",
    command: "pyright-langserver",
    args: ["--stdio"],
    envPrefix: "SWARM_LSP_PYTHON",
    languageIds: ["python"],
    extensions: [".py", ".pyi"],
    manifestFiles: ["pyproject.toml", "setup.py", "requirements.txt"]
  },
  {
    id: "rust",
    title: "Rust",
    command: "rust-analyzer",
    args: [],
    envPrefix: "SWARM_LSP_RUST",
    languageIds: ["rust"],
    extensions: [".rs"],
    manifestFiles: ["Cargo.toml"]
  },
  {
    id: "go",
    title: "Go",
    command: "gopls",
    args: [],
    envPrefix: "SWARM_LSP_GO",
    languageIds: ["go"],
    extensions: [".go"],
    manifestFiles: ["go.mod"]
  }
];

export function selectedProviders(providerId?: string): LspProviderConfig[] {
  if (!providerId) {
    return PROVIDERS;
  }
  return [providerById(providerId)];
}

export function providerById(providerId: string): LspProviderConfig {
  const provider = PROVIDERS.find((candidate) => candidate.id === providerId);
  if (!provider) {
    throw new Error(`Unknown LSP provider: ${providerId}`);
  }
  return provider;
}

export function providerForPath(path: string): LspProviderConfig | undefined {
  const extension = extname(path).toLowerCase();
  return PROVIDERS.find((provider) => provider.extensions.includes(extension));
}

export function languageIdForPath(path: string, provider: LspProviderConfig): string {
  const extension = extname(path).toLowerCase();
  const index = provider.extensions.indexOf(extension);
  return provider.languageIds[Math.max(0, index)] ?? provider.languageIds[0] ?? provider.id;
}

export function providerDetected(workspace: string, provider: LspProviderConfig): boolean {
  return provider.manifestFiles.some((file) => existsSync(join(workspace, file)));
}

export function resolveProviderCommand(
  workspace: string,
  provider: LspProviderConfig
): { command: string; args: string[] } | undefined {
  const envCommand = process.env[`${provider.envPrefix}_COMMAND`]?.trim();
  if (envCommand) {
    const parsed = splitCommandLine(envCommand);
    const args = [
      ...parsed.args,
      ...splitCommandLine(process.env[`${provider.envPrefix}_ARGS`] ?? "").argv
    ];
    return { command: parsed.command, args };
  }
  const local = localNodeBinary(workspace, provider.command);
  if (local) {
    return { command: local, args: provider.args };
  }
  const path = findExecutable(provider.command);
  return path ? { command: path, args: provider.args } : undefined;
}

function localNodeBinary(workspace: string, command: string): string | undefined {
  const suffixes = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  for (const suffix of suffixes) {
    const candidate = join(workspace, "node_modules", ".bin", `${command}${suffix}`);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function findExecutable(command: string): string | undefined {
  const pathValue = process.env.PATH ?? "";
  const extensions = process.platform === "win32"
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
    : [""];
  for (const dir of pathValue.split(process.platform === "win32" ? ";" : ":")) {
    if (!dir.trim()) {
      continue;
    }
    for (const extension of extensions) {
      const candidate = join(
        dir,
        process.platform === "win32" && extension && !command.toLowerCase().endsWith(extension.toLowerCase())
          ? `${command}${extension}`
          : command
      );
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export function providerPaths(workspace: string, providerId: LspProviderId): { logPath: string; metadataPath: string } {
  const paths = getSwarmPaths();
  const workspaceKey = createHash("sha1").update(resolve(workspace)).digest("hex").slice(0, 16);
  return {
    logPath: join(paths.logsDir, "lsp", workspaceKey, `${providerId}.log`),
    metadataPath: join(paths.stateDir, "lsp", workspaceKey, `${providerId}.json`)
  };
}

export async function readStatusRecord(path: string): Promise<LspProviderStatus> {
  return JSON.parse(await readFile(path, "utf8")) as LspProviderStatus;
}

export async function readTail(
  path: string,
  maxBytes: number
): Promise<{ content: string; bytesTotal: number; bytesRead: number; truncated: boolean }> {
  const content = await readFile(path);
  const bytesTotal = content.byteLength;
  const bytesRead = Math.min(Math.max(1, maxBytes), bytesTotal);
  const start = bytesTotal - bytesRead;
  return {
    content: content.subarray(start).toString("utf8"),
    bytesTotal,
    bytesRead,
    truncated: start > 0
  };
}

export function textDocumentIdentifier(path: string): { uri: string } {
  return { uri: pathToFileURL(path).href };
}

export function pathFromLspUri(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

export function clientCapabilities(): Record<string, unknown> {
  return {
    textDocument: {
      synchronization: { didSave: true, dynamicRegistration: false },
      hover: { dynamicRegistration: false, contentFormat: ["markdown", "plaintext"] },
      definition: { dynamicRegistration: false, linkSupport: true },
      references: { dynamicRegistration: false },
      documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
      completion: { dynamicRegistration: false, completionItem: { snippetSupport: false } },
      codeAction: { dynamicRegistration: false, isPreferredSupport: true },
      formatting: { dynamicRegistration: false },
      rename: { dynamicRegistration: false, prepareSupport: true }
    },
    workspace: {
      symbol: { dynamicRegistration: false, symbolKind: { valueSet: Array.from({ length: 26 }, (_, index) => index + 1) } },
      workspaceFolders: true,
      configuration: false
    }
  };
}

export function removeDiagnosticWaiter(
  uri: string,
  resolvePromise: (value: unknown[]) => void,
  waiters: Map<string, Array<(value: unknown[]) => void>>
): void {
  const current = waiters.get(uri);
  if (!current) {
    return;
  }
  const next = current.filter((waiter) => waiter !== resolvePromise);
  if (next.length) {
    waiters.set(uri, next);
  } else {
    waiters.delete(uri);
  }
}

export function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "EPERM";
  }
}

export function splitCommandLine(value: string): { command: string; args: string[]; argv: string[] } {
  const argv: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if ((char === '"' || char === "'") && !quote) {
      quote = char;
      continue;
    }
    if (quote === char) {
      quote = undefined;
      continue;
    }
    if (!quote && /\s/.test(char)) {
      if (current) {
        argv.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) {
    argv.push(current);
  }
  return {
    command: argv[0] ?? "",
    args: argv.slice(1),
    argv
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
