/**
 * Outbound HTTP egress policy guard.
 * Blocks SSRF targets (loopback, RFC1918 private networks, CGNAT, link-local / cloud metadata)
 * and enforces read-only methods by default unless ownerWrite or explicit endpoints are allowed.
 */
import { isIP } from "node:net";

export interface EgressPolicy {
  /** Allow mutating HTTP methods (POST/PUT/PATCH/DELETE) for owner-authorized work. */
  ownerWrite?: boolean;
  /** Internal hostnames or IPs explicitly allowed despite private/loopback rules. */
  allowedInternalHosts?: readonly string[];
  /** Explicit URL prefixes permitted for POST (e.g., trusted remote MCP or webhook endpoints). */
  allowedPostEndpoints?: readonly string[];
}

export type EgressDecision =
  | { allowed: true }
  | { allowed: false; code: "invalid_url" | "unsupported_scheme" | "blocked_host" | "method_not_allowed"; reason: string };

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data"
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
  }
  return false;
}

function isBlockedHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!bare) return true;
  if (BLOCKED_HOSTNAMES.has(bare) || bare.endsWith(".localhost") || bare.endsWith(".local") || bare.endsWith(".internal")) {
    return true;
  }
  const family = isIP(bare);
  if (family === 4) return isPrivateIpv4(bare);
  if (family === 6) return isPrivateIpv6(bare);
  return false;
}

/** Evaluates whether an outbound HTTP request to `rawUrl` with `method` is permitted under `policy`. */
export function evaluateEgress(rawUrl: string, method = "GET", policy: EgressPolicy = {}): EgressDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, code: "invalid_url", reason: `Invalid outbound URL: ${rawUrl}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, code: "unsupported_scheme", reason: `Unsupported URL protocol: ${parsed.protocol}` };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowedInternal = new Set((policy.allowedInternalHosts ?? []).map((h) => h.toLowerCase()));
  if (!allowedInternal.has(host) && isBlockedHost(host)) {
    return { allowed: false, code: "blocked_host", reason: `Outbound access to private/local/metadata host "${host}" is blocked` };
  }
  const verb = method.toUpperCase();
  if (!READ_METHODS.has(verb)) {
    const matchesAllowedPost =
      verb === "POST" &&
      (policy.allowedPostEndpoints ?? []).some((prefix) => rawUrl === prefix || rawUrl.startsWith(prefix));
    if (!policy.ownerWrite && !matchesAllowedPost) {
      return {
        allowed: false,
        code: "method_not_allowed",
        reason: `Outbound ${verb} requests are disabled under default read-only egress policy`
      };
    }
  }
  return { allowed: true };
}
