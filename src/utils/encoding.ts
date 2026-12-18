import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "../types.js";

export type DetectedEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "gb18030";
export type LineEnding = "\n" | "\r\n";

export class FileEncodingError extends Error {
  readonly exitCode = EXIT_CODES.ENCODING_OR_BINARY;
  constructor(message: string) {
    super(message);
    this.name = "FileEncodingError";
  }
}

export interface DecodedTextFile {
  /** Normalized LF text for editing/searching. */
  text: string;
  /** Original decoded text before LF normalization. */
  rawText: string;
  encoding: DetectedEncoding;
  eol: LineEnding;
  byteLength: number;
  sha256: string;
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function sha256String(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function hasUtf16LeBom(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
}

export function hasUtf8Bom(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

export function isBinaryBuffer(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  if (hasUtf16LeBom(buf)) return false;

  const sampleLen = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i];
    if (b === 0x00) return true;
    // Control chars outside common whitespace (\t=9, \n=10, \f=12, \r=13, ESC=27)
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}

export function detectLineEnding(rawText: string): LineEnding {
  let crlf = 0;
  let lfOnly = 0;
  for (let i = 0; i < rawText.length; i += 1) {
    if (rawText.charCodeAt(i) === 10) {
      if (i > 0 && rawText.charCodeAt(i - 1) === 13) {
        crlf += 1;
      } else {
        lfOnly += 1;
      }
    }
  }
  if (crlf > 0 && crlf >= lfOnly) return "\r\n";
  return "\n";
}

export function decodeTextBuffer(buf: Buffer, displayPath = "<buffer>"): DecodedTextFile {
  const sha256 = sha256Buffer(buf);

  if (hasUtf16LeBom(buf)) {
    try {
      const decoder = new TextDecoder("utf-16le", { fatal: true });
      const rawText = decoder.decode(buf.subarray(2));
      const eol = detectLineEnding(rawText);
      return {
        text: rawText.replace(/\r\n/g, "\n"),
        rawText,
        encoding: "utf-16le",
        eol,
        byteLength: buf.length,
        sha256,
      };
    } catch {
      throw new FileEncodingError(`Invalid UTF-16LE file: ${displayPath}`);
    }
  }

  if (isBinaryBuffer(buf)) {
    throw new FileEncodingError(
      `Binary file cannot be read or edited as text: ${displayPath} (${buf.length} bytes).`,
    );
  }

  if (hasUtf8Bom(buf)) {
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const rawText = decoder.decode(buf.subarray(3));
      const eol = detectLineEnding(rawText);
      return {
        text: rawText.replace(/\r\n/g, "\n"),
        rawText,
        encoding: "utf-8-bom",
        eol,
        byteLength: buf.length,
        sha256,
      };
    } catch {
      throw new FileEncodingError(`Invalid UTF-8 BOM file: ${displayPath}`);
    }
  }

  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const rawText = decoder.decode(buf);
    const eol = detectLineEnding(rawText);
    return {
      text: rawText.replace(/\r\n/g, "\n"),
      rawText,
      encoding: "utf-8",
      eol,
      byteLength: buf.length,
      sha256,
    };
  } catch {
    // Fallback to GB18030 with strict decoding
    try {
      const decoder = new TextDecoder("gb18030", { fatal: true });
      const rawText = decoder.decode(buf);
      const eol = detectLineEnding(rawText);
      return {
        text: rawText.replace(/\r\n/g, "\n"),
        rawText,
        encoding: "gb18030",
        eol,
        byteLength: buf.length,
        sha256,
      };
    } catch {
      throw new FileEncodingError(
        `Unsupported or corrupted text encoding (not valid UTF-8, UTF-16LE, or GB18030): ${displayPath}`,
      );
    }
  }
}

export function readDecodedTextFile(absPath: string, displayPath?: string): DecodedTextFile {
  const buf = fs.readFileSync(absPath);
  return decodeTextBuffer(buf, displayPath ?? absPath);
}

let gb18030EncodeMap: Map<number, Buffer> | undefined;

function getGb18030EncodeMap(): Map<number, Buffer> {
  if (gb18030EncodeMap) return gb18030EncodeMap;
  const map = new Map<number, Buffer>();
  const decoder = new TextDecoder("gb18030", { fatal: true });
  const pair = new Uint8Array(2);
  for (let lead = 0x81; lead <= 0xfe; lead += 1) {
    pair[0] = lead;
    for (let trail = 0x40; trail <= 0xfe; trail += 1) {
      if (trail === 0x7f) continue;
      pair[1] = trail;
      try {
        const ch = decoder.decode(pair);
        if (ch.length === 1) {
          const cp = ch.charCodeAt(0);
          if (!map.has(cp)) {
            map.set(cp, Buffer.from([lead, trail]));
          }
        }
      } catch {
        // Unassigned byte pair
      }
    }
  }
  gb18030EncodeMap = map;
  return map;
}

function encodeGb18030(text: string): Buffer {
  const map = getGb18030EncodeMap();
  const chunks: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f) {
      chunks.push(cp);
      continue;
    }
    const bytes = map.get(cp);
    if (!bytes) {
      throw new FileEncodingError(
        `Character U+${cp.toString(16).toUpperCase().padStart(4, "0")} cannot be encoded in GB18030 2-byte table.`,
      );
    }
    chunks.push(bytes[0], bytes[1]);
  }
  const encoded = Buffer.from(chunks);
  // Roundtrip validation
  const verified = new TextDecoder("gb18030", { fatal: true }).decode(encoded);
  if (verified !== text) {
    throw new FileEncodingError("GB18030 roundtrip validation failed.");
  }
  return encoded;
}

export function encodeTextWithFormat(
  lfText: string,
  encoding: DetectedEncoding,
  eol: LineEnding,
): Buffer {
  const normalized = lfText.replace(/\r\n/g, "\n");
  const withEol = eol === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized;

  switch (encoding) {
    case "utf-8":
      return Buffer.from(withEol, "utf8");
    case "utf-8-bom":
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(withEol, "utf8")]);
    case "utf-16le":
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(withEol, "utf16le")]);
    case "gb18030":
      return encodeGb18030(withEol);
  }
}

export function atomicWriteBufferSync(absPath: string, data: Buffer): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(6).toString("hex");
  const tmpPath = path.join(dir, `.gwh-tmp-${process.pid}-${rand}`);

  try {
    fs.writeFileSync(tmpPath, data);
    let lastErr: unknown;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, absPath);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
          throw err;
        }
        // Brief busy wait on Windows AV/indexer transient lock
        const end = Date.now() + 15;
        while (Date.now() < end) {
          // spin
        }
      }
    }
    throw lastErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function atomicWriteTextSync(
  absPath: string,
  lfText: string,
  encoding: DetectedEncoding = "utf-8",
  eol: LineEnding = "\n",
): { byteLength: number; sha256: string } {
  const buf = encodeTextWithFormat(lfText, encoding, eol);
  atomicWriteBufferSync(absPath, buf);
  return { byteLength: buf.length, sha256: sha256Buffer(buf) };
}

// ============================================================================
// ZCode Execution Output Encoding & UTF-8 Environment Helpers (Apache-2.0 port)
// ============================================================================

const PYTHON_UTF8_ENV_PATCH = {
  PYTHONIOENCODING: "utf-8",
  PYTHONUTF8: "1",
} as const;

export interface Utf8BufferAnalysis {
  hasNonAscii: boolean;
  incomplete: boolean;
  valid: boolean;
}

function getEnvValue(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return env[key];
  const foundKey = Object.keys(env).find(
    (candidate) => candidate.toLowerCase() === key.toLowerCase(),
  );
  return foundKey ? env[foundKey] : undefined;
}

function setEnvKey(
  env: Record<string, string | undefined>,
  key: string,
  value: string,
  platform: NodeJS.Platform,
): void {
  if (platform === "win32") {
    const lowerKey = key.toLowerCase();
    for (const existingKey of Object.keys(env)) {
      if (existingKey.toLowerCase() === lowerKey) {
        delete env[existingKey];
      }
    }
  }
  env[key] = value;
}

function isUtf8Locale(value: string | undefined): boolean {
  return /utf-?8/i.test(value ?? "");
}

function isMissingOrCLocale(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toUpperCase();
  return normalized === "" || normalized === "C" || normalized === "POSIX";
}

function resolveFallbackUtf8Locale(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const inheritedUtf8Locale = [
    getEnvValue(env, "LC_ALL", platform),
    getEnvValue(env, "LC_CTYPE", platform),
    getEnvValue(env, "LANG", platform),
  ].find(isUtf8Locale);
  if (inheritedUtf8Locale) return inheritedUtf8Locale;
  return platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
}

/**
 * Ensures child commands inherit UTF-8 locale (when missing/C/POSIX) and Python UTF-8 mode.
 * Ported from ZCode `packages/adapters/src/exec/outputEncoding.ts`.
 */
export function applyExecutionTextEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const fallbackLocale = resolveFallbackUtf8Locale(env, platform);
  if (isMissingOrCLocale(getEnvValue(env, "LANG", platform))) {
    setEnvKey(env, "LANG", fallbackLocale, platform);
  }
  if (isMissingOrCLocale(getEnvValue(env, "LC_CTYPE", platform))) {
    setEnvKey(env, "LC_CTYPE", fallbackLocale, platform);
  }
  const lcAll = getEnvValue(env, "LC_ALL", platform);
  if (lcAll !== undefined && isMissingOrCLocale(lcAll)) {
    setEnvKey(env, "LC_ALL", fallbackLocale, platform);
  }
  for (const [key, value] of Object.entries(PYTHON_UTF8_ENV_PATCH)) {
    setEnvKey(env, key, value, platform);
  }
  return env;
}

/**
 * Strictly validates UTF-8 byte sequences without throwing.
 * Ported from ZCode `packages/adapters/src/exec/outputEncoding.ts`.
 */
export function analyzeUtf8Buffer(buffer: Buffer): Utf8BufferAnalysis {
  let hasNonAscii = false;
  for (let index = 0; index < buffer.length; index += 1) {
    const first = buffer[index];
    if (first <= 0x7f) continue;

    hasNonAscii = true;
    let needed = 0;
    let minCodePoint = 0;
    let codePoint = 0;
    if (first >= 0xc2 && first <= 0xdf) {
      needed = 1;
      minCodePoint = 0x80;
      codePoint = first & 0x1f;
    } else if (first >= 0xe0 && first <= 0xef) {
      needed = 2;
      minCodePoint = 0x800;
      codePoint = first & 0x0f;
    } else if (first >= 0xf0 && first <= 0xf4) {
      needed = 3;
      minCodePoint = 0x10000;
      codePoint = first & 0x07;
    } else {
      return { hasNonAscii, incomplete: false, valid: false };
    }

    if (index + needed >= buffer.length) {
      return { hasNonAscii, incomplete: true, valid: true };
    }

    for (let offset = 1; offset <= needed; offset += 1) {
      const next = buffer[index + offset];
      if ((next & 0xc0) !== 0x80) {
        return { hasNonAscii, incomplete: false, valid: false };
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }

    if (
      codePoint < minCodePoint ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return { hasNonAscii, incomplete: false, valid: false };
    }
    index += needed;
  }

  return { hasNonAscii, incomplete: false, valid: true };
}

/**
 * Decodes command stdout/stderr buffer cleanly: uses UTF-8 when valid, otherwise
 * falls back to Node 24 built-in `TextDecoder("gb18030")` on Windows (no mojibake).
 */
export function decodeExecutionOutputBuffer(
  buffer: Buffer,
  legacyOutputEncoding: string | null = process.platform === "win32" ? "gb18030" : null,
): string {
  if (buffer.length === 0) return "";
  const analysis = analyzeUtf8Buffer(buffer);
  if (!legacyOutputEncoding || (analysis.valid && !analysis.incomplete)) {
    return buffer.toString("utf8");
  }
  try {
    return new TextDecoder(legacyOutputEncoding, { fatal: false }).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}
