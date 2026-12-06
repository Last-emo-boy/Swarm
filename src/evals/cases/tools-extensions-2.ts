import { webFetchHttpFailureMetadata } from "@swarm/tooling/tools";
import type { EvalCaseResult } from "../helpers.js";

export function checkWebFetchHttpFailureMetadataBehavior(): EvalCaseResult {
  const notFound = webFetchHttpFailureMetadata(404, "Not Found");
  const rateLimited = webFetchHttpFailureMetadata(429, "Too Many Requests");
  const serverError = webFetchHttpFailureMetadata(503, "Service Unavailable");
  const ok = notFound.errorCode === "HTTP_404"
    && notFound.errors?.[0] === "HTTP 404 Not Found"
    && notFound.retryable === false
    && notFound.recoverable === true
    && Boolean(notFound.recoverySuggestion)
    && rateLimited.errorCode === "HTTP_429"
    && rateLimited.retryable === true
    && serverError.errorCode === "HTTP_503"
    && serverError.retryable === true;
  return ok
    ? { name: "web.fetch HTTP failures carry recovery metadata", status: "pass", message: "HTTP 4xx/429/5xx failures expose error codes, retryability, and recovery guidance without a network call" }
    : {
        name: "web.fetch HTTP failures carry recovery metadata",
        status: "fail",
        message: `404=${notFound.errorCode}/${notFound.retryable}/${notFound.recoverySuggestion ? "recovery" : "-"} 429=${rateLimited.errorCode}/${rateLimited.retryable} 503=${serverError.errorCode}/${serverError.retryable}`
      };
}
