import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 16;
// TAG_LENGTH = 16 (used implicitly by aes-256-gcm)

function getKey(): Buffer | null {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) return null;
  // If key is hex (64 chars for 32 bytes)
  if (key.length === 64) return Buffer.from(key, "hex");
  // Otherwise hash it to get consistent 32 bytes
  return crypto.createHash("sha256").update(key).digest();
}

export function encrypt(text: string): string {
  const key = getKey();
  if (!key) return text; // Graceful fallback — store unencrypted
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");

  const tag = cipher.getAuthTag();

  // Format: iv:tag:encrypted (all hex)
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted}`;
}

export function decrypt(encryptedText: string): string {
  const key = getKey();
  if (!key) return encryptedText; // No key — data was stored unencrypted
  const parts = encryptedText.split(":");

  if (parts.length !== 3) throw new Error("Invalid encrypted text format");

  const iv = Buffer.from(parts[0]!, "hex");
  const tag = Buffer.from(parts[1]!, "hex");
  const encrypted = parts[2]!;

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);

  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}

// Helper: encrypt a credentials object and wrap in a Record for DB storage
export function encryptCredentials(creds: Record<string, string>): Record<string, string> {
  const key = getKey();
  if (!key) return creds; // Graceful fallback — store unencrypted
  return { _encrypted: encrypt(JSON.stringify(creds)) };
}

// Helper: decrypt back to credentials object
// Handles both encrypted ({ _encrypted: "..." }) and plain Record<string, string> formats
export function decryptCredentials(credentials: Record<string, string>): Record<string, string> {
  try {
    // If it's an encrypted wrapper, decrypt the inner value
    if (credentials && typeof credentials === "object" && "_encrypted" in credentials) {
      return JSON.parse(decrypt(credentials._encrypted!));
    }
    // Backward compat: already a plain credentials object (unencrypted old records)
    if (typeof credentials === "object") return credentials;
    return {};
  } catch {
    // If decryption fails, return the object as-is (backward compat)
    try {
      if (typeof credentials === "object") return credentials;
      return {};
    } catch {
      return {};
    }
  }
}
