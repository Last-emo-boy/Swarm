/**
 * AES-256-GCM encrypted-at-rest credential vault for spaces and channel adapters.
 * Keeps the master key outside the ciphertext store and never echoes secret values in redacted views.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const SECRET_FIELD_PATTERN = /(secret|token|key|password|passwd|cookie|credential|private|auth)/i;

export interface EncryptedBlob {
  v: 1;
  iv: string;
  tag: string;
  data: string;
  updatedAt: string;
}

interface VaultDiskFile {
  version: 1;
  entries: Record<string, EncryptedBlob>;
}

export interface RedactedCredentialEntry {
  spaceId: string;
  kind: string;
  updatedAt: string;
  fields: Record<string, { redacted: boolean; present: boolean; preview: string }>;
}

export interface CredentialVaultOptions {
  /** Directory storing the encrypted credentials file. */
  dataDir: string;
  /** Separate path for the 32-byte master key file; defaults to `<dataDir>/../master.key`. */
  masterKeyPath?: string;
}

const entryKey = (spaceId: string, kind: string): string => `${spaceId}::${kind}`;

function parseEntryKey(compound: string): { spaceId: string; kind: string } {
  const idx = compound.indexOf("::");
  if (idx < 0) return { spaceId: "default", kind: compound };
  return { spaceId: compound.slice(0, idx), kind: compound.slice(idx + 2) };
}

function atomicWrite(path: string, content: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, content, { mode });
  chmodSync(temp, mode);
  renameSync(temp, path);
}

/** Encrypts a JSON-serializable record with AES-256-GCM using a 32-byte key. */
export function encryptSecret(payload: Record<string, unknown>, masterKey: Buffer): EncryptedBlob {
  if (masterKey.length !== KEY_BYTES) {
    throw new Error(`Master key must be ${KEY_BYTES} bytes`);
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    data: encrypted.toString("base64url"),
    updatedAt: new Date().toISOString()
  };
}

/** Decrypts an AES-256-GCM blob produced by `encryptSecret`. */
export function decryptSecret(blob: EncryptedBlob, masterKey: Buffer): Record<string, unknown> {
  if (masterKey.length !== KEY_BYTES) {
    throw new Error(`Master key must be ${KEY_BYTES} bytes`);
  }
  const decipher = createDecipheriv(ALGORITHM, masterKey, Buffer.from(blob.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(blob.tag, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.data, "base64url")),
    decipher.final()
  ]);
  const parsed = JSON.parse(decrypted.toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decrypted vault payload is not an object");
  }
  return parsed as Record<string, unknown>;
}

/** Redacts secret-looking fields from a credential record for safe API or dashboard display. */
export function redactCredentialFields(
  record: Record<string, unknown>
): Record<string, { redacted: boolean; present: boolean; preview: string }> {
  const result: Record<string, { redacted: boolean; present: boolean; preview: string }> = {};
  for (const [field, raw] of Object.entries(record)) {
    const str = raw === undefined || raw === null ? "" : String(raw);
    const present = str.length > 0;
    const isSecret = SECRET_FIELD_PATTERN.test(field);
    result[field] = {
      redacted: isSecret,
      present,
      preview: isSecret ? (present ? "***" : "") : str.slice(0, 80)
    };
  }
  return result;
}

export class CredentialVault {
  readonly storePath: string;
  readonly masterKeyPath: string;

  constructor(options: CredentialVaultOptions) {
    this.storePath = join(options.dataDir, "credentials.enc.json");
    this.masterKeyPath = options.masterKeyPath ?? join(dirname(options.dataDir), "master.key");
  }

  private loadOrCreateKey(): Buffer {
    if (existsSync(this.masterKeyPath)) {
      const raw = readFileSync(this.masterKeyPath, "utf8").trim();
      const buf = Buffer.from(raw, "base64url");
      if (buf.length !== KEY_BYTES) {
        throw new Error(`Invalid master key length at ${this.masterKeyPath}`);
      }
      return buf;
    }
    const created = randomBytes(KEY_BYTES);
    atomicWrite(this.masterKeyPath, `${created.toString("base64url")}\n`, 0o600);
    return created;
  }

  private readFile(): VaultDiskFile {
    if (!existsSync(this.storePath)) {
      return { version: 1, entries: {} };
    }
    const parsed = JSON.parse(readFileSync(this.storePath, "utf8")) as Partial<VaultDiskFile>;
    return { version: 1, entries: parsed.entries ?? {} };
  }

  private writeFile(file: VaultDiskFile): void {
    atomicWrite(this.storePath, `${JSON.stringify(file, null, 2)}\n`, 0o600);
  }

  set(spaceId: string, kind: string, record: Record<string, unknown>): void {
    const key = this.loadOrCreateKey();
    const file = this.readFile();
    file.entries[entryKey(spaceId, kind)] = encryptSecret(record, key);
    this.writeFile(file);
  }

  get(spaceId: string, kind: string): Record<string, unknown> | undefined {
    const file = this.readFile();
    const blob = file.entries[entryKey(spaceId, kind)];
    if (!blob) return undefined;
    return decryptSecret(blob, this.loadOrCreateKey());
  }

  delete(spaceId: string, kind: string): boolean {
    const file = this.readFile();
    const compound = entryKey(spaceId, kind);
    if (!(compound in file.entries)) return false;
    delete file.entries[compound];
    this.writeFile(file);
    return true;
  }

  listRedacted(spaceId?: string): RedactedCredentialEntry[] {
    const file = this.readFile();
    const key = Object.keys(file.entries).length > 0 ? this.loadOrCreateKey() : undefined;
    const output: RedactedCredentialEntry[] = [];
    for (const [compound, blob] of Object.entries(file.entries)) {
      const parsed = parseEntryKey(compound);
      if (spaceId && parsed.spaceId !== spaceId) continue;
      const decrypted = key ? decryptSecret(blob, key) : {};
      output.push({
        spaceId: parsed.spaceId,
        kind: parsed.kind,
        updatedAt: blob.updatedAt,
        fields: redactCredentialFields(decrypted)
      });
    }
    return output.sort((a, b) => `${a.spaceId}:${a.kind}`.localeCompare(`${b.spaceId}:${b.kind}`));
  }
}
