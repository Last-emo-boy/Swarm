import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_DIR = join(REPO_ROOT, "packages");
const MAX_SOURCE_FILE_LINES = 900;

function walkSourceFiles(dir: string, includeTests = false): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") continue;
      results.push(...walkSourceFiles(full, includeTests));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      const isTest = /\.test\.tsx?$/.test(entry.name);
      if (includeTests || !isTest) {
        results.push(full);
      }
    }
  }
  return results;
}

interface ParsedEdge {
  specifier: string;
  isTypeOnly: boolean;
}

function parseModuleEdges(filePath: string): ParsedEdge[] {
  const source = readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const edges: ParsedEdge[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      let isTypeOnly = Boolean(clause?.isTypeOnly);
      if (
        !isTypeOnly &&
        clause &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.length > 0 &&
        clause.namedBindings.elements.every((el) => el.isTypeOnly)
      ) {
        isTypeOnly = true;
      }
      edges.push({ specifier: stmt.moduleSpecifier.text, isTypeOnly });
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      let isTypeOnly = Boolean(stmt.isTypeOnly);
      if (
        !isTypeOnly &&
        stmt.exportClause &&
        ts.isNamedExports(stmt.exportClause) &&
        stmt.exportClause.elements.length > 0 &&
        stmt.exportClause.elements.every((el) => el.isTypeOnly)
      ) {
        isTypeOnly = true;
      }
      edges.push({ specifier: stmt.moduleSpecifier.text, isTypeOnly });
    }
  }
  return edges;
}

function findDirectedCycles(adj: Map<string, Set<string>>): string[] {
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const cycles: string[] = [];

  function dfs(node: string, trail: string[]): void {
    visited.add(node);
    inStack.add(node);
    for (const next of adj.get(node) ?? []) {
      if (!adj.has(next)) continue;
      if (inStack.has(next)) {
        const idx = trail.indexOf(next);
        cycles.push([...trail.slice(idx), next].join(" -> "));
      } else if (!visited.has(next)) {
        dfs(next, [...trail, next]);
      }
    }
    inStack.delete(node);
  }

  for (const node of [...adj.keys()].sort()) {
    if (!visited.has(node)) {
      dfs(node, [node]);
    }
  }
  return cycles;
}

function resolveRelativeSource(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier.replace(/\.js$/, ".ts"));
  if (existsSync(base)) return base;
  if (existsSync(`${base}x`)) return `${base}x`;
  const idxTs = join(resolve(dirname(fromFile), specifier), "index.ts");
  if (existsSync(idxTs)) return idxTs;
  return undefined;
}

function listWorkspacePackages(): Array<{ dirName: string; name: string; pkgDir: string; deps: string[] }> {
  const entries = readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(PACKAGES_DIR, entry.name, "package.json")))
    .sort((a, b) => a.name.localeCompare(b.name));
  return entries.map((entry) => {
    const pkgDir = join(PACKAGES_DIR, entry.name);
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = Object.keys({ ...(pkgJson.dependencies ?? {}), ...(pkgJson.devDependencies ?? {}) })
      .filter((dep) => dep.startsWith("@swarm/"));
    return { dirName: entry.name, name: pkgJson.name, pkgDir, deps };
  });
}

test("workspace packages form a strictly acyclic DAG in both package.json and source imports", () => {
  const packages = listWorkspacePackages();
  assert.ok(packages.length >= 14, `expected at least 14 workspace packages, found ${packages.length}`);

  // 1. package.json DAG
  const manifestAdj = new Map<string, Set<string>>();
  for (const pkg of packages) {
    manifestAdj.set(pkg.name, new Set(pkg.deps));
  }
  const manifestCycles = findDirectedCycles(manifestAdj);
  assert.deepEqual(manifestCycles, [], `package.json dependency cycles found: ${manifestCycles.join("; ")}`);

  // 2. Actual source import DAG (must also match declared dependencies)
  const sourceAdj = new Map<string, Set<string>>();
  const undeclaredImports: string[] = [];
  for (const pkg of packages) {
    const importedPkgs = new Set<string>();
    const declared = new Set(pkg.deps);
    for (const file of walkSourceFiles(join(pkg.pkgDir, "src"), false)) {
      for (const edge of parseModuleEdges(file)) {
        if (!edge.specifier.startsWith("@swarm/")) continue;
        const targetPkg = edge.specifier.split("/").slice(0, 2).join("/");
        if (targetPkg === pkg.name) continue;
        importedPkgs.add(targetPkg);
        if (!declared.has(targetPkg)) {
          undeclaredImports.push(`${relative(REPO_ROOT, file)} imports undeclared ${targetPkg}`);
        }
      }
    }
    sourceAdj.set(pkg.name, importedPkgs);
  }
  const sourceCycles = findDirectedCycles(sourceAdj);
  assert.deepEqual(sourceCycles, [], `workspace source import cycles found: ${sourceCycles.join("; ")}`);
  assert.deepEqual(undeclaredImports, [], `undeclared workspace imports found: ${undeclaredImports.join("; ")}`);
});

test("no package source file escapes its own package root via relative imports", () => {
  const escapes: string[] = [];
  for (const pkg of listWorkspacePackages()) {
    for (const file of walkSourceFiles(join(pkg.pkgDir, "src"), true)) {
      for (const edge of parseModuleEdges(file)) {
        if (!edge.specifier.startsWith(".")) continue;
        const resolved = resolve(dirname(file), edge.specifier);
        const rel = relative(pkg.pkgDir, resolved);
        if (rel.startsWith("..")) {
          escapes.push(`${relative(REPO_ROOT, file)} -> ${edge.specifier}`);
        }
      }
    }
  }
  assert.deepEqual(escapes, [], `relative cross-package escapes found: ${escapes.join("; ")}`);
});

test("packages/tooling internal sub-domains stay strictly acyclic (lsp -> tools -> extensions & harness)", () => {
  const toolingSrc = join(PACKAGES_DIR, "tooling", "src");
  const domains = ["lsp", "tools", "extensions", "harness"] as const;
  const domainAdj = new Map<string, Set<string>>(domains.map((d) => [d, new Set()]));
  const allowed: Record<string, ReadonlySet<string>> = {
    lsp: new Set<string>(),
    tools: new Set(["lsp"]),
    extensions: new Set(["lsp", "tools"]),
    harness: new Set(["lsp", "tools"])
  };
  const violations: string[] = [];

  for (const domain of domains) {
    for (const file of walkSourceFiles(join(toolingSrc, domain), false)) {
      for (const edge of parseModuleEdges(file)) {
        if (!edge.specifier.startsWith(".")) continue;
        const resolved = resolveRelativeSource(file, edge.specifier);
        if (!resolved) continue;
        const relToTooling = relative(toolingSrc, resolved).replace(/\\/g, "/");
        const targetDomain = relToTooling.split("/")[0];
        if (!targetDomain || targetDomain === domain || !domainAdj.has(targetDomain)) continue;
        domainAdj.get(domain)!.add(targetDomain);
        if (!allowed[domain].has(targetDomain)) {
          violations.push(`${relative(REPO_ROOT, file)} (${domain}) -> ${targetDomain}`);
        }
      }
    }
  }

  assert.deepEqual(findDirectedCycles(domainAdj), [], "packages/tooling sub-domain cycle detected");
  assert.deepEqual(violations, [], `packages/tooling layering violations: ${violations.join("; ")}`);
});

test("internal file value-import graphs stay acyclic across all workspace packages and root src", () => {
  const strictlyAcyclicRoots = [
    ...listWorkspacePackages().map((pkg) => join(pkg.pkgDir, "src")),
    join(REPO_ROOT, "src")
  ];

  const allViolations: string[] = [];
  for (const rootDir of strictlyAcyclicRoots) {
    const files = walkSourceFiles(rootDir, false);
    const adj = new Map<string, Set<string>>();
    for (const file of files) {
      const relFile = relative(REPO_ROOT, file).replace(/\\/g, "/");
      const deps = new Set<string>();
      for (const edge of parseModuleEdges(file)) {
        if (edge.isTypeOnly || !edge.specifier.startsWith(".")) continue;
        const resolved = resolveRelativeSource(file, edge.specifier);
        if (resolved) deps.add(relative(REPO_ROOT, resolved).replace(/\\/g, "/"));
      }
      adj.set(relFile, deps);
    }
    allViolations.push(...findDirectedCycles(adj));
  }
  assert.deepEqual(allViolations, [], `internal value-import cycles detected:\n${allViolations.join("\n")}`);
});

test("packages/superagent/src/core stays pure (only core-relative imports and node:crypto)", () => {
  const coreDir = join(PACKAGES_DIR, "superagent", "src", "core");
  const files = walkSourceFiles(coreDir, false);
  assert.ok(files.length > 0, "expected source files under packages/superagent/src/core");

  const violations: string[] = [];
  for (const file of files) {
    for (const edge of parseModuleEdges(file)) {
      if (edge.specifier.startsWith(".")) {
        const resolved = resolve(dirname(file), edge.specifier);
        if (relative(coreDir, resolved).startsWith("..")) {
          violations.push(`${relative(REPO_ROOT, file)} escapes core/ via ${edge.specifier}`);
        }
      } else if (edge.specifier !== "node:crypto") {
        violations.push(`${relative(REPO_ROOT, file)} imports disallowed external module ${edge.specifier}`);
      }
    }
  }
  assert.deepEqual(violations, [], `superagent core purity violations:\n${violations.join("\n")}`);
});

test("every workspace package exposes build, check, and test scripts and owns at least one test file", () => {
  const missing: string[] = [];
  for (const pkg of listWorkspacePackages()) {
    const pkgJson = JSON.parse(readFileSync(join(pkg.pkgDir, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    for (const scriptName of ["build", "check", "test"] as const) {
      const value = pkgJson.scripts?.[scriptName];
      if (typeof value !== "string" || !value.trim()) {
        missing.push(`${pkg.name} missing scripts.${scriptName}`);
      }
    }
    const testFiles = walkSourceFiles(join(pkg.pkgDir, "src"), true).filter((file) => /\.test\.tsx?$/.test(file));
    if (testFiles.length === 0) {
      missing.push(`${pkg.name} has no *.test.ts(x) files under src/`);
    }
  }
  assert.deepEqual(missing, [], `workspace package contract violations:\n${missing.join("\n")}`);
});

test(`all non-test TypeScript source files stay at or below ${MAX_SOURCE_FILE_LINES} lines`, () => {
  const roots = [
    ...listWorkspacePackages().map((pkg) => join(pkg.pkgDir, "src")),
    join(REPO_ROOT, "src")
  ];
  const oversized: string[] = [];
  for (const rootDir of roots) {
    for (const file of walkSourceFiles(rootDir, false)) {
      const lines = readFileSync(file, "utf8").split("\n").length - 1;
      if (lines > MAX_SOURCE_FILE_LINES) {
        oversized.push(`${relative(REPO_ROOT, file)} (${lines} lines)`);
      }
    }
  }
  assert.deepEqual(
    oversized,
    [],
    `god files exceeding ${MAX_SOURCE_FILE_LINES} lines found:\n${oversized.join("\n")}`
  );
});

test("dead ink dependency and obsolete node-sqlite.d.ts shim remain removed", () => {
  const manifestPaths = [
    join(REPO_ROOT, "package.json"),
    ...listWorkspacePackages().map((pkg) => join(pkg.pkgDir, "package.json"))
  ];
  for (const manifestPath of manifestPaths) {
    const pkg = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
      ...(pkg.optionalDependencies ?? {}),
      ...(pkg.peerDependencies ?? {})
    };
    assert.equal("ink" in allDeps, false, `${relative(REPO_ROOT, manifestPath)} must not reintroduce dead ink dependency`);
  }
  assert.equal(
    existsSync(join(REPO_ROOT, "src", "types", "node-sqlite.d.ts")),
    false,
    "obsolete src/types/node-sqlite.d.ts must remain removed"
  );
});

test("CLI entrypoint keeps #!/usr/bin/env node shebang and built dist/index.js executes directly", () => {
  const srcIndex = readFileSync(join(REPO_ROOT, "src", "index.ts"), "utf8");
  assert.ok(srcIndex.startsWith("#!/usr/bin/env node\n"), "src/index.ts must start with #!/usr/bin/env node");

  const distIndex = join(REPO_ROOT, "dist", "index.js");
  if (!existsSync(distIndex)) return;
  const distText = readFileSync(distIndex, "utf8");
  assert.ok(distText.startsWith("#!/usr/bin/env node\n"), "dist/index.js must start with #!/usr/bin/env node");
  if (process.platform !== "win32") {
    assert.notEqual(statSync(distIndex).mode & 0o111, 0, "dist/index.js must be executable");
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_OPTIONS;
    const output = execFileSync(distIndex, ["--version"], { encoding: "utf8", timeout: 10_000, env: cleanEnv }).trim();
    assert.ok(output.length > 0, "direct execution of dist/index.js --version must print version");
  }
});
