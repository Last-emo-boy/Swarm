/**
 * The control socket a running node answers on: `swarm mesh invite` asks it to open a pairing code, so a code no longer
 * needs a foreground process, and the node keeps it open for its minutes. A Unix socket in the mesh home, readable by its
 * owner alone, answering JSON over HTTP: `POST /v1/invite {"minutes":N}` and `GET /v1/health`.
 */
import { chmodSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod/v4";
import { inviteWithCode, type Invitation, type InviteOptions } from "./pair.js";
import { GrantSchema, type Grant } from "./surfaces.js";

/** The socket's file name inside the mesh home. */
export const ADMIN_SOCKET = "admin.sock";
export const adminSocket = (home: string): string => join(home, ADMIN_SOCKET);

/** A code a node opened: what `swarm mesh invite` prints. */
export interface AdminCode { code: string; expiresAt: string }
export interface AdminInviteOptions {
  minutes: number;
  multi?: boolean;
  maxUses?: number;
  grant?: Grant;
  replace?: boolean;
}
export type AdminInviteStatus =
  | { active: false }
  | { active: true; code: string; expiresAt: string; multi: boolean; maxUses?: number; grant?: Grant };

export interface MeshAdminOptions {
  home: string;
  log?: (message: string) => void;
  /** Opens a code; the node's own mailbox, or a test's stand-in. */
  open?: (minutes: number, options?: Pick<InviteOptions, "multi" | "maxUses" | "grant">) => Promise<Invitation>;
}
const InviteBody = z.object({
  minutes: z.number().int().min(1).max(60),
  multi: z.boolean().optional(),
  maxUses: z.number().int().min(1).optional(),
  grant: GrantSchema.optional(),
  replace: z.boolean().optional()
});

interface HeldInvite extends AdminCode {
  multi: boolean;
  maxUses?: number;
  grant?: Grant;
  close: () => void;
}

const sameGrant = (a: Grant | undefined, b: Grant | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export class MeshAdmin {
  private server?: Server;
  /** The code this node keeps open: a second ask with the same policy gets the same one while it lasts. */
  private invite?: HeldInvite;
  constructor(private readonly options: MeshAdminOptions) {}

  get socket(): string { return adminSocket(this.options.home); }

  async start(): Promise<void> {
    const socket = this.socket;
    rmSync(socket, { force: true });
    const server = createServer((request, response) => { void this.handle(request, response); });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => { server.off("error", reject); resolve(); });
    });
    // Only this user's processes may ask the node for a code, as only they could run `swarm mesh invite` themselves.
    chmodSync(socket, 0o600);
    this.server = server;
  }

  async stop(): Promise<void> {
    this.invite?.close();
    this.invite = undefined;
    const server = this.server;
    this.server = undefined;
    rmSync(this.socket, { force: true });
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    try {
      const path = (request.url ?? "/").split("?")[0];
      if (request.method === "GET" && path === "/v1/health") return send(200, { ok: true });
      if (request.method === "GET" && path === "/v1/invite") return send(200, this.status());
      if (request.method === "DELETE" && path === "/v1/invite") return send(200, this.cancel());
      if (request.method === "POST" && path === "/v1/invite") {
        const body = InviteBody.parse(await readJson(request));
        return send(200, await this.open(body));
      }
      send(404, { error: "Unknown control command" });
    } catch (error) {
      send(400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private live(): HeldInvite | undefined {
    if (this.invite && Date.parse(this.invite.expiresAt) > Date.now()) return this.invite;
    this.invite = undefined;
    return undefined;
  }

  private status(): AdminInviteStatus {
    const active = this.live();
    if (!active) return { active: false };
    return {
      active: true,
      code: active.code,
      expiresAt: active.expiresAt,
      multi: active.multi,
      ...(active.maxUses !== undefined ? { maxUses: active.maxUses } : {}),
      ...(active.grant !== undefined ? { grant: active.grant } : {})
    };
  }

  private cancel(): { closed: boolean; code?: string } {
    const active = this.live();
    if (!active) return { closed: false };
    this.invite = undefined;
    active.close();
    return { closed: true, code: active.code };
  }

  /** Opens a code, or hands back the live one when its options match: asking twice must not cancel the first. */
  private async open(body: z.infer<typeof InviteBody>): Promise<AdminCode> {
    const multi = Boolean(body.multi);
    const active = this.live();
    if (active && !body.replace && active.multi === multi && active.maxUses === body.maxUses && sameGrant(active.grant, body.grant)) {
      return { code: active.code, expiresAt: active.expiresAt };
    }
    this.invite?.close();
    const open = this.options.open ?? ((mins: number, opts?: Pick<InviteOptions, "multi" | "maxUses" | "grant">) =>
      inviteWithCode({
        home: this.options.home,
        minutes: mins,
        ...(opts?.multi ? { multi: true } : {}),
        ...(opts?.maxUses !== undefined ? { maxUses: opts.maxUses } : {}),
        ...(opts?.grant !== undefined ? { grant: opts.grant } : {}),
        onJoin: (peer) => this.options.log?.(`mesh: ${peer.name} joined`),
        onRefused: (left) => this.options.log?.(`mesh: a wrong code; ${left} more cancels the invite`),
        log: this.options.log
      }));
    const invitation = await open(body.minutes, {
      ...(multi ? { multi: true } : {}),
      ...(body.maxUses !== undefined ? { maxUses: body.maxUses } : {}),
      ...(body.grant !== undefined ? { grant: body.grant } : {})
    });
    const opened: HeldInvite = {
      code: invitation.code,
      expiresAt: invitation.expiresAt.toISOString(),
      multi,
      ...(body.maxUses !== undefined ? { maxUses: body.maxUses } : {}),
      ...(body.grant !== undefined ? { grant: body.grant } : {}),
      close: invitation.close
    };
    this.invite = opened;
    void invitation.ended.then((reason) => {
      if (this.invite?.code === opened.code) this.invite = undefined;
      this.options.log?.(`mesh: the invite ${reason}`);
    });
    return { code: opened.code, expiresAt: opened.expiresAt };
  }
}

function callAdmin<T>(home: string, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = httpRequest({
      socketPath: adminSocket(home),
      path,
      method,
      headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {},
      timeout: 5000
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => {
        try {
          resolve(response.statusCode === 200 ? (JSON.parse(text) as T) : undefined);
        } catch {
          resolve(undefined);
        }
      });
    });
    request.once("timeout", () => { request.destroy(); resolve(undefined); });
    request.once("error", () => resolve(undefined));
    request.end(payload);
  });
}

/** What a running node here answers, or undefined when none does. */
export async function askAdmin(home: string, minutesOrOptions: number | AdminInviteOptions): Promise<AdminCode | undefined> {
  const body = typeof minutesOrOptions === "number" ? { minutes: minutesOrOptions } : minutesOrOptions;
  const answer = await callAdmin<Partial<AdminCode>>(home, "POST", "/v1/invite", body);
  return answer && typeof answer.code === "string" && typeof answer.expiresAt === "string"
    ? { code: answer.code, expiresAt: answer.expiresAt }
    : undefined;
}

/** Reads the running node's active pairing code, or undefined when no node runs here. */
export async function statusAdmin(home: string): Promise<AdminInviteStatus | undefined> {
  return callAdmin<AdminInviteStatus>(home, "GET", "/v1/invite");
}

/** Cancels the running node's open pairing code, or undefined when no node runs here. */
export async function cancelAdmin(home: string): Promise<{ closed: boolean; code?: string } | undefined> {
  return callAdmin<{ closed: boolean; code?: string }>(home, "DELETE", "/v1/invite");
}

/** Whether a running node's control socket answers healthy. */
export async function healthAdmin(home: string): Promise<boolean> {
  const answer = await callAdmin<{ ok?: boolean }>(home, "GET", "/v1/health");
  return answer?.ok === true;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let text = "";
  request.setEncoding("utf8");
  for await (const chunk of request) text += chunk as string;
  return JSON.parse(text || "{}");
}
