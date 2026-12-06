/**
 * Gateway Knowledge Library HTTP Routes (`/v1/knowledge/*`).
 * Exposes CJK-friendly trigram search, Git-backed Markdown page reading/writing, reindexing, and background distill.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { KnowledgeScope } from "@swarm/broker";
import type { DistillInputItem } from "@swarm/knowledge";
import { HttpError, readJsonBody, sendJson } from "../gateway-http.js";
import type { GatewayPlatformContext } from "./broker-routes.js";

const SCOPE_REGEX = /^(shared|private|guest|space:[a-z0-9][a-z0-9_-]{0,63})$/;

function parseScope(raw: string | null | undefined): KnowledgeScope {
  const value = (raw ?? "shared").trim();
  if (!SCOPE_REGEX.test(value)) {
    throw new HttpError(400, `Invalid knowledge scope "${value}".`);
  }
  return value as KnowledgeScope;
}

export async function handleKnowledgeRoutes(
  platform: GatewayPlatformContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  sub?: string
): Promise<void> {
  if (sub === "search" && request.method === "GET") {
    const query = (url.searchParams.get("q") ?? "").trim();
    const scopeParam = url.searchParams.get("scope");
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 15) || 15));
    const scopes = scopeParam
      ? scopeParam.split(",").map((s) => parseScope(s))
      : undefined;
    const hits = platform.knowledge.search({ query, scopes, limit });
    sendJson(response, 200, { query, hits });
    return;
  }

  if (sub === "pages" && request.method === "GET") {
    const scopeParam = url.searchParams.get("scope");
    const scope = scopeParam ? parseScope(scopeParam) : undefined;
    sendJson(response, 200, {
      scopes: platform.knowledge.listScopes(),
      pages: platform.knowledge.listPages(scope)
    });
    return;
  }

  if (sub === "page") {
    if (request.method === "GET") {
      const scope = parseScope(url.searchParams.get("scope"));
      const path = (url.searchParams.get("path") ?? "").trim();
      if (!path) throw new HttpError(400, "Query parameter 'path' is required.");
      const page = platform.knowledge.readPage({ scope, path });
      if (!page) throw new HttpError(404, `Knowledge page "${scope}/${path}" not found.`);
      sendJson(response, 200, { page });
      return;
    }
    if (request.method === "PUT" || request.method === "POST") {
      const body = await readJsonBody(request);
      const scope = parseScope(typeof body.scope === "string" ? body.scope : "shared");
      const path = typeof body.path === "string" ? body.path.trim() : "";
      const title = typeof body.title === "string" ? body.title.trim() : path;
      const content = typeof body.body === "string" ? body.body : "";
      if (!path || !content.trim()) {
        throw new HttpError(400, "path and non-empty body are required.");
      }
      const page = platform.knowledge.writePage({
        scope,
        path,
        title,
        body: content,
        author: typeof body.author === "string" ? body.author : "Dashboard"
      });
      sendJson(response, 200, { page });
      return;
    }
  }

  if (sub === "reindex" && request.method === "POST") {
    const summary = platform.knowledge.reindexAll();
    sendJson(response, 200, { ok: true, ...summary });
    return;
  }

  if (sub === "distill" && request.method === "POST") {
    const body = await readJsonBody(request);
    const scope = parseScope(typeof body.scope === "string" ? body.scope : "shared");
    const items = Array.isArray(body.items) ? (body.items as DistillInputItem[]) : [];
    const result = await platform.distiller.distill({ scope, items });
    sendJson(response, 200, { ok: true, written: result.written.length, skipped: result.skipped, pages: result.written });
    return;
  }

  throw new HttpError(404, "Unknown /v1/knowledge route.");
}
