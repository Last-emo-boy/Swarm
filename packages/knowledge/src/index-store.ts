/**
 * SQLite-backed trigram search index using Node 24's built-in `node:sqlite` (`DatabaseSync`).
 * Stores document metadata + trigram inverted postings for fast Chinese & English retrieval.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildSnippet, extractGrams, normalizeText, queryGrams } from "./trigram.js";

export interface IndexedDoc {
  scope: string;
  relPath: string;
  title: string;
  content: string;
  sha256: string;
  updatedAt: string;
}

export interface KnowledgeSearchHit {
  scope: string;
  path: string;
  title: string;
  snippet: string;
  score: number;
  updatedAt: string;
}

export class KnowledgeIndexStore {
  private readonly db: DatabaseSync;

  constructor(readonly dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS kb_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(scope, rel_path)
      );
      CREATE TABLE IF NOT EXISTS kb_trigrams (
        gram TEXT NOT NULL,
        doc_id INTEGER NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
        tf INTEGER NOT NULL,
        PRIMARY KEY (gram, doc_id)
      );
      CREATE INDEX IF NOT EXISTS idx_kb_trigrams_gram ON kb_trigrams(gram);
      CREATE INDEX IF NOT EXISTS idx_kb_documents_scope ON kb_documents(scope);
    `);
  }

  close(): void {
    this.db.close();
  }

  getSha(scope: string, relPath: string): string | undefined {
    const row = this.db
      .prepare("SELECT sha256 FROM kb_documents WHERE scope = ? AND rel_path = ?")
      .get(scope, relPath) as { sha256?: string } | undefined;
    return row?.sha256;
  }

  upsert(doc: IndexedDoc): void {
    const existing = this.db
      .prepare("SELECT id, sha256 FROM kb_documents WHERE scope = ? AND rel_path = ?")
      .get(doc.scope, doc.relPath) as { id: number; sha256: string } | undefined;
    if (existing && existing.sha256 === doc.sha256) return;

    this.db.exec("BEGIN");
    try {
      let docId: number;
      if (existing) {
        docId = existing.id;
        this.db
          .prepare("UPDATE kb_documents SET title = ?, content = ?, sha256 = ?, updated_at = ? WHERE id = ?")
          .run(doc.title, doc.content, doc.sha256, doc.updatedAt, docId);
        this.db.prepare("DELETE FROM kb_trigrams WHERE doc_id = ?").run(docId);
      } else {
        const res = this.db
          .prepare("INSERT INTO kb_documents(scope, rel_path, title, content, sha256, updated_at) VALUES(?, ?, ?, ?, ?, ?)")
          .run(doc.scope, doc.relPath, doc.title, doc.content, doc.sha256, doc.updatedAt);
        docId = Number(res.lastInsertRowid);
      }

      const grams = extractGrams(`${doc.title}\n${doc.title}\n${doc.content}`);
      const insertGram = this.db.prepare("INSERT INTO kb_trigrams(gram, doc_id, tf) VALUES(?, ?, ?)");
      for (const [gram, tf] of grams.entries()) {
        insertGram.run(gram, docId, tf);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  removeMissing(validKeys: ReadonlySet<string>): number {
    const rows = this.db.prepare("SELECT id, scope, rel_path FROM kb_documents").all() as {
      id: number;
      scope: string;
      rel_path: string;
    }[];
    let removed = 0;
    const del = this.db.prepare("DELETE FROM kb_documents WHERE id = ?");
    for (const row of rows) {
      if (!validKeys.has(`${row.scope}::${row.rel_path}`)) {
        del.run(row.id);
        removed++;
      }
    }
    return removed;
  }

  search(query: string, scopes: readonly string[], limit = 10): KnowledgeSearchHit[] {
    if (!scopes.length || !query.trim()) return [];
    const grams = queryGrams(query);
    if (!grams.length) return [];

    const scopePlaceholders = scopes.map(() => "?").join(", ");
    const gramPlaceholders = grams.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT d.scope, d.rel_path, d.title, d.content, d.updated_at,
                COUNT(DISTINCT t.gram) AS matched_grams,
                SUM(t.tf) AS total_tf
         FROM kb_trigrams t
         JOIN kb_documents d ON d.id = t.doc_id
         WHERE t.gram IN (${gramPlaceholders})
           AND d.scope IN (${scopePlaceholders})
         GROUP BY d.id
         ORDER BY matched_grams DESC, total_tf DESC, d.updated_at DESC
         LIMIT ?`
      )
      .all(...grams, ...scopes, Math.max(1, Math.min(limit * 3, 60))) as {
      scope: string;
      rel_path: string;
      title: string;
      content: string;
      updated_at: string;
      matched_grams: number;
      total_tf: number;
    }[];

    const normalizedQuery = normalizeText(query);
    return rows
      .map((row) => {
        const coverage = row.matched_grams / grams.length;
        const exactBonus =
          normalizeText(row.title).includes(normalizedQuery)
            ? 2.0
            : normalizeText(row.content).includes(normalizedQuery)
              ? 1.0
              : 0;
        const score = Number((coverage * 10 + Math.log1p(row.total_tf) + exactBonus).toFixed(3));
        return {
          scope: row.scope,
          path: row.rel_path,
          title: row.title,
          snippet: buildSnippet(row.content, query),
          score,
          updatedAt: row.updated_at
        };
      })
      .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }
}
