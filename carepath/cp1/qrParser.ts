/**
 * Strict QR payload and deep-link URL parser matching contracts/v1/qr_anchors.schema.json.
 */

import { CarePathError } from "./errors.ts";

export interface ParsedQrJsonPayload {
  kind: "payload";
  v: 1;
  fac: string;
  ver: string;
  qra: string;
}

export interface ParsedQrUrl {
  kind: "url";
  url: string;
  shortCode: string;
}

export type ParsedQrScan = ParsedQrJsonPayload | ParsedQrUrl;

const ALLOWED_PAYLOAD_KEYS = new Set(["v", "fac", "ver", "qra"]);
const DEEP_LINK_ANCHOR_RE = /\/a\/([A-Za-z0-9][A-Za-z0-9._-]{1,63})\/?$/;

function isNonEmptyId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Parse a raw scanned QR string.
 * Supports:
 * 1. Compact canonical JSON payload: {"v":1,"fac":"...","ver":"...","qra":"..."}
 * 2. Deep-link URL matching qr_url pattern: https://.../a/<short_code>
 */
export function parseQrScan(raw: string): ParsedQrScan {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new CarePathError("QR_PAYLOAD_INVALID", "QR scan input is empty or not a string");
  }

  const trimmed = raw.trim();

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new CarePathError("QR_PAYLOAD_INVALID", "QR JSON payload is malformed", {
        cause: String(err),
      });
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new CarePathError("QR_PAYLOAD_INVALID", "QR JSON payload must be an object");
    }

    const obj = parsed as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      if (!ALLOWED_PAYLOAD_KEYS.has(key)) {
        throw new CarePathError(
          "QR_PAYLOAD_INVALID",
          `Unexpected field '${key}' in QR JSON payload`,
          { unexpectedKey: key }
        );
      }
    }

    if (obj.v !== 1) {
      if (typeof obj.v === "number") {
        throw new CarePathError(
          "QR_VERSION_UNSUPPORTED",
          `Unsupported QR payload version '${obj.v}' (expected 1)`,
          { version: obj.v }
        );
      }
      throw new CarePathError("QR_PAYLOAD_INVALID", "QR payload field 'v' must be integer 1");
    }

    if (!isNonEmptyId(obj.fac) || !isNonEmptyId(obj.ver) || !isNonEmptyId(obj.qra)) {
      throw new CarePathError(
        "QR_PAYLOAD_INVALID",
        "QR payload requires non-empty string fields 'fac', 'ver', and 'qra'"
      );
    }

    return {
      kind: "payload",
      v: 1,
      fac: obj.fac,
      ver: obj.ver,
      qra: obj.qra,
    };
  }

  let urlObj: URL;
  try {
    urlObj = new URL(trimmed);
  } catch {
    throw new CarePathError(
      "QR_PAYLOAD_INVALID",
      "QR input is neither a valid JSON payload nor a valid URL"
    );
  }

  if (urlObj.protocol !== "https:" && urlObj.protocol !== "http:") {
    throw new CarePathError(
      "QR_PAYLOAD_INVALID",
      `Unsupported QR URL scheme '${urlObj.protocol}'`,
      { protocol: urlObj.protocol }
    );
  }

  const match = DEEP_LINK_ANCHOR_RE.exec(urlObj.pathname);
  if (!match) {
    throw new CarePathError(
      "QR_PAYLOAD_INVALID",
      `QR URL path '${urlObj.pathname}' does not contain a valid '/a/<short_code>' segment`
    );
  }

  return {
    kind: "url",
    url: urlObj.toString(),
    shortCode: match[1],
  };
}
