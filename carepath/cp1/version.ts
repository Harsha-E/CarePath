/**
 * Semver parsing, CarePath package version lookup, and bundle compatibility checks.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "../../contracts/ts/index.ts";
import { CarePathError } from "./errors.ts";

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemVer(version: string): SemVer | null {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Derive the client version from the workspace package.json (never hardcoded).
 * Throws if package.json cannot be read or does not contain a valid semver string.
 */
export function getCarePathClientVersion(packageJsonPath?: string): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const resolved = packageJsonPath ?? path.resolve(moduleDir, "..", "..", "package.json");
  let raw: string;
  try {
    raw = fs.readFileSync(resolved, "utf-8");
  } catch (err) {
    throw new CarePathError(
      "CLIENT_VERSION_TOO_OLD",
      `Unable to read package.json for client version at ${resolved}`,
      { cause: String(err) }
    );
  }
  const parsed = JSON.parse(raw) as { version?: unknown };
  if (typeof parsed.version !== "string" || !parseSemVer(parsed.version)) {
    throw new CarePathError(
      "CLIENT_VERSION_TOO_OLD",
      `Invalid or missing semver "version" in ${resolved}`,
      { version: parsed.version }
    );
  }
  return parsed.version;
}

/**
 * Verify that manifest schema_version is major-compatible with contracts SCHEMA_VERSION.
 */
export function assertSchemaVersionCompatible(schemaVersion: string): void {
  const expected = parseSemVer(SCHEMA_VERSION);
  const actual = parseSemVer(schemaVersion);
  if (!expected || !actual) {
    throw new CarePathError(
      "SCHEMA_VERSION_UNSUPPORTED",
      `Malformed schema_version '${schemaVersion}' (expected semver matching '${SCHEMA_VERSION}')`,
      { schemaVersion, expected: SCHEMA_VERSION }
    );
  }
  if (actual.major !== expected.major) {
    throw new CarePathError(
      "SCHEMA_VERSION_UNSUPPORTED",
      `Unsupported schema major version '${schemaVersion}' (client supports ${expected.major}.x.x)`,
      { schemaVersion, expectedMajor: expected.major }
    );
  }
}

/**
 * Verify clientVersion >= minClientVersion.
 */
export function assertClientVersionCompatible(
  clientVersion: string,
  minClientVersion: string
): void {
  const client = parseSemVer(clientVersion);
  const minRequired = parseSemVer(minClientVersion);
  if (!client || !minRequired) {
    throw new CarePathError(
      "CLIENT_VERSION_TOO_OLD",
      `Malformed semver in version compatibility check (client='${clientVersion}', min='${minClientVersion}')`,
      { clientVersion, minClientVersion }
    );
  }
  if (compareSemVer(client, minRequired) < 0) {
    throw new CarePathError(
      "CLIENT_VERSION_TOO_OLD",
      `Client version '${clientVersion}' is older than bundle minimum '${minClientVersion}'`,
      { clientVersion, minClientVersion }
    );
  }
}
