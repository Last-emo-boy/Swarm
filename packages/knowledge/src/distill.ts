/**
 * Background knowledge distiller (`distill` pass):
 * Reads conversation/ticket transcripts in read-only external mode (zero outbound messages),
 * extracts structured durable notes, and commits them to the isolated scope in `KnowledgeLibrary`.
 */
import type { BrokerTaskContext, KnowledgeScope, TaintTracker } from "@swarm/broker";
import type { KnowledgeLibrary, KnowledgePage } from "./library.js";

export interface DistillInputItem {
  id: string;
  at: string;
  author: string;
  text: string;
}

export interface DistillCandidate {
  path: string;
  title: string;
  facts: string[];
}

export type DistillExtractor = (items: readonly DistillInputItem[], scope: KnowledgeScope) => Promise<DistillCandidate[]>;

export interface DistillRunOptions {
  scope: KnowledgeScope;
  items: readonly DistillInputItem[];
  task?: BrokerTaskContext;
  taintTracker?: TaintTracker;
  extract?: DistillExtractor;
}

/** Deterministic local fallback extractor when no LLM completion callback is provided. */
function defaultExtract(items: readonly DistillInputItem[], scope: KnowledgeScope): DistillCandidate[] {
  const facts = items
    .map((item) => item.text.trim())
    .filter((text) => text.length >= 12)
    .map((text) => text.replace(/\s+/g, " ").slice(0, 240));
  if (facts.length === 0) return [];
  const day = (items.at(-1)?.at ?? new Date().toISOString()).slice(0, 10);
  return [
    {
      path: `distilled/${day}.md`,
      title: `Distilled Notes (${scope} ${day})`,
      facts
    }
  ];
}

export class KnowledgeDistiller {
  constructor(private readonly library: KnowledgeLibrary) {}

  async distill(options: DistillRunOptions): Promise<{ written: KnowledgePage[]; skipped: number }> {
    if (options.items.length === 0) return { written: [], skipped: 0 };
    const candidates = options.extract
      ? await options.extract(options.items, options.scope)
      : defaultExtract(options.items, options.scope);

    const written: KnowledgePage[] = [];
    let skipped = 0;
    for (const candidate of candidates) {
      const cleanedFacts = candidate.facts.map((f) => f.trim()).filter(Boolean);
      if (cleanedFacts.length === 0) {
        skipped++;
        continue;
      }
      const existing = this.library.readPage({ scope: options.scope, path: candidate.path });
      const existingLines = new Set(
        (existing?.body ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith("- "))
      );
      const additions = cleanedFacts
        .map((fact) => `- ${fact}`)
        .filter((line) => !existingLines.has(line));
      if (additions.length === 0) {
        skipped++;
        continue;
      }
      const nextBody = existing
        ? `${existing.body.trimEnd()}\n${additions.join("\n")}\n`
        : `# ${candidate.title}\n\n${additions.join("\n")}\n`;
      const page = this.library.writePage({
        scope: options.scope,
        path: candidate.path,
        title: candidate.title,
        body: nextBody,
        author: "Swarm Distiller",
        commitMessage: `distill(${options.scope}): ${candidate.path}`,
        task: options.task,
        taintTracker: options.taintTracker
      });
      written.push(page);
    }
    return { written, skipped };
  }
}
