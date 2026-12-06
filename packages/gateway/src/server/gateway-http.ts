import type { ServerResponse } from "node:http";
import type { GatewaySecurityOptions } from "./gateway-auth.js";
import { corsResponseHeaders } from "./gateway-auth.js";

export {
  HttpError,
  readJsonBody,
  integerParam,
  parseJson,
  optionalHeader,
  sendJson,
  writeSse,
  delay,
  errorMessage
} from "@swarm/protocol";

export function setCommonHeaders(
  response: ServerResponse,
  origin: string | undefined,
  security: GatewaySecurityOptions = {}
): void {
  for (const [key, value] of Object.entries(corsResponseHeaders(origin, security))) {
    response.setHeader(key, value);
  }
}
