/**
 * Git-backed Markdown knowledge library with per-scope isolation, automatic INDEX.md generation,
 * Chinese-friendly SQLite trigram search, and automatic taint propagation through `@swarm/broker`.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  BrokerForbiddenError,
  readableKnowledgeScopes,
  writableKnowledgeScopes,
  type BrokerTaskContext,
  type KnowledgeScope,
  type SpaceConfig,
  type TaintLabel,
  type TaintTracker
} from "@swarm/broker";
import { KnowledgeIndexStore, type KnowledgeSearchHit } from "./index-store.js";

export interface KnowledgePage {
  scope: KnowledgeScope;
  path: string;
  title: string;
  body: string;
  updatedAt: string;
}

export interface KnowledgeLibraryOptions {
  /** Root directory of the Git-backed Markdown knowledge repository. */
  rootDir: string;
  /** Path to the SQLite trigram index file; defaults to `<rootDir>/.swarm-kb-index.sqlite`. */
  indexDbPath?: string;
  /** Whether each write creates a git commit (default true). */
  gitCommit?: boolean;
}

const SCOPE_DIR_PATTERN = /^(shared|private|guest|space-[a-z0-9][a-z0-9_-]{0,63})$/;

/** Converts a logical `KnowledgeScope` into a safe directory name on disk. */
export function scopeToDirName(scope: KnowledgeScope): string {
  if (scope === "shared" || scope === "private" || scope === "guest") return scope;
  const raw = scope.slice("space:".length);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw)) {
    throw new Error(`Invalid knowledge space scope: ${scope}`);
  }
  return `space-${raw}`;
}

/** Converts a scope directory name back into a `KnowledgeScope`. */
export function dirNameToScope(dirName: string): KnowledgeScope | undefined {
  if (!SCOPE_DIR_PATTERN.test(dirName)) return undefined;
  if (dirName === "shared" || dirName === "private" || dirName === "guest") return dirName;
  return `space:${dirName.slice("space-".length)}`;
}

/** Converts a `KnowledgeScope` into its corresponding `@swarm/broker` taint label. */
export function scopeToTaintLabel(scope: KnowledgeScope): TaintLabel {
  return scope;
}

function sanitizeRelPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || cleaned.includes("..") || cleaned.startsWith(".") || cleaned === "INDEX.md") {
    throw new Error(`Invalid knowledge page path: "${relPath}"`);
  }
  const normalized = cleaned.endsWith(".md") ? cleaned : `${cleaned}.md`;
  if (!/^[a-zA-Z0-9_\-\u4e00-\u9fff/]+\.md$/.test(normalized)) {
    throw new Error(`Unsupported characters in knowledge page path: "${relPath}"`);
  }
  return normalized;
}

function extractTitle(content: string, fallbackPath: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^#\s+(.+)$/.exec(line.trim());
    if (match?.[1]) return match[1].trim();
  }
  return fallbackPath.replace(/\.md$/, "");
}

function sha256Of(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function walkMarkdownFiles(baseDir: string, currentDir = baseDir): string[] {
  if (!existsSync(currentDir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(baseDir, full));
    } else if (entry.name.endsWith(".md") && entry.name !== "INDEX.md") {
      results.push(relative(baseDir, full).split(sep).join("/"));
    }
  }
  return results.sort();
}

export class KnowledgeLibrary {
  readonly rootDir: string;
  readonly index: KnowledgeIndexStore;
  private readonly gitCommitEnabled: boolean;

  constructor(options: KnowledgeLibraryOptions) {
    this.rootDir = resolve(options.rootDir);
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    this.gitCommitEnabled = options.gitCommit ?? true;
    const dbPath = options.indexDbPath ?? join(this.rootDir, ".swarm-kb-index.sqlite");
    this.index = new KnowledgeIndexStore(dbPath);
  }

  close(): void {
    this.index.close();
  }

  private ensureGitRepo(): void {
    if (!this.gitCommitEnabled) return;
    if (existsSync(join(this.rootDir, ".git"))) return;
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: this.rootDir, stdio: "ignore" });
    writeFileSync(join(this.rootDir, ".gitignore"), ".swarm-kb-index.sqlite*\n", "utf8");
  }

  private commitPaths(relPaths: readonly string[], message: string, author = "Swarm Knowledge"): void {
    if (!this.gitCommitEnabled) return;
    this.ensureGitRepo();
    execFileSync("git", ["add", "--", ...relPaths, ".gitignore"], { cwd: this.rootDir, stdio: "ignore" });
    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: this.rootDir, encoding: "utf8" }).trim();
    if (!staged) return;
    execFileSync(
      "git",
      [
        "-c", `user.name=${author}`,
        "-c", "user.email=knowledge@swarm.local",
        "-c", "commit.gpgsign=false",
        "commit", "-q", "-m", message
      ],
      { cwd: this.rootDir, stdio: "ignore" }
    );
  }

  private rebuildScopeIndexFile(scope: KnowledgeScope): string {
    const dirName = scopeToDirName(scope);
    const scopeDir = join(this.rootDir, dirName);
    mkdirSync(scopeDir, { recursive: true, mode: 0o700 });
    const files = walkMarkdownFiles(scopeDir);
    const lines = [`# Knowledge Index (${scope})`, ""];
    for (const rel of files) {
      const full = join(scopeDir, rel);
      const content = readFileSync(full, "utf8");
      const title = extractTitle(content, rel);
      const updated = statSync(full).mtime.toISOString().slice(0, 10);
      lines.push(`- [${title}](./${rel}) _(${updated})_`);
    }
    const indexPath = join(scopeDir, "INDEX.md");
    writeFileSync(indexPath, `${lines.join("\n")}\n`, "utf8");
    return `${dirName}/INDEX.md`;
  }

  /** Writes a Markdown page into `scope`, regenerates `<scope>/INDEX.md`, updates the SQLite index, and commits to Git. */
  writePage(input: {
    scope: KnowledgeScope;
    path: string;
    title: string;
    body: string;
    author?: string;
    commitMessage?: string;
    task?: BrokerTaskContext;
    taintTracker?: TaintTracker;
    allowCrossSpaceOverride?: boolean;
  }): KnowledgePage {
    if (input.task && input.taintTracker) {
      const labels = input.taintTracker.labelsOf(input.task.taskId);
      const allowed = writableKnowledgeScopes(labels, {
        spaceId: input.task.spaceId,
        ownerAuthorized: input.task.actorRole === "owner" && input.task.authorizedWork,
        allowCrossSpaceOverride: input.allowCrossSpaceOverride
      });
      if (!allowed.includes(input.scope)) {
        throw new BrokerForbiddenError(
          "knowledge.write",
          `Cannot write to knowledge scope "${input.scope}" with task taint [${labels.join(", ")}]; allowed scopes: ${allowed.join(", ")}`
        );
      }
    }

    const dirName = scopeToDirName(input.scope);
    const relPath = sanitizeRelPath(input.path);
    const fullPath = join(this.rootDir, dirName, relPath);
    mkdirSync(dirname(fullPath), { recursive: true, mode: 0o700 });

    const bodyText = input.body.trimStart().startsWith("# ")
      ? `${input.body.trimEnd()}\n`
      : `# ${input.title.trim()}\n\n${input.body.trimEnd()}\n`;
    writeFileSync(fullPath, bodyText, "utf8");

    const updatedAt = new Date().toISOString();
    const title = extractTitle(bodyText, relPath);
    this.index.upsert({
      scope: input.scope,
      relPath,
      title,
      content: bodyText,
      sha256: sha256Of(bodyText),
      updatedAt
    });

    const indexRel = this.rebuildScopeIndexFile(input.scope);
    this.commitPaths(
      [`${dirName}/${relPath}`, indexRel],
      input.commitMessage ?? `kb(${input.scope}): update ${relPath}`,
      input.author
    );

    return { scope: input.scope, path: relPath, title, body: bodyText, updatedAt };
  }

  /** Reads a page from `scope`, enforcing space readability and tainting the calling task on non-shared reads. */
  readPage(input: {
    scope: KnowledgeScope;
    path: string;
    space?: Pick<SpaceConfig, "id" | "kind">;
    allCompanySpaceIds?: readonly string[];
    task?: BrokerTaskContext;
    taintTracker?: TaintTracker;
  }): KnowledgePage | undefined {
    if (input.space) {
      const readable = readableKnowledgeScopes(input.space, {
        allCompanySpaceIds: input.allCompanySpaceIds
      });
      if (!readable.includes(input.scope)) {
        throw new BrokerForbiddenError(
          "knowledge.read",
          `Space "${input.space.id}" is not permitted to read knowledge scope "${input.scope}"`
        );
      }
    }
    const dirName = scopeToDirName(input.scope);
    const relPath = sanitizeRelPath(input.path);
    const fullPath = join(this.rootDir, dirName, relPath);
    if (!existsSync(fullPath)) return undefined;
    const body = readFileSync(fullPath, "utf8");
    const updatedAt = statSync(fullPath).mtime.toISOString();
    if (input.task && input.taintTracker && input.scope !== "shared") {
      input.taintTracker.taint(input.task.taskId, [scopeToTaintLabel(input.scope)]);
    }
    return { scope: input.scope, path: relPath, title: extractTitle(body, relPath), body, updatedAt };
  }

  /** Searches across permitted knowledge scopes using CJK-friendly trigram matching and taints the task with hit scopes. */
  search(input: {
    query: string;
    scopes?: readonly KnowledgeScope[];
    space?: Pick<SpaceConfig, "id" | "kind">;
    allCompanySpaceIds?: readonly string[];
    limit?: number;
    task?: BrokerTaskContext;
    taintTracker?: TaintTracker;
  }): KnowledgeSearchHit[] {
    let scopes: readonly KnowledgeScope[];
    if (input.space) {
      const readable = readableKnowledgeScopes(input.space, { allCompanySpaceIds: input.allCompanySpaceIds });
      scopes = input.scopes ? input.scopes.filter((s) => readable.includes(s)) : readable;
    } else {
      scopes = input.scopes ?? this.listScopes();
    }
    const hits = this.index.search(input.query, scopes, input.limit ?? 10);
    if (input.task && input.taintTracker) {
      const hitScopes = [...new Set(hits.map((h) => h.scope as KnowledgeScope))].filter((s) => s !== "shared");
      if (hitScopes.length > 0) {
        input.taintTracker.taint(input.task.taskId, hitScopes.map(scopeToTaintLabel));
      }
    }
    return hits;
  }

  listScopes(): KnowledgeScope[] {
    if (!existsSync(this.rootDir)) return [];
    const scopes: KnowledgeScope[] = [];
    for (const entry of readdirSync(this.rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scope = dirNameToScope(entry.name);
      if (scope) scopes.push(scope);
    }
    return scopes.sort();
  }

  listPages(scope?: KnowledgeScope): Array<{ scope: KnowledgeScope; path: string; title: string; updatedAt: string }> {
    const scopes = scope ? [scope] : this.listScopes();
    const pages: Array<{ scope: KnowledgeScope; path: string; title: string; updatedAt: string }> = [];
    for (const sc of scopes) {
      const dir = join(this.rootDir, scopeToDirName(sc));
      for (const rel of walkMarkdownFiles(dir)) {
        const full = join(dir, rel);
        const content = readFileSync(full, "utf8");
        pages.push({
          scope: sc,
          path: rel,
          title: extractTitle(content, rel),
          updatedAt: statSync(full).mtime.toISOString()
        });
      }
    }
    return pages;
  }

  /** Rescans all Markdown files on disk, updates changed documents in SQLite, and removes deleted entries. */
  reindexAll(): { indexed: number; removed: number } {
    const validKeys = new Set<string>();
    let indexed = 0;
    for (const scope of this.listScopes()) {
      const dir = join(this.rootDir, scopeToDirName(scope));
      for (const rel of walkMarkdownFiles(dir)) {
        const full = join(dir, rel);
        const content = readFileSync(full, "utf8");
        const sha = sha256Of(content);
        validKeys.add(`${scope}::${rel}`);
        if (this.index.getSha(scope, rel) !== sha) {
          this.index.upsert({
            scope,
            relPath: rel,
            title: extractTitle(content, rel),
            content,
            sha256: sha,
            updatedAt: statSync(full).mtime.toISOString()
          });
          indexed++;
        }
      }
    }
    const removed = this.index.removeMissing(validKeys);
    return { indexed, removed };
  }
}
