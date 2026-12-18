#!/usr/bin/env node

// src/index.ts
import fs21 from "node:fs";
import path22 from "node:path";
import process2 from "node:process";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// src/commands/exec.ts
import { spawn as spawn3 } from "node:child_process";
import fs8 from "node:fs";
import path10 from "node:path";
import { fileURLToPath } from "node:url";

// src/types.ts
var EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  STALE_OR_UNREAD: 2,
  AMBIGUOUS_OR_NOT_FOUND: 3,
  ENCODING_OR_BINARY: 4,
  BLOCKED_DESTRUCTIVE: 5
};

// src/utils/bash-timing.ts
var DEFAULT_FOREGROUND_BASH_TIMEOUT_SECONDS = 120;
var MAX_FOREGROUND_BASH_TIMEOUT_SECONDS = 300;
var MAX_MANAGED_BASH_TIMEOUT_SECONDS = 3600;
var MAX_BASH_TIMEOUT_SECONDS = 2147483;
var MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS = 86400;
var DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS = 6e4;
function resolveLocalBashTiming(timeout, mode, maxManagedSeconds = MAX_MANAGED_BASH_TIMEOUT_SECONDS, maxForegroundSeconds = MAX_FOREGROUND_BASH_TIMEOUT_SECONDS) {
  const normalizedTimeout = mode === "managed_foreground" && timeout !== void 0 && (!Number.isFinite(timeout) || timeout <= 0) ? void 0 : timeout;
  if (normalizedTimeout !== void 0 && (!Number.isFinite(normalizedTimeout) || normalizedTimeout <= 0 || mode === "direct_foreground" && normalizedTimeout > MAX_BASH_TIMEOUT_SECONDS)) {
    throw new Error(
      `timeout must be a finite positive number of seconds, at most ${MAX_BASH_TIMEOUT_SECONDS}.`
    );
  }
  const commandTimeoutSeconds = mode === "explicit_background" ? normalizedTimeout === void 0 ? MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS : Math.min(normalizedTimeout, MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS) : mode === "managed_foreground" ? Math.min(normalizedTimeout ?? maxManagedSeconds, maxManagedSeconds) : Math.min(
    normalizedTimeout ?? DEFAULT_FOREGROUND_BASH_TIMEOUT_SECONDS,
    MAX_FOREGROUND_BASH_TIMEOUT_SECONDS,
    maxForegroundSeconds
  );
  return {
    commandTimeoutSeconds,
    ...normalizedTimeout !== void 0 && normalizedTimeout !== commandTimeoutSeconds ? { requestedTimeoutSeconds: normalizedTimeout } : {}
  };
}
async function raceCompletionWithSoftYield(completion, softYieldMs) {
  let timer;
  const yieldPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: "yielded" }), Math.max(50, softYieldMs));
  });
  try {
    return await Promise.race([
      completion.then((value) => ({ status: "completed", value })),
      yieldPromise
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// src/utils/encoding.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var FileEncodingError = class extends Error {
  exitCode = EXIT_CODES.ENCODING_OR_BINARY;
  constructor(message) {
    super(message);
    this.name = "FileEncodingError";
  }
};
function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}
function sha256String(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
function hasUtf16LeBom(buf) {
  return buf.length >= 2 && buf[0] === 255 && buf[1] === 254;
}
function hasUtf8Bom(buf) {
  return buf.length >= 3 && buf[0] === 239 && buf[1] === 187 && buf[2] === 191;
}
function isBinaryBuffer(buf) {
  if (buf.length === 0) return false;
  if (hasUtf16LeBom(buf)) return false;
  const sampleLen = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 9 || b > 13 && b < 32 && b !== 27) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}
function detectLineEnding(rawText) {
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
function decodeTextBuffer(buf, displayPath = "<buffer>") {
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
        sha256
      };
    } catch {
      throw new FileEncodingError(`Invalid UTF-16LE file: ${displayPath}`);
    }
  }
  if (isBinaryBuffer(buf)) {
    throw new FileEncodingError(
      `Binary file cannot be read or edited as text: ${displayPath} (${buf.length} bytes).`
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
        sha256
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
      sha256
    };
  } catch {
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
        sha256
      };
    } catch {
      throw new FileEncodingError(
        `Unsupported or corrupted text encoding (not valid UTF-8, UTF-16LE, or GB18030): ${displayPath}`
      );
    }
  }
}
function readDecodedTextFile(absPath, displayPath) {
  const buf = fs.readFileSync(absPath);
  return decodeTextBuffer(buf, displayPath ?? absPath);
}
var gb18030EncodeMap;
function getGb18030EncodeMap() {
  if (gb18030EncodeMap) return gb18030EncodeMap;
  const map = /* @__PURE__ */ new Map();
  const decoder = new TextDecoder("gb18030", { fatal: true });
  const pair = new Uint8Array(2);
  for (let lead = 129; lead <= 254; lead += 1) {
    pair[0] = lead;
    for (let trail = 64; trail <= 254; trail += 1) {
      if (trail === 127) continue;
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
      }
    }
  }
  gb18030EncodeMap = map;
  return map;
}
function encodeGb18030(text) {
  const map = getGb18030EncodeMap();
  const chunks = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp <= 127) {
      chunks.push(cp);
      continue;
    }
    const bytes = map.get(cp);
    if (!bytes) {
      throw new FileEncodingError(
        `Character U+${cp.toString(16).toUpperCase().padStart(4, "0")} cannot be encoded in GB18030 2-byte table.`
      );
    }
    chunks.push(bytes[0], bytes[1]);
  }
  const encoded = Buffer.from(chunks);
  const verified = new TextDecoder("gb18030", { fatal: true }).decode(encoded);
  if (verified !== text) {
    throw new FileEncodingError("GB18030 roundtrip validation failed.");
  }
  return encoded;
}
function encodeTextWithFormat(lfText, encoding, eol) {
  const normalized = lfText.replace(/\r\n/g, "\n");
  const withEol = eol === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized;
  switch (encoding) {
    case "utf-8":
      return Buffer.from(withEol, "utf8");
    case "utf-8-bom":
      return Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(withEol, "utf8")]);
    case "utf-16le":
      return Buffer.concat([Buffer.from([255, 254]), Buffer.from(withEol, "utf16le")]);
    case "gb18030":
      return encodeGb18030(withEol);
  }
}
function atomicWriteBufferSync(absPath, data) {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(6).toString("hex");
  const tmpPath = path.join(dir, `.gwh-tmp-${process.pid}-${rand}`);
  try {
    fs.writeFileSync(tmpPath, data);
    let lastErr;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, absPath);
        return;
      } catch (err) {
        lastErr = err;
        const code = err?.code;
        if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
          throw err;
        }
        const end = Date.now() + 15;
        while (Date.now() < end) {
        }
      }
    }
    throw lastErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
}
function atomicWriteTextSync(absPath, lfText, encoding = "utf-8", eol = "\n") {
  const buf = encodeTextWithFormat(lfText, encoding, eol);
  atomicWriteBufferSync(absPath, buf);
  return { byteLength: buf.length, sha256: sha256Buffer(buf) };
}
var PYTHON_UTF8_ENV_PATCH = {
  PYTHONIOENCODING: "utf-8",
  PYTHONUTF8: "1"
};
function getEnvValue(env, key, platform) {
  if (platform !== "win32") return env[key];
  const foundKey = Object.keys(env).find(
    (candidate) => candidate.toLowerCase() === key.toLowerCase()
  );
  return foundKey ? env[foundKey] : void 0;
}
function setEnvKey(env, key, value, platform) {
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
function isUtf8Locale(value) {
  return /utf-?8/i.test(value ?? "");
}
function isMissingOrCLocale(value) {
  const normalized = (value ?? "").trim().toUpperCase();
  return normalized === "" || normalized === "C" || normalized === "POSIX";
}
function resolveFallbackUtf8Locale(env, platform) {
  const inheritedUtf8Locale = [
    getEnvValue(env, "LC_ALL", platform),
    getEnvValue(env, "LC_CTYPE", platform),
    getEnvValue(env, "LANG", platform)
  ].find(isUtf8Locale);
  if (inheritedUtf8Locale) return inheritedUtf8Locale;
  return platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
}
function applyExecutionTextEnv(env, platform = process.platform) {
  const fallbackLocale = resolveFallbackUtf8Locale(env, platform);
  if (isMissingOrCLocale(getEnvValue(env, "LANG", platform))) {
    setEnvKey(env, "LANG", fallbackLocale, platform);
  }
  if (isMissingOrCLocale(getEnvValue(env, "LC_CTYPE", platform))) {
    setEnvKey(env, "LC_CTYPE", fallbackLocale, platform);
  }
  const lcAll = getEnvValue(env, "LC_ALL", platform);
  if (lcAll !== void 0 && isMissingOrCLocale(lcAll)) {
    setEnvKey(env, "LC_ALL", fallbackLocale, platform);
  }
  for (const [key, value] of Object.entries(PYTHON_UTF8_ENV_PATCH)) {
    setEnvKey(env, key, value, platform);
  }
  return env;
}
function analyzeUtf8Buffer(buffer) {
  let hasNonAscii = false;
  for (let index = 0; index < buffer.length; index += 1) {
    const first = buffer[index];
    if (first <= 127) continue;
    hasNonAscii = true;
    let needed = 0;
    let minCodePoint = 0;
    let codePoint = 0;
    if (first >= 194 && first <= 223) {
      needed = 1;
      minCodePoint = 128;
      codePoint = first & 31;
    } else if (first >= 224 && first <= 239) {
      needed = 2;
      minCodePoint = 2048;
      codePoint = first & 15;
    } else if (first >= 240 && first <= 244) {
      needed = 3;
      minCodePoint = 65536;
      codePoint = first & 7;
    } else {
      return { hasNonAscii, incomplete: false, valid: false };
    }
    if (index + needed >= buffer.length) {
      return { hasNonAscii, incomplete: true, valid: true };
    }
    for (let offset = 1; offset <= needed; offset += 1) {
      const next = buffer[index + offset];
      if ((next & 192) !== 128) {
        return { hasNonAscii, incomplete: false, valid: false };
      }
      codePoint = codePoint << 6 | next & 63;
    }
    if (codePoint < minCodePoint || codePoint > 1114111 || codePoint >= 55296 && codePoint <= 57343) {
      return { hasNonAscii, incomplete: false, valid: false };
    }
    index += needed;
  }
  return { hasNonAscii, incomplete: false, valid: true };
}
function decodeExecutionOutputBuffer(buffer, legacyOutputEncoding = process.platform === "win32" ? "gb18030" : null) {
  if (buffer.length === 0) return "";
  const analysis = analyzeUtf8Buffer(buffer);
  if (!legacyOutputEncoding || analysis.valid && !analysis.incomplete) {
    return buffer.toString("utf8");
  }
  try {
    return new TextDecoder(legacyOutputEncoding, { fatal: false }).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

// src/utils/job-store.ts
import crypto2 from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";

// src/utils/paths.ts
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
var PathConfinementError = class extends Error {
  code = "PATH_CONFINEMENT";
  constructor(message) {
    super(message);
    this.name = "PathConfinementError";
  }
};
function getGlobalHome() {
  const fromEnv = process.env.GWH_HOME?.trim();
  if (fromEnv) return path2.resolve(fromEnv);
  return path2.join(os.homedir(), ".gwh");
}
function getHarnessDir(cwd) {
  return path2.join(path2.resolve(cwd), ".harness");
}
function getStateDir(cwd) {
  return path2.join(getHarnessDir(cwd), "state");
}
function getArtifactsDir(cwd) {
  return path2.join(getStateDir(cwd), "artifacts");
}
function getBackupsDir(cwd) {
  return path2.join(getStateDir(cwd), "backups");
}
function normalizePathKey(absPath) {
  const normalized = path2.resolve(absPath).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function toDisplayPath(cwd, absPath) {
  const rel = path2.relative(path2.resolve(cwd), path2.resolve(absPath)).replace(/\\/g, "/");
  return rel.length === 0 ? "." : rel;
}
function isPathInside(parentDir, candidatePath) {
  const parent = path2.resolve(parentDir);
  const candidate = path2.resolve(candidatePath);
  const rel = process.platform === "win32" ? path2.relative(parent.toLowerCase(), candidate.toLowerCase()) : path2.relative(parent, candidate);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path2.sep}`) || rel.startsWith("../")) {
    return false;
  }
  return !path2.isAbsolute(rel);
}
function safeRealpath(target) {
  try {
    return fs2.realpathSync(target);
  } catch {
    return void 0;
  }
}
function safeLstat(target) {
  try {
    return fs2.lstatSync(target);
  } catch {
    return void 0;
  }
}
function resolveWorkspacePath(cwd, targetPath) {
  if (!targetPath || targetPath.trim().length === 0) {
    throw new PathConfinementError("Path must not be empty.");
  }
  if (targetPath.includes("\0")) {
    throw new PathConfinementError("Path contains invalid null byte.");
  }
  const absCwd = path2.resolve(cwd);
  const realCwd = safeRealpath(absCwd) ?? absCwd;
  const resolved = path2.resolve(absCwd, targetPath);
  if (!isPathInside(absCwd, resolved)) {
    throw new PathConfinementError(
      `Path escapes connected workspace: "${targetPath}" resolves outside "${absCwd}".`
    );
  }
  let probe = resolved;
  while (true) {
    const lst = safeLstat(probe);
    if (lst) {
      if (lst.isSymbolicLink()) {
        const realProbe = safeRealpath(probe);
        if (realProbe) {
          if (!isPathInside(realCwd, realProbe)) {
            throw new PathConfinementError(
              `Symlink traversal outside workspace rejected: "${targetPath}" -> "${realProbe}".`
            );
          }
        } else {
          let linkTarget;
          try {
            linkTarget = fs2.readlinkSync(probe);
          } catch {
            throw new PathConfinementError(`Unreadable symlink rejected: "${targetPath}".`);
          }
          const resolvedLink = path2.resolve(path2.dirname(probe), linkTarget);
          if (!isPathInside(realCwd, resolvedLink) && !isPathInside(absCwd, resolvedLink)) {
            throw new PathConfinementError(
              `Dangling symlink escapes workspace: "${targetPath}" -> "${resolvedLink}".`
            );
          }
        }
      } else {
        const realProbe = safeRealpath(probe);
        if (realProbe && !isPathInside(realCwd, realProbe)) {
          throw new PathConfinementError(
            `Resolved real path escapes workspace: "${targetPath}" -> "${realProbe}".`
          );
        }
      }
      break;
    }
    const parent = path2.dirname(probe);
    if (parent === probe || !isPathInside(absCwd, parent)) {
      break;
    }
    probe = parent;
  }
  return {
    absPath: resolved,
    displayPath: toDisplayPath(absCwd, resolved)
  };
}

// src/utils/process-tree.ts
import { spawn, spawnSync } from "node:child_process";
var GENERIC_SIGTERM_TO_SIGKILL_MS = 750;
var POSIX_PROCESS_LOOKUP_TIMEOUT_MS = 500;
var BASH_SIGTERM_TO_SIGKILL_MS = 1500;
async function signalPosixProcessTree(rootPid, signal) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return;
  await killPosixProcessTree(rootPid, signal).catch(() => void 0);
}
function terminateGenericPosixProcessGroup(child) {
  if (!child.pid) {
    try {
      child.kill("SIGTERM");
    } catch {
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
    }
  }
  setTimeout(() => {
    if (!child.pid || !isPosixProcessGroupAlive(child.pid)) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }
  }, GENERIC_SIGTERM_TO_SIGKILL_MS).unref();
}
function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
async function terminatePidTree(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (platform === "win32") {
    await new Promise((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
      killer.once("error", () => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
        }
        resolve();
      });
      killer.once("close", () => resolve());
    });
    return;
  }
  await signalPosixProcessTree(pid, "SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
      }
      void signalPosixProcessTree(pid, "SIGKILL").then(resolve);
    }, BASH_SIGTERM_TO_SIGKILL_MS);
    timer.unref?.();
  });
}
function terminatePidTreeSync(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (platform === "win32") {
    const res = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 5e3
    });
    if (res.error) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
    }
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
}
function terminateProcessTree(child, useBashProcessTreeStop = true, platform = process.platform) {
  if (!child.pid) {
    try {
      child.kill("SIGTERM");
    } catch {
    }
    return Promise.resolve();
  }
  if (platform === "win32") {
    return terminatePidTree(child.pid, platform);
  }
  if (!useBashProcessTreeStop) {
    terminateGenericPosixProcessGroup(child);
    return Promise.resolve();
  }
  return terminatePidTree(child.pid, platform);
}
function isPosixProcessGroupAlive(processGroupId) {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
async function killPosixProcessTree(rootPid, signal) {
  const descendants = await collectPosixDescendantPids(rootPid);
  try {
    process.kill(-rootPid, signal);
  } catch {
    try {
      process.kill(rootPid, signal);
    } catch {
    }
  }
  for (const pid of descendants) {
    try {
      process.kill(pid, signal);
    } catch {
    }
  }
}
async function collectPosixDescendantPids(rootPid) {
  let stdout;
  try {
    stdout = await Promise.race([
      readPosixProcessTable(),
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(""), POSIX_PROCESS_LOOKUP_TIMEOUT_MS);
        timer.unref?.();
      })
    ]);
  } catch {
    return /* @__PURE__ */ new Set();
  }
  const childrenByParent = /* @__PURE__ */ new Map();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    const children = childrenByParent.get(parentPid) ?? [];
    children.push(pid);
    childrenByParent.set(parentPid, children);
  }
  const descendants = /* @__PURE__ */ new Set();
  const queue = [rootPid];
  while (queue.length > 0) {
    const parentPid = queue.shift();
    for (const pid of childrenByParent.get(parentPid) ?? []) {
      if (pid <= 1 || pid === rootPid || descendants.has(pid)) continue;
      descendants.add(pid);
      queue.push(pid);
    }
  }
  return descendants;
}
function readPosixProcessTable() {
  return new Promise((resolve, reject) => {
    let processTable;
    try {
      processTable = spawn("ps", ["-A", "-o", "pid=", "-o", "ppid="], {
        cwd: "/",
        stdio: ["ignore", "pipe", "ignore"]
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    processTable.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    processTable.once("error", reject);
    processTable.once("close", () => resolve(stdout));
  });
}

// src/utils/job-store.ts
function getJobsDir(cwd) {
  return path3.join(getStateDir(cwd), "jobs");
}
function getJobDir(cwd, jobId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid job id: "${jobId}"`);
  }
  return path3.join(getJobsDir(cwd), jobId);
}
function getJobMetaPath(cwd, jobId) {
  return path3.join(getJobDir(cwd, jobId), "meta.json");
}
function getJobLogPath(cwd, jobId) {
  return path3.join(getJobDir(cwd, jobId), "output.log");
}
function getJobExitPath(cwd, jobId) {
  return path3.join(getJobDir(cwd, jobId), "exit.json");
}
function allocateJob(cwd, command, executionMode, maxRunMs) {
  const id = `job-${Date.now().toString(36)}-${crypto2.randomBytes(3).toString("hex")}`;
  const jobDir = getJobDir(cwd, id);
  fs3.mkdirSync(jobDir, { recursive: true });
  const logAbs = getJobLogPath(cwd, id);
  fs3.writeFileSync(logAbs, "");
  const startedAt = /* @__PURE__ */ new Date();
  const meta = {
    id,
    command,
    cwd: path3.resolve(cwd),
    status: "starting",
    executionMode,
    startedAt: startedAt.toISOString(),
    deadlineAt: new Date(startedAt.getTime() + maxRunMs).toISOString(),
    logPath: toDisplayPath(cwd, logAbs),
    outputBytes: 0,
    lastReadOffset: 0,
    consecutiveEmptyPolls: 0,
    maxRunMs
  };
  saveJobMeta(cwd, meta);
  return meta;
}
function saveJobMeta(cwd, meta) {
  const metaPath = getJobMetaPath(cwd, meta.id);
  atomicWriteBufferSync(metaPath, Buffer.from(JSON.stringify(meta, null, 2) + "\n", "utf8"));
}
function loadJobMeta(cwd, jobId) {
  let metaPath;
  try {
    metaPath = getJobMetaPath(cwd, jobId);
  } catch {
    return void 0;
  }
  if (!fs3.existsSync(metaPath)) return void 0;
  try {
    return JSON.parse(fs3.readFileSync(metaPath, "utf8"));
  } catch {
    return void 0;
  }
}
function isTerminalJobStatus(status) {
  return status === "succeeded" || status === "failed" || status === "timed_out" || status === "canceled" || status === "lost";
}
function reconcileJobMeta(cwd, meta) {
  let updated = { ...meta };
  let dirty = false;
  const logAbs = getJobLogPath(cwd, meta.id);
  if (fs3.existsSync(logAbs)) {
    try {
      const sz = fs3.statSync(logAbs).size;
      if (sz !== updated.outputBytes) {
        updated.outputBytes = sz;
        dirty = true;
      }
    } catch {
    }
  }
  const exitPath = getJobExitPath(cwd, meta.id);
  if (!isTerminalJobStatus(updated.status) && fs3.existsSync(exitPath)) {
    try {
      const exitInfo = JSON.parse(fs3.readFileSync(exitPath, "utf8"));
      if (exitInfo.status) updated.status = exitInfo.status;
      if (exitInfo.exitCode !== void 0) updated.exitCode = exitInfo.exitCode;
      if (exitInfo.endedAt) updated.endedAt = exitInfo.endedAt;
      if (exitInfo.durationMs !== void 0) updated.durationMs = exitInfo.durationMs;
      if (updated.completionOrigin !== "foreground") {
        updated.unreadCompleted = true;
      }
      dirty = true;
    } catch {
    }
  }
  if (!isTerminalJobStatus(updated.status)) {
    const workerAlive = isPidAlive(updated.workerPid);
    const childAlive = isPidAlive(updated.childPid);
    const ageMs = Date.now() - Date.parse(updated.startedAt);
    if (updated.workerPid !== void 0 && !workerAlive && !childAlive || updated.workerPid === void 0 && ageMs > 5e3) {
      updated.status = "lost";
      updated.endedAt = updated.endedAt ?? (/* @__PURE__ */ new Date()).toISOString();
      updated.durationMs = updated.durationMs ?? Math.max(0, ageMs);
      updated.unreadCompleted = true;
      dirty = true;
    }
  }
  if (dirty) {
    try {
      saveJobMeta(cwd, updated);
    } catch {
    }
  }
  return updated;
}
function listJobs(cwd) {
  const dir = getJobsDir(cwd);
  if (!fs3.existsSync(dir)) return [];
  let entries;
  try {
    entries = fs3.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const loaded = loadJobMeta(cwd, entry.name);
    if (!loaded) continue;
    jobs.push(reconcileJobMeta(cwd, loaded));
  }
  jobs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return jobs;
}
function summarizeActiveAndUnreadJobs(cwd) {
  const all = listJobs(cwd);
  const running = all.filter((j) => j.status === "running" || j.status === "starting");
  const unreadCompleted = all.filter(
    (j) => isTerminalJobStatus(j.status) && j.unreadCompleted === true
  );
  return { running, unreadCompleted };
}

// src/utils/output.ts
import crypto3 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
function utf8Bytes(value) {
  return Buffer.byteLength(value, "utf8");
}
function countLogicalLines(text) {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, "\n");
  const split = normalized.split("\n");
  return split[split.length - 1] === "" ? split.length - 1 : split.length;
}
function dropTrailingHighSurrogate(value) {
  if (value.length === 0) return value;
  const last = value.charCodeAt(value.length - 1);
  return last >= 55296 && last <= 56319 ? value.slice(0, -1) : value;
}
function dropLeadingLowSurrogate(value) {
  if (value.length === 0) return value;
  const first = value.charCodeAt(0);
  return first >= 56320 && first <= 57343 ? value.slice(1) : value;
}
function truncateUtf8(value, maxBytes) {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 192) === 128) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}
function truncateUtf8Tail(value, maxBytes) {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) return value;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 192) === 128) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}
var TRUE_BOOLEAN_STRINGS = /* @__PURE__ */ new Set(["true", "1", "yes", "on"]);
var FALSE_BOOLEAN_STRINGS = /* @__PURE__ */ new Set(["false", "0", "no", "off", ""]);
function semanticBoolean(value, fallback = false) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return fallback;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (TRUE_BOOLEAN_STRINGS.has(normalized)) return true;
    if (FALSE_BOOLEAN_STRINGS.has(normalized)) return false;
  }
  return fallback;
}
function extractFencedJsonCandidate(text) {
  const match = text.trim().match(/^```[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i);
  return match?.[1]?.trim();
}
function parseJsonStringValue(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "string" && parsed.trim().length > 0 ? parsed.trim() : void 0;
  } catch {
    return void 0;
  }
}
function collectJsonObjectCandidates(text) {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  const candidates = [trimmed];
  const stringValue = parseJsonStringValue(trimmed);
  if (stringValue) candidates.push(stringValue);
  const fenced = extractFencedJsonCandidate(trimmed);
  if (fenced) candidates.push(fenced);
  if (stringValue) {
    const fencedStringValue = extractFencedJsonCandidate(stringValue);
    if (fencedStringValue) candidates.push(fencedStringValue);
  }
  return candidates;
}
function parseResilientJson(rawText) {
  const cleaned = rawText.replace(/^\uFEFF/, "").trim();
  if (cleaned.length === 0) {
    return {};
  }
  for (const candidate of collectJsonObjectCandidates(cleaned)) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed === null) {
        throw new Error("JSON payload cannot be null.");
      }
      if (typeof parsed === "string") {
        const inner = parsed.trim();
        if (inner.startsWith("{") || inner.startsWith("[")) {
          try {
            const innerParsed = JSON.parse(inner);
            if (innerParsed !== null && typeof innerParsed === "object") {
              return innerParsed;
            }
          } catch {
          }
        }
      }
      if (typeof parsed === "object") {
        return parsed;
      }
    } catch {
    }
  }
  const firstObj = cleaned.indexOf("{");
  const lastObj = cleaned.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
    } catch {
    }
  }
  const firstArr = cleaned.indexOf("[");
  const lastArr = cleaned.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
    } catch {
    }
  }
  return JSON.parse(cleaned);
}
function coerceReadInput(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {};
  }
  const next = { ...input };
  for (const key of ["offset", "limit", "length"]) {
    const val = next[key];
    if (Array.isArray(val) && val.length === 1) next[key] = val[0];
  }
  for (const key of ["offset", "limit", "length"]) {
    const val = next[key];
    if (typeof val === "string" && /^[-+]?\d+(\.\d+)?$/.test(val.trim())) {
      next[key] = Number(val.trim());
    }
  }
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  if (isNum(next.offset) && next.offset < 0) delete next.offset;
  if (isNum(next.limit) && next.limit <= 0) delete next.limit;
  if ("length" in next) {
    if (!("limit" in next) && isNum(next.length) && next.length > 0) {
      next.limit = next.length;
    }
    delete next.length;
  }
  const rawPath = next.path ?? next.file_path ?? next.filePath;
  return {
    path: typeof rawPath === "string" ? rawPath : void 0,
    offset: isNum(next.offset) ? Math.floor(next.offset) : void 0,
    limit: isNum(next.limit) ? Math.floor(next.limit) : void 0,
    noDedup: next.noDedup !== void 0 || next.no_dedup !== void 0 ? semanticBoolean(next.noDedup ?? next.no_dedup, false) : void 0
  };
}
function levenshteinDistance(left, right) {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;
  let prev = new Array(right.length + 1);
  let curr = new Array(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) prev[j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    curr[0] = i;
    const lc = left.charCodeAt(i - 1);
    for (let j = 1; j <= right.length; j += 1) {
      const cost = lc === right.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[right.length];
}
function suggestClosestNames(target, candidates, maxDistance = 3, maxResults = 5) {
  const lower = target.toLowerCase();
  const scored = [];
  for (const cand of candidates) {
    const dist = levenshteinDistance(lower, cand.toLowerCase());
    if (dist <= maxDistance) {
      scored.push({ name: cand, dist });
    }
  }
  scored.sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name));
  return scored.slice(0, maxResults).map((s) => s.name);
}
function cutMiddleString(value, maxChars) {
  if (value.length <= maxChars) return { value, cut: false };
  if (value.length <= 160 && !/\s/.test(value)) {
    return { value, cut: false };
  }
  const keep = Math.max(16, Math.floor((maxChars - 24) / 2));
  const omitted = value.length - keep * 2;
  if (omitted <= 12) return { value, cut: false };
  return {
    value: `${value.slice(0, keep)}\u2026[${omitted} chars cut]\u2026${value.slice(value.length - keep)}`,
    cut: true
  };
}
function transformJsonForShorten(node, limits, stats, depth = 0) {
  if (node === null || typeof node === "boolean" || typeof node === "number") {
    return node;
  }
  if (typeof node === "string") {
    const res = cutMiddleString(node, limits.maxStringChars);
    if (res.cut) stats.cutStrings += 1;
    return res.value;
  }
  if (Array.isArray(node)) {
    if (depth >= limits.maxDepth) {
      stats.collapsedValues += 1;
      return `[array of ${node.length} items]`;
    }
    if (node.length <= limits.maxArrayItems) {
      return node.map((item) => transformJsonForShorten(item, limits, stats, depth + 1));
    }
    const keepHead = Math.max(1, Math.ceil(limits.maxArrayItems / 2));
    const keepTail = Math.max(1, limits.maxArrayItems - keepHead);
    const omittedStart = keepHead;
    const omittedEnd = node.length - keepTail - 1;
    const omittedCount = omittedEnd - omittedStart + 1;
    stats.omittedItems += omittedCount;
    return [
      ...node.slice(0, keepHead).map((item) => transformJsonForShorten(item, limits, stats, depth + 1)),
      `\u2026[${omittedCount} items omitted: index ${omittedStart}\u2013${omittedEnd}]\u2026`,
      ...node.slice(node.length - keepTail).map((item) => transformJsonForShorten(item, limits, stats, depth + 1))
    ];
  }
  if (typeof node === "object") {
    const entries = Object.entries(node);
    if (depth >= limits.maxDepth) {
      stats.collapsedValues += 1;
      return `[object with ${entries.length} keys]`;
    }
    const out = {};
    if (entries.length <= limits.maxObjectKeys) {
      for (const [k, v] of entries) {
        out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
      }
      return out;
    }
    const keepHead = Math.max(1, Math.ceil(limits.maxObjectKeys / 2));
    const keepTail = Math.max(1, limits.maxObjectKeys - keepHead);
    const omittedCount = entries.length - keepHead - keepTail;
    stats.omittedKeys += omittedCount;
    for (const [k, v] of entries.slice(0, keepHead)) {
      out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
    }
    out["\u2026"] = `[${omittedCount} keys omitted]`;
    for (const [k, v] of entries.slice(entries.length - keepTail)) {
      out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
    }
    return out;
  }
  return String(node);
}
function shortenStructuredJson(rawText, budgetBytes) {
  if (utf8Bytes(rawText) <= budgetBytes) {
    return { text: rawText, shortened: false, isJson: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      text: truncateUtf8(rawText, budgetBytes),
      shortened: true,
      isJson: false
    };
  }
  const presets = [
    { maxStringChars: 240, maxArrayItems: 1e3, maxObjectKeys: 1e3, maxDepth: 12 },
    { maxStringChars: 96, maxArrayItems: 1e3, maxObjectKeys: 1e3, maxDepth: 12 },
    { maxStringChars: 64, maxArrayItems: 12, maxObjectKeys: 1e3, maxDepth: 10 },
    { maxStringChars: 48, maxArrayItems: 6, maxObjectKeys: 20, maxDepth: 8 },
    { maxStringChars: 48, maxArrayItems: 2, maxObjectKeys: 8, maxDepth: 4 }
  ];
  for (const limits of presets) {
    const stats = {
      cutStrings: 0,
      omittedItems: 0,
      omittedKeys: 0,
      collapsedValues: 0
    };
    const transformed = transformJsonForShorten(parsed, limits, stats);
    const rendered = JSON.stringify(transformed, null, 2);
    if (utf8Bytes(rendered) <= budgetBytes) {
      const parts = [];
      if (stats.cutStrings > 0) parts.push(`${stats.cutStrings} long strings middle-cut`);
      if (stats.omittedItems > 0) parts.push(`${stats.omittedItems} array items elided`);
      if (stats.omittedKeys > 0) parts.push(`${stats.omittedKeys} object keys omitted`);
      if (stats.collapsedValues > 0) parts.push(`${stats.collapsedValues} nested values collapsed`);
      return {
        text: rendered,
        shortened: true,
        isJson: true,
        summary: parts.length > 0 ? parts.join(", ") : "structured JSON compacted"
      };
    }
  }
  const indented = JSON.stringify(parsed, null, 2);
  return {
    text: truncateUtf8(indented, budgetBytes),
    shortened: true,
    isJson: true,
    summary: "head truncated after structured shortening exceeded budget"
  };
}
function spillOutputToArtifact(cwd, kind, content, previewBytes = 2048) {
  const artifactsDir = getArtifactsDir(cwd);
  fs4.mkdirSync(artifactsDir, { recursive: true });
  const ts = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const rand = crypto3.randomBytes(3).toString("hex");
  const safeKind = kind.replace(/[^a-zA-Z0-9_-]/g, "_");
  let savedText = content;
  let ext = "txt";
  let isJson = false;
  try {
    const trimmed = content.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      savedText = JSON.stringify(parsed, null, 2) + "\n";
      ext = "json";
      isJson = true;
    }
  } catch {
  }
  const artifactId = `${safeKind}-${ts}-${rand}`;
  const artifactPath = path4.join(artifactsDir, `${artifactId}.${ext}`);
  atomicWriteBufferSync(artifactPath, Buffer.from(savedText, "utf8"));
  const displayPath = toDisplayPath(cwd, artifactPath);
  const totalBytes = utf8Bytes(savedText);
  const totalLines = countLogicalLines(savedText);
  let preview;
  let previewNote = `first ${previewBytes} bytes`;
  if (isJson) {
    const shortened = shortenStructuredJson(savedText, previewBytes);
    preview = shortened.text;
    if (shortened.summary) previewNote = shortened.summary;
  } else {
    preview = truncateUtf8(savedText, previewBytes);
  }
  const output = [
    `<persisted-output id="${artifactId}" path="${displayPath}" bytes="${totalBytes}" lines="${totalLines}">`,
    `Output exceeded inline budget (${totalBytes} bytes, ${totalLines} lines). Full output saved to ${displayPath} (${previewNote}).`,
    `Read more via: gwh artifact read ${artifactId} --offset 1 --limit 120`,
    `--- preview ---`,
    preview,
    `</persisted-output>`
  ].join("\n");
  return { artifactId, artifactPath, displayPath, totalBytes, output };
}
function formatErrorWithHeadTail(text, headBytes = 5 * 1024, tailBytes = 5 * 1024) {
  const totalBytes = utf8Bytes(text);
  if (totalBytes <= headBytes + tailBytes + 64) {
    return text;
  }
  const head = dropTrailingHighSurrogate(truncateUtf8(text, headBytes));
  const tail = dropLeadingLowSurrogate(truncateUtf8Tail(text, tailBytes));
  let omittedChars = Math.max(0, text.length - head.length - tail.length);
  const middle = text.slice(head.length, text.length - tail.length);
  for (const match of middle.matchAll(/\.\.\. \[(\d+) characters truncated\] \.\.\./g)) {
    const recorded = match[1].length <= 15 ? Number(match[1]) : Number.NaN;
    if (Number.isSafeInteger(recorded) && recorded >= match[0].length) {
      omittedChars += recorded - match[0].length;
    }
  }
  return `${head}
... [${omittedChars} characters truncated] ...
${tail}`;
}
function readStdinText(ctx) {
  if (ctx.stdinText !== void 0) {
    return ctx.stdinText;
  }
  if (process.stdin.isTTY) {
    return "";
  }
  const raw = fs4.readFileSync(0, "utf8");
  ctx.stdinText = raw;
  return raw;
}
function extractFlagValue(args, longFlag, shortFlag) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === longFlag || shortFlag && arg === shortFlag) {
      return args[i + 1];
    }
    if (arg.startsWith(`${longFlag}=`)) {
      return arg.slice(longFlag.length + 1);
    }
  }
  return void 0;
}
function extractAllFlagValues(args, longFlag, shortFlag) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === longFlag || shortFlag && arg === shortFlag) {
      if (i + 1 < args.length) {
        values.push(args[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith(`${longFlag}=`)) {
      values.push(arg.slice(longFlag.length + 1));
    }
  }
  return values;
}
function hasFlag(args, longFlag, shortFlag) {
  return args.some((a) => a === longFlag || shortFlag !== void 0 && a === shortFlag);
}
function getPositionalArgs(args, valueFlags) {
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    positionals.push(arg);
  }
  return positionals;
}
function loadPayloadInput(args, ctx, options) {
  const argsFile = extractFlagValue(args, "--args-file");
  if (argsFile !== void 0) {
    if (argsFile === "-") {
      return { raw: readStdinText(ctx).replace(/^\uFEFF/, ""), source: "stdin" };
    }
    const { absPath } = resolveWorkspacePath(ctx.cwd, argsFile);
    if (!fs4.existsSync(absPath)) {
      throw new Error(`--args-file not found: ${argsFile}`);
    }
    const raw = fs4.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "");
    return { raw, source: "args-file" };
  }
  if (hasFlag(args, "--stdin")) {
    return { raw: readStdinText(ctx).replace(/^\uFEFF/, ""), source: "stdin" };
  }
  if (options?.fallbackToPipedStdin && !process.stdin.isTTY) {
    const raw = readStdinText(ctx).replace(/^\uFEFF/, "");
    if (raw.length > 0) {
      return { raw, source: "stdin" };
    }
  }
  return { raw: "", source: "none" };
}
function loadJsonPayload(args, ctx, options) {
  const payload = loadPayloadInput(args, ctx, options);
  if (payload.source === "none" || payload.raw.trim().length === 0) {
    throw new Error("Expected JSON payload via --stdin or --args-file <path|->.");
  }
  try {
    return parseResilientJson(payload.raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON payload from ${payload.source}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// src/commands/media.ts
import { spawnSync as spawnSync3 } from "node:child_process";
import fs6 from "node:fs";
import path8 from "node:path";

// src/commands/search.ts
import { spawn as spawn2, spawnSync as spawnSync2 } from "node:child_process";
import fs5 from "node:fs";
import path7 from "node:path";

// src/utils/budget.ts
function sliceUtf8Bytes(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const unitLen = cp > 65535 ? 2 : 1;
    const chBytes = cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
    if (bytes + chBytes > limit) break;
    bytes += chBytes;
    i += unitLen;
    endIndex = i;
  }
  return text.slice(0, endIndex);
}
function sliceUtf8BytesTail(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  let bytes = 0;
  let startIndex = text.length;
  for (let i = text.length; i > 0; ) {
    let unitLen = 1;
    let cp;
    const code = text.charCodeAt(i - 1);
    if (i >= 2 && code >= 56320 && code <= 57343 && text.charCodeAt(i - 2) >= 55296 && text.charCodeAt(i - 2) <= 56319) {
      unitLen = 2;
      cp = text.codePointAt(i - 2);
    } else {
      cp = code;
    }
    const chBytes = cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
    if (bytes + chBytes > limit) break;
    bytes += chBytes;
    i -= unitLen;
    startIndex = i;
  }
  return text.slice(startIndex);
}
function truncateHeadTailWithByteNotice(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= limit) return text;
  if (limit < 120) {
    return truncateWithByteNotice(text, limit);
  }
  const maxMarkerBytes = Buffer.byteLength(
    `
... [truncated: folded ${totalBytes} middle bytes; total ${totalBytes} bytes] ...
`,
    "utf8"
  );
  const contentBytes = limit - maxMarkerBytes;
  if (contentBytes < 40) {
    return truncateWithByteNotice(text, limit);
  }
  const headBudget = Math.max(16, Math.floor(contentBytes * 0.38));
  const tailBudget = Math.max(24, contentBytes - headBudget);
  let head = sliceUtf8Bytes(text, headBudget);
  const lastNewline = head.lastIndexOf("\n");
  if (lastNewline > 0 && Buffer.byteLength(head.slice(0, lastNewline), "utf8") > headBudget * 0.5) {
    head = head.slice(0, lastNewline);
  }
  let tail = sliceUtf8BytesTail(text, tailBudget);
  const firstNewline = tail.indexOf("\n");
  if (firstNewline !== -1 && Buffer.byteLength(tail.slice(firstNewline + 1), "utf8") > tailBudget * 0.5) {
    tail = tail.slice(firstNewline + 1);
  }
  const headBytes = Buffer.byteLength(head, "utf8");
  const tailBytes = Buffer.byteLength(tail, "utf8");
  const omittedBytes = Math.max(1, totalBytes - headBytes - tailBytes);
  const marker = `
... [truncated: folded ${omittedBytes} middle bytes; total ${totalBytes} bytes] ...
`;
  const result = `${head}${marker}${tail}`;
  return Buffer.byteLength(result, "utf8") <= limit ? result : truncateWithByteNotice(result, limit);
}
function truncateWithByteNotice(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= limit) return text;
  if (limit < 56) {
    if (limit <= 3) return sliceUtf8Bytes(text, limit);
    return `${sliceUtf8Bytes(text, limit - 3)}...`;
  }
  const maxNoticeBytes = Buffer.byteLength(
    `
... [truncated: showed ${totalBytes} of ${totalBytes} bytes]`,
    "utf8"
  );
  const cutoffBytes = Math.max(0, limit - maxNoticeBytes);
  if (cutoffBytes < 8) {
    return `${sliceUtf8Bytes(text, limit - 3)}...`;
  }
  let slice = sliceUtf8Bytes(text, cutoffBytes);
  const lastNewline = slice.lastIndexOf("\n");
  if (lastNewline > 0 && Buffer.byteLength(slice.slice(0, lastNewline), "utf8") > cutoffBytes * 0.6) {
    slice = slice.slice(0, lastNewline);
  }
  const shownBytes = Buffer.byteLength(slice, "utf8");
  const result = `${slice}
... [truncated: showed ${shownBytes} of ${totalBytes} bytes]`;
  return Buffer.byteLength(result, "utf8") <= limit ? result : sliceUtf8Bytes(result, limit);
}
function sliceSafeChars(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const limit = Math.trunc(maxChars);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  let end = limit;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 55296 && lastCode <= 56319) {
    end -= 1;
  }
  return text.slice(0, end);
}
function sliceSafeCharsTail(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const limit = Math.trunc(maxChars);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  let start = text.length - limit;
  if (start < text.length) {
    const firstCode = text.charCodeAt(start);
    if (firstCode >= 56320 && firstCode <= 57343) {
      start += 1;
    }
  }
  return text.slice(start);
}
function truncateHeadTailWithNotice(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const limit = Math.trunc(maxChars);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  if (limit < 120) {
    return truncateWithNotice(text, limit);
  }
  const maxMarkerLen = `
... [truncated: folded ${text.length} middle chars; total ${text.length} chars] ...
`.length;
  const contentBudget = limit - maxMarkerLen;
  if (contentBudget < 40) {
    return truncateWithNotice(text, limit);
  }
  const headBudget = Math.max(16, Math.floor(contentBudget * 0.38));
  const tailBudget = Math.max(24, contentBudget - headBudget);
  let head = sliceSafeChars(text, headBudget);
  const lastNewline = head.lastIndexOf("\n");
  if (lastNewline > headBudget * 0.5) {
    head = head.slice(0, lastNewline);
  }
  let tail = sliceSafeCharsTail(text, tailBudget);
  const firstNewline = tail.indexOf("\n");
  if (firstNewline !== -1 && tail.length - (firstNewline + 1) > tailBudget * 0.5) {
    tail = tail.slice(firstNewline + 1);
  }
  const omittedChars = Math.max(1, text.length - head.length - tail.length);
  const marker = `
... [truncated: folded ${omittedChars} middle chars; total ${text.length} chars] ...
`;
  const result = `${head}${marker}${tail}`;
  return result.length <= limit ? result : truncateWithNotice(result, limit);
}
function truncateWithNotice(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const limit = Math.trunc(maxChars);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  if (limit < 48) {
    if (limit <= 3) return sliceSafeChars(text, limit);
    return `${sliceSafeChars(text, limit - 3)}...`;
  }
  const maxNoticeLen = `
... [truncated: showed ${text.length} of ${text.length} chars]`.length;
  const cutoff = Math.max(0, limit - maxNoticeLen);
  if (cutoff < 8) {
    return `${sliceSafeChars(text, limit - 3)}...`;
  }
  let slice = sliceSafeChars(text, cutoff);
  const lastNewline = slice.lastIndexOf("\n");
  if (lastNewline > cutoff * 0.6) {
    slice = slice.slice(0, lastNewline);
  }
  const result = `${slice}
... [truncated: showed ${slice.length} of ${text.length} chars]`;
  return result.length <= limit ? result : sliceSafeChars(result, limit);
}
function computeWaterFillBudgets(sizes, totalBudget) {
  if (sizes.length === 0) return [];
  const budgets = new Array(sizes.length).fill(0);
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) return budgets;
  let remainingBudget = Math.trunc(totalBudget);
  if (remainingBudget <= 0) return budgets;
  const order = sizes.map((raw, idx) => ({
    idx,
    size: Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0
  })).sort((a, b) => a.size - b.size || a.idx - b.idx);
  for (let i = 0; i < order.length; i++) {
    const remainingCount = order.length - i;
    const share = Math.floor(remainingBudget / remainingCount);
    const item = order[i];
    if (item.size <= share) {
      budgets[item.idx] = item.size;
      remainingBudget -= item.size;
    } else {
      for (let j = i; j < order.length; j++) {
        const rem = order.length - j;
        const alloc = Math.floor(remainingBudget / rem);
        budgets[order[j].idx] = alloc;
        remainingBudget -= alloc;
      }
      break;
    }
  }
  return budgets;
}
function fitSectionsToBudget(sections, maxChars, separator = "\n\n", truncateMode = "head") {
  if (sections.length === 0 || !Number.isFinite(maxChars) || maxChars <= 0) return "";
  const truncateChar = truncateMode === "head-tail" ? truncateHeadTailWithNotice : truncateWithNotice;
  const joined = sections.join(separator);
  if (joined.length <= maxChars) return joined;
  const sepTotal = separator.length * (sections.length - 1);
  if (sepTotal >= maxChars) {
    return truncateChar(joined, maxChars);
  }
  const budgets = computeWaterFillBudgets(
    sections.map((s) => s.length),
    maxChars - sepTotal
  );
  const fitted = sections.map((sec, idx) => truncateChar(sec, budgets[idx] ?? 0)).join(separator);
  return fitted.length <= maxChars ? fitted : truncateChar(fitted, maxChars);
}
function fitSectionsToByteBudget(sections, maxChars, maxBytes, separator = "\n\n", truncateMode = "head") {
  const truncateBytes = truncateMode === "head-tail" ? truncateHeadTailWithByteNotice : truncateWithByteNotice;
  const charFitted = fitSectionsToBudget(sections, maxChars, separator, truncateMode);
  if (maxBytes === void 0) {
    return charFitted;
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  if (Buffer.byteLength(charFitted, "utf8") <= maxBytes) {
    return charFitted;
  }
  const sepBytes = Buffer.byteLength(separator, "utf8") * (sections.length - 1);
  if (sepBytes >= maxBytes) {
    return truncateBytes(charFitted, maxBytes);
  }
  const byteBudgets = computeWaterFillBudgets(
    sections.map((s) => Buffer.byteLength(s, "utf8")),
    maxBytes - sepBytes
  );
  const byteFittedSections = sections.map(
    (sec, idx) => truncateBytes(sec, byteBudgets[idx] ?? 0)
  );
  let fitted = byteFittedSections.join(separator);
  if (fitted.length > maxChars) {
    fitted = fitSectionsToBudget(byteFittedSections, maxChars, separator, truncateMode);
  }
  return Buffer.byteLength(fitted, "utf8") <= maxBytes ? fitted : truncateBytes(fitted, maxBytes);
}

// src/utils/skeleton.ts
import path6 from "node:path";

// src/utils/symbols.ts
import path5 from "node:path";
function isSpaceCode(code) {
  return code === 32 || code === 9 || code === 13 || code === 10 || code === 12 || code === 11;
}
function isIdentPartCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95;
}
function isIdentLeadCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95;
}
var CPP_OP_CHARS = "+-*/%^&|~!=<>[]";
function isCppOpCharCode(code) {
  return CPP_OP_CHARS.includes(String.fromCharCode(code));
}
function createCLikeScanState() {
  return {
    inBlockComment: false,
    rawStringDelim: null,
    inVerbatimString: false,
    inPreprocessorCont: false
  };
}
function scanCLikeLine(line, state) {
  let code = "";
  const codeCols = [];
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  if (state.inPreprocessorCont) {
    const trimmedEnd = line.trimEnd();
    state.inPreprocessorCont = trimmedEnd.endsWith("\\");
    return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: true };
  }
  if (!state.inBlockComment && state.rawStringDelim === null && !state.inVerbatimString) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) {
      state.inPreprocessorCont = line.trimEnd().endsWith("\\");
      return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: true };
    }
  }
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        code += " ";
        codeCols.push(i);
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (state.rawStringDelim !== null) {
      const closeSeq = `)${state.rawStringDelim}"`;
      if (ch === ")" && line.startsWith(closeSeq, i)) {
        state.rawStringDelim = null;
        code += '""';
        codeCols.push(i, i);
        i += closeSeq.length;
      } else {
        i++;
      }
      continue;
    }
    if (state.inVerbatimString) {
      if (ch === '"' && next === '"') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        state.inVerbatimString = false;
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") break;
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      code += " ";
      codeCols.push(i);
      i += 2;
      continue;
    }
    if (ch === "R" && next === '"' && (i === 0 || !/\w/.test(line[i - 1]))) {
      const parenPos = line.indexOf("(", i + 2);
      if (parenPos >= 0 && parenPos - (i + 2) <= 16 && /^[A-Za-z0-9_]{0,16}$/.test(line.slice(i + 2, parenPos))) {
        state.rawStringDelim = line.slice(i + 2, parenPos);
        code += '""';
        codeCols.push(i, i);
        i = parenPos + 1;
        continue;
      }
    }
    if (ch === "@" && next === '"' || ch === "$" && next === "@" && line[i + 2] === '"' || ch === "@" && next === "$" && line[i + 2] === '"') {
      state.inVerbatimString = true;
      code += '""';
      codeCols.push(i, i);
      i += ch === "@" && next === '"' ? 2 : 3;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      code += "''";
      codeCols.push(i, i);
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      code += '""';
      codeCols.push(i, i);
      i++;
      continue;
    }
    code += ch;
    codeCols.push(i);
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    i++;
  }
  return { code, codeCols, openBrace, closeBrace, openParen, closeParen, isPreprocessor: false };
}
function findCLikeBlockEnd(lines, startIdx, startFromLineIdx = startIdx, startFromCol = 0) {
  const state = createCLikeScanState();
  let braceDepth = 0;
  let parenDepth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startFromLineIdx; i < maxScan; i++) {
    const rawLine = i === startFromLineIdx ? lines[i].slice(startFromCol) : lines[i];
    const scan = scanCLikeLine(rawLine, state);
    if (scan.isPreprocessor) continue;
    if (scan.openBrace > 0) seenOpen = true;
    braceDepth += scan.openBrace - scan.closeBrace;
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (seenOpen && braceDepth <= 0) {
      return { endLine: i + 1, hasBrace: true, closeLineCode: scan.code };
    }
    if (!seenOpen && braceDepth < 0) {
      return { endLine: Math.max(startIdx + 1, i), hasBrace: false, closeLineCode: "" };
    }
    if (!seenOpen && parenDepth === 0 && scan.code.trimEnd().endsWith(";")) {
      return { endLine: i + 1, hasBrace: false, closeLineCode: scan.code };
    }
    if (!seenOpen && i > startIdx + 40) {
      return { endLine: startIdx + 1, hasBrace: false, closeLineCode: "" };
    }
  }
  return {
    endLine: seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1,
    hasBrace: seenOpen,
    closeLineCode: ""
  };
}
function findCLikeCallableBodyEnd(lines, startIdx, openParenColOnScanCode, firstLineScan, allowCxxInitList) {
  const state = createCLikeScanState();
  let parenDepth = 0;
  let closedParams = false;
  let inInitList = false;
  let initBraceDepth = 0;
  let sawFatArrow = false;
  const maxHeaderLine = Math.min(lines.length, startIdx + 16);
  for (let i = startIdx; i < maxHeaderLine; i++) {
    const scan = i === startIdx ? firstLineScan : scanCLikeLine(lines[i], state);
    if (i > startIdx && scan.isPreprocessor) continue;
    const code = scan.code;
    const codeCols = scan.codeCols;
    const startCol = i === startIdx ? openParenColOnScanCode : 0;
    for (let c = startCol; c < code.length; c++) {
      const ch = code[c];
      const next = code[c + 1];
      if (!closedParams) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") {
          parenDepth--;
          if (parenDepth <= 0) {
            closedParams = true;
            parenDepth = 0;
          }
        }
        continue;
      }
      if (sawFatArrow) {
        if (ch === "{") {
          return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
        }
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === ";" && parenDepth === 0) return i + 1;
        else if (ch === "}" && parenDepth === 0) return null;
        continue;
      }
      if (ch === "=" && next === ">") {
        sawFatArrow = true;
        c++;
        continue;
      }
      if (allowCxxInitList && ch === ":" && next !== ":" && !inInitList) {
        inInitList = true;
        continue;
      }
      if (inInitList) {
        if (ch === "(") {
          parenDepth++;
          continue;
        }
        if (ch === ")") {
          parenDepth = Math.max(0, parenDepth - 1);
          continue;
        }
        if (ch === "{") {
          let prevIdx = c - 1;
          while (prevIdx >= startCol && isSpaceCode(code.charCodeAt(prevIdx))) prevIdx--;
          const prevCh = prevIdx >= startCol ? code[prevIdx] : "";
          if (initBraceDepth > 0 || /[\w>]/.test(prevCh)) {
            initBraceDepth++;
            continue;
          }
          return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
        }
        if (ch === "}" && initBraceDepth > 0) {
          initBraceDepth--;
          continue;
        }
        if ((ch === ";" || ch === "}") && parenDepth === 0 && initBraceDepth === 0) {
          return null;
        }
        continue;
      }
      if (ch === ";" || ch === "}") {
        return null;
      }
      if (ch === "{") {
        return findCLikeBlockEnd(lines, startIdx, i, codeCols[c]).endLine;
      }
    }
  }
  return null;
}
var CLIKE_EXCLUDED_NAMES = new Set(
  "if for while switch catch else do try lock using fixed checked unchecked unsafe foreach when return sizeof alignof decltype typeof nameof static_assert assert new delete throw typedef case requires noexcept".split(
    " "
  )
);
var CLIKE_MODIFIERS = new Set(
  "public private protected internal file static final abstract sealed override virtual inline __inline __forceinline constexpr consteval constinit explicit extern async synchronized native unsafe readonly new partial friend open suspend mutating".split(
    " "
  )
);
function stripLeadingCLikeAttributes(code) {
  let pos = 0;
  const len = code.length;
  while (pos < len) {
    while (pos < len && isSpaceCode(code.charCodeAt(pos))) pos++;
    if (pos >= len) break;
    const ch = code[pos];
    if (ch === "[") {
      let depth = 0;
      let closed = false;
      let k = pos;
      for (; k < len; k++) {
        const c = code[k];
        if (c === "[") depth++;
        else if (c === "]") {
          depth--;
          if (depth === 0) {
            pos = k + 1;
            closed = true;
            break;
          }
        }
      }
      if (!closed) {
        return { rest: "", offset: len };
      }
      continue;
    }
    if (ch === "@") {
      let k = pos + 1;
      if (k >= len || !isIdentLeadCode(code.charCodeAt(k))) break;
      while (k < len && (isIdentPartCode(code.charCodeAt(k)) || code[k] === "." || code[k] === ":")) {
        k++;
      }
      let nextPos = k;
      while (nextPos < len && isSpaceCode(code.charCodeAt(nextPos))) nextPos++;
      if (nextPos < len && code[nextPos] === "(") {
        let pDepth = 0;
        let closed = false;
        for (let m = nextPos; m < len; m++) {
          if (code[m] === "(") pDepth++;
          else if (code[m] === ")") {
            pDepth--;
            if (pDepth === 0) {
              k = m + 1;
              closed = true;
              break;
            }
          }
        }
        if (!closed) {
          return { rest: "", offset: len };
        }
      }
      pos = k;
      continue;
    }
    break;
  }
  return { rest: code.slice(pos), offset: pos };
}
function stripInlineTemplatePrefix(code) {
  const m = /^\s*template\s*</.exec(code);
  if (!m) return { rest: code, offset: 0, stripped: false };
  let angle = 0;
  let paren = 0;
  for (let i = m[0].length - 1; i < code.length; i++) {
    const ch = code[i];
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "<" && paren === 0) angle++;
    else if (ch === ">" && paren === 0) {
      angle--;
      if (angle === 0) {
        return { rest: code.slice(i + 1), offset: i + 1, stripped: true };
      }
    }
  }
  return { rest: "", offset: code.length, stripped: true };
}
function skipTrailingBalancedAngleBackward(code, endIdx, maxSpan = 512) {
  let p = endIdx - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0 || code.charCodeAt(p) !== 62) return p + 1;
  const minP = Math.max(0, p - maxSpan);
  let d = 0;
  for (let k = p; k >= minP; k--) {
    const cc = code.charCodeAt(k);
    if (cc === 62) d++;
    else if (cc === 60) {
      d--;
      if (d === 0) {
        let q = k - 1;
        while (q >= 0 && isSpaceCode(code.charCodeAt(q))) q--;
        return q + 1;
      }
    }
  }
  return p + 1;
}
function matchCppOperatorBackward(code, endIdx) {
  let p = endIdx - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0) return null;
  let opEnd = p + 1;
  let opStart = -1;
  if (code[p] === ")" && p > 0 && code[p - 1] === "(" || code[p] === "]" && p > 0 && code[p - 1] === "[") {
    opStart = p - 1;
  } else if (isCppOpCharCode(code.charCodeAt(p))) {
    const minOp = Math.max(0, p - 4);
    let q = p;
    while (q >= minOp && isCppOpCharCode(code.charCodeAt(q))) q--;
    opStart = q + 1;
  } else {
    return null;
  }
  let kwEnd = opStart - 1;
  while (kwEnd >= 0 && isSpaceCode(code.charCodeAt(kwEnd))) kwEnd--;
  const kwStart = kwEnd - 7;
  if (kwStart < 0) return null;
  if (code.slice(kwStart, kwEnd + 1) !== "operator") return null;
  if (kwStart > 0 && isIdentPartCode(code.charCodeAt(kwStart - 1))) return null;
  if (kwStart > 0 && !isSpaceCode(code.charCodeAt(kwStart - 1))) return null;
  return {
    name: `operator${code.slice(opStart, opEnd)}`,
    nameStart: kwStart
  };
}
function isCallableNameBeforeParen(code, parenIdx) {
  const afterAngleEnd = skipTrailingBalancedAngleBackward(code, parenIdx, 512);
  let p = afterAngleEnd - 1;
  while (p >= 0 && isSpaceCode(code.charCodeAt(p))) p--;
  if (p < 0) return false;
  if (matchCppOperatorBackward(code, p + 1) !== null) {
    return true;
  }
  if (!isIdentPartCode(code.charCodeAt(p))) return false;
  const identEnd = p + 1;
  while (p >= 0 && isIdentPartCode(code.charCodeAt(p))) p--;
  if (p >= 0 && code.charCodeAt(p) === 126) p--;
  const identStart = p + 1;
  const lead = code.charCodeAt(identStart);
  if (!isIdentLeadCode(lead) && lead !== 126) return false;
  const word = code.slice(identStart, identEnd);
  if (word === "operator") {
    if (code[parenIdx + 1] === ")") return false;
    return false;
  }
  return !CLIKE_MODIFIERS.has(word);
}
function matchCLikeCallableHeader(code, inTypeScope, currentTypeName) {
  const trimmed = code.trimStart();
  if (!trimmed || trimmed.startsWith("}") || trimmed.startsWith(";") || trimmed.startsWith(":")) {
    return null;
  }
  let angle = 0;
  let paren = 0;
  let candParenCol = -1;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "<" && paren === 0) angle++;
    else if (ch === ">" && paren === 0 && angle > 0) angle--;
    else if (ch === "(") {
      if (paren === 0 && angle === 0 && isCallableNameBeforeParen(code, i)) {
        candParenCol = i;
        break;
      }
      paren++;
    } else if (ch === ")") {
      paren = Math.max(0, paren - 1);
    }
  }
  if (candParenCol < 0) return null;
  let headEnd = skipTrailingBalancedAngleBackward(code, candParenCol, 512);
  while (headEnd > 0 && isSpaceCode(code.charCodeAt(headEnd - 1))) headEnd--;
  if (headEnd <= 0) return null;
  let rawName = "";
  let nameStart = -1;
  const opBack = matchCppOperatorBackward(code, headEnd);
  if (opBack) {
    rawName = opBack.name;
    nameStart = opBack.nameStart;
  } else {
    let p = headEnd - 1;
    if (!isIdentPartCode(code.charCodeAt(p))) return null;
    while (p >= 0 && isIdentPartCode(code.charCodeAt(p))) p--;
    if (p >= 0 && code.charCodeAt(p) === 126) p--;
    let segStart = p + 1;
    const firstLead = code.charCodeAt(segStart);
    if (!isIdentLeadCode(firstLead) && firstLead !== 126) return null;
    if (firstLead === 126 && (segStart + 1 >= headEnd || !isIdentLeadCode(code.charCodeAt(segStart + 1)))) {
      return null;
    }
    const qualSegments = [code.slice(segStart, headEnd)];
    while (segStart >= 2 && code[segStart - 1] === ":" && code[segStart - 2] === ":") {
      let qEnd = segStart - 2;
      qEnd = skipTrailingBalancedAngleBackward(code, qEnd, 512);
      let q = qEnd - 1;
      if (q < 0 || !isIdentPartCode(code.charCodeAt(q))) break;
      while (q >= 0 && isIdentPartCode(code.charCodeAt(q))) q--;
      const qStart = q + 1;
      if (!isIdentLeadCode(code.charCodeAt(qStart))) break;
      qualSegments.push(code.slice(qStart, qEnd));
      segStart = qStart;
    }
    qualSegments.reverse();
    rawName = qualSegments.join("::");
    nameStart = segStart;
  }
  const parts = rawName.split("::");
  const shortName = parts[parts.length - 1].replace(/^~/, "");
  if (CLIKE_EXCLUDED_NAMES.has(rawName) || CLIKE_EXCLUDED_NAMES.has(shortName)) {
    return null;
  }
  let rem = code.slice(0, nameStart).trim();
  while (rem) {
    const strippedAttr = stripLeadingCLikeAttributes(rem);
    if (strippedAttr.offset > 0) {
      rem = strippedAttr.rest.trimStart();
      continue;
    }
    const modMatch = /^([A-Za-z_]\w*)\b\s*(?:"C"\s*)?/.exec(rem);
    if (modMatch && modMatch[1] && CLIKE_MODIFIERS.has(modMatch[1])) {
      rem = rem.slice(modMatch[0].length).trimStart();
      continue;
    }
    break;
  }
  const isDestructor = rawName.startsWith("~") || rawName.includes("::~");
  const isQualifiedCtor = !isDestructor && parts.length >= 2 && parts[parts.length - 1] === parts[parts.length - 2];
  const isInClassCtor = !isDestructor && inTypeScope && currentTypeName !== null && rawName === currentTypeName;
  if (rem.length === 0) {
    if (!isDestructor && !isQualifiedCtor && !isInClassCtor) {
      return null;
    }
  } else {
    if (/[=;{}]|&&|\|\|/.test(rem)) return null;
    if (!/[A-Za-z_)]/.test(rem)) return null;
    if (CLIKE_EXCLUDED_NAMES.has(rem)) return null;
  }
  return {
    name: rawName,
    openParenCol: candParenCol,
    isConstructor: rem.length === 0 && (isQualifiedCtor || isInClassCtor)
  };
}
var KW_FUNC_PREFIX_RE = /^\s*(?:(?:public|private|protected|internal|fileprivate|open|static|final|override|virtual|inline|noinline|crossinline|tailrec|operator|infix|external|actual|expect|abstract|async|suspend|mutating|nonmutating|nonisolated)\s+)*(?:fun|func)\s+/;
function matchCLikeKwFuncHeader(code) {
  const m = KW_FUNC_PREFIX_RE.exec(code);
  if (!m) return null;
  let pos = m[0].length;
  const len = code.length;
  if (pos < len && code[pos] === "<") {
    let angle = 0;
    const maxEnd = Math.min(len, pos + 512);
    let closed = false;
    for (let k = pos; k < maxEnd; k++) {
      if (code[k] === "<") angle++;
      else if (code[k] === ">") {
        angle--;
        if (angle === 0) {
          pos = k + 1;
          closed = true;
          break;
        }
      }
    }
    if (!closed) return null;
    while (pos < len && isSpaceCode(code.charCodeAt(pos))) pos++;
  }
  if (pos >= len || !isIdentLeadCode(code.charCodeAt(pos))) return null;
  const firstStart = pos;
  while (pos < len && isIdentPartCode(code.charCodeAt(pos))) pos++;
  let name = code.slice(firstStart, pos);
  let probe = pos;
  if (probe < len && code[probe] === "<") {
    let angle = 0;
    const maxEnd = Math.min(len, probe + 256);
    for (let k = probe; k < maxEnd; k++) {
      if (code[k] === "<") angle++;
      else if (code[k] === ">") {
        angle--;
        if (angle === 0) {
          probe = k + 1;
          break;
        }
      }
    }
  }
  if (probe < len && code[probe] === "?" && code[probe + 1] === ".") probe++;
  if (probe < len && code[probe] === ".") {
    const extStart = probe + 1;
    if (extStart < len && isIdentLeadCode(code.charCodeAt(extStart))) {
      let extEnd = extStart;
      while (extEnd < len && isIdentPartCode(code.charCodeAt(extEnd))) extEnd++;
      name = `${name}.${code.slice(extStart, extEnd)}`;
      pos = extEnd;
    }
  }
  return { name, afterNameCol: pos };
}
function findCLikeKwFuncEnd(lines, startIdx, afterNameColInScanCode, firstLineScan, enclosingEndLine) {
  const state = createCLikeScanState();
  let seenParen = false;
  let parenDepth = 0;
  let angleDepth = 0;
  let lastSigLine = startIdx + 1;
  let prevLineContinuesSig = false;
  const limit = Math.min(
    lines.length,
    enclosingEndLine ?? lines.length,
    startIdx + 20
  );
  for (let i = startIdx; i < limit; i++) {
    const scan = i === startIdx ? firstLineScan : scanCLikeLine(lines[i], state);
    if (i > startIdx && scan.isPreprocessor) continue;
    const code = scan.code;
    const codeCols = scan.codeCols;
    const startCol = i === startIdx ? afterNameColInScanCode : 0;
    if (i > startIdx) {
      const trimmed = code.trim();
      if (!trimmed) continue;
      if (seenParen && parenDepth === 0) {
        if (trimmed.startsWith("}")) {
          return { endLine: lastSigLine, hasBrace: false };
        }
        const isSigContinuation = prevLineContinuesSig || trimmed.startsWith("{") || trimmed.startsWith("->") || trimmed.startsWith(":") || trimmed.startsWith("=") || /^(?:where|throws|rethrows|async)\b/.test(trimmed);
        if (!isSigContinuation) {
          return { endLine: lastSigLine, hasBrace: false };
        }
      }
    }
    let lastNonWs = "";
    for (let c = startCol; c < code.length; c++) {
      const ch = code[c];
      const next = code[c + 1];
      if (!seenParen) {
        if (ch === "<") {
          angleDepth++;
          continue;
        }
        if (ch === ">" && angleDepth > 0) {
          angleDepth--;
          continue;
        }
        if (angleDepth === 0 && ch === "(") {
          seenParen = true;
          parenDepth = 1;
          lastSigLine = i + 1;
          lastNonWs = "(";
          continue;
        }
        if (angleDepth === 0 && ch === "{") {
          const blk = findCLikeBlockEnd(lines, startIdx, i, codeCols[c]);
          return { endLine: blk.endLine, hasBrace: blk.hasBrace };
        }
        if (angleDepth === 0 && ch === "}") {
          return { endLine: lastSigLine, hasBrace: false };
        }
        if (angleDepth === 0 && ch === ";") {
          return { endLine: i + 1, hasBrace: false };
        }
        continue;
      }
      if (parenDepth > 0) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth--;
        lastSigLine = i + 1;
        if (!isSpaceCode(code.charCodeAt(c))) lastNonWs = ch;
        continue;
      }
      if (ch === "{") {
        const blk = findCLikeBlockEnd(lines, startIdx, i, codeCols[c]);
        return { endLine: blk.endLine, hasBrace: blk.hasBrace };
      }
      if (ch === "}") {
        return { endLine: lastSigLine, hasBrace: false };
      }
      if (ch === ";") {
        return { endLine: i + 1, hasBrace: false };
      }
      if (ch === "=" && next !== "=" && next !== ">" && (c === startCol || !/[!=<>]/.test(code[c - 1]))) {
        return { endLine: i + 1, hasBrace: false };
      }
      if (!isSpaceCode(code.charCodeAt(c))) {
        lastSigLine = i + 1;
        lastNonWs = ch;
      }
    }
    const trimmedLine = code.slice(startCol).trimEnd();
    prevLineContinuesSig = lastNonWs === ":" || lastNonWs === "," || trimmedLine.endsWith("->") || /\bwhere$/.test(trimmedLine);
  }
  return { endLine: lastSigLine, hasBrace: false };
}
function extractCLikeSymbols(lines, dialect = "c-cpp") {
  const symbols = [];
  const state = createCLikeScanState();
  const namespaceRe = /^\s*(?:inline\s+)?namespace\s+([A-Za-z_][\w:.]*)\s*(\{|;|$)/;
  const typedefBlockRe = /^\s*typedef\s+(struct|enum|union)(?:\s+([A-Za-z_]\w*))?\s*\{/;
  const typeRe = /^\s*(?:(?:public|private|protected|internal|file|fileprivate|static|final|abstract|sealed|data|open|export|partial|readonly|unsafe|ref|actor)\s+)*(?:(record)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)|(enum)\s+(?:class\s+|struct\s+)?([A-Za-z_]\w*)|(class|interface|struct|protocol)\s+([A-Za-z_]\w*))/;
  const bareForwardDeclRe = /^\s*(?:class|struct)\s+[A-Za-z_]\w*\s*;/;
  const activeContainers = [];
  let bodyEndLine = -1;
  let pendingTemplateStartLine = null;
  let templateAngleDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1;
    while (activeContainers.length > 0 && ln > activeContainers[activeContainers.length - 1].endLine) {
      activeContainers.pop();
    }
    const wasInSpecial = state.inBlockComment || state.rawStringDelim !== null || state.inVerbatimString || state.inPreprocessorCont;
    const scan = scanCLikeLine(lines[i], state);
    if (wasInSpecial || scan.isPreprocessor) continue;
    const rawCode = scan.code;
    const trimmed = rawCode.trim();
    if (!trimmed) continue;
    if (templateAngleDepth > 0) {
      for (let c = 0; c < rawCode.length; c++) {
        if (rawCode[c] === "<") templateAngleDepth++;
        else if (rawCode[c] === ">") {
          templateAngleDepth--;
          if (templateAngleDepth === 0) {
            const after = rawCode.slice(c + 1).trim();
            if (!after) break;
          }
        }
      }
      if (templateAngleDepth > 0 || trimmed.endsWith(">")) continue;
    }
    if (ln <= bodyEndLine) continue;
    if (activeContainers.length > 0 && ln === activeContainers[activeContainers.length - 1].endLine && trimmed.startsWith("}")) {
      continue;
    }
    let code = rawCode;
    let codeOffset = 0;
    let consumedPrefixOnly = false;
    for (let pass = 0; pass < 4; pass++) {
      const attr = stripLeadingCLikeAttributes(code);
      if (attr.offset > 0) {
        code = attr.rest;
        codeOffset += attr.offset;
        if (!code.trim()) {
          consumedPrefixOnly = true;
          break;
        }
      }
      if (/^\s*template\s*</.test(code)) {
        const tpl = stripInlineTemplatePrefix(code);
        if (pendingTemplateStartLine === null) {
          pendingTemplateStartLine = ln;
        }
        if (!tpl.rest.trim()) {
          if (tpl.rest === "" && !code.includes(">")) {
            let d = 0;
            for (const ch of code) {
              if (ch === "<") d++;
              else if (ch === ">") d = Math.max(0, d - 1);
            }
            templateAngleDepth = d;
          }
          consumedPrefixOnly = true;
          break;
        }
        code = tpl.rest;
        codeOffset += tpl.offset;
        continue;
      }
      break;
    }
    if (consumedPrefixOnly || !code.trim()) continue;
    const symStartLine = pendingTemplateStartLine ?? ln;
    const curDepth = Math.min(2, activeContainers.length);
    const inTypeScope = activeContainers.some((c) => c.kind === "type");
    const currentTypeName = [...activeContainers].reverse().find((c) => c.kind === "type")?.name ?? null;
    const enclosingEndLine = activeContainers.length > 0 ? activeContainers[activeContainers.length - 1].endLine : null;
    const nm = namespaceRe.exec(code);
    if (nm && nm[1]) {
      pendingTemplateStartLine = null;
      const normalizedNs = nm[1];
      if (nm[2] === ";") {
        symbols.push({
          kind: "namespace",
          name: normalizedNs,
          startLine: symStartLine,
          endLine: ln,
          depth: curDepth
        });
      } else {
        const blk = findCLikeBlockEnd(lines, i);
        symbols.push({
          kind: "namespace",
          name: normalizedNs,
          startLine: symStartLine,
          endLine: blk.endLine,
          depth: curDepth
        });
        if (blk.hasBrace && blk.endLine > ln) {
          activeContainers.push({
            kind: "namespace",
            name: normalizedNs,
            endLine: blk.endLine
          });
        }
      }
      continue;
    }
    const tdm = typedefBlockRe.exec(code);
    if (tdm && tdm[1]) {
      pendingTemplateStartLine = null;
      const blk = findCLikeBlockEnd(lines, i);
      const aliasMatch = /\}\s*([A-Za-z_]\w*)\s*;/.exec(blk.closeLineCode);
      const tdName = aliasMatch?.[1] || tdm[2];
      if (tdName) {
        symbols.push({
          kind: tdm[1],
          name: tdName,
          startLine: symStartLine,
          endLine: blk.endLine,
          depth: curDepth
        });
      }
      continue;
    }
    if (bareForwardDeclRe.test(code)) {
      pendingTemplateStartLine = null;
      continue;
    }
    const tm = typeRe.exec(code);
    const typeKind = tm?.[1] || tm?.[3] || tm?.[5];
    const typeName = tm?.[2] || tm?.[4] || tm?.[6];
    if (typeKind && typeName) {
      pendingTemplateStartLine = null;
      const blk = findCLikeBlockEnd(lines, i);
      symbols.push({
        kind: typeKind,
        name: typeName,
        startLine: symStartLine,
        endLine: blk.endLine,
        depth: curDepth
      });
      if (blk.hasBrace && blk.endLine > ln && typeKind !== "enum") {
        activeContainers.push({
          kind: "type",
          name: typeName,
          endLine: blk.endLine
        });
      }
      continue;
    }
    const kwFunc = matchCLikeKwFuncHeader(code);
    if (kwFunc) {
      pendingTemplateStartLine = null;
      const blk = findCLikeKwFuncEnd(
        lines,
        i,
        codeOffset + kwFunc.afterNameCol,
        scan,
        enclosingEndLine
      );
      symbols.push({
        kind: inTypeScope ? "method" : "function",
        name: kwFunc.name,
        startLine: symStartLine,
        endLine: blk.endLine,
        depth: curDepth
      });
      if (blk.hasBrace && blk.endLine > ln) {
        bodyEndLine = blk.endLine;
      }
      continue;
    }
    const cm = matchCLikeCallableHeader(code, inTypeScope, currentTypeName);
    if (cm) {
      const allowCxxInitList = dialect === "c-cpp" && cm.isConstructor;
      const endLine = findCLikeCallableBodyEnd(
        lines,
        i,
        codeOffset + cm.openParenCol,
        scan,
        allowCxxInitList
      );
      if (endLine !== null) {
        pendingTemplateStartLine = null;
        const isMethod = inTypeScope || cm.name.includes("::");
        symbols.push({
          kind: isMethod ? "method" : "function",
          name: cm.name,
          startLine: symStartLine,
          endLine,
          depth: curDepth
        });
        bodyEndLine = Math.max(bodyEndLine, endLine);
        continue;
      }
    }
    pendingTemplateStartLine = null;
  }
  return symbols;
}
function createLineRegexCache(lineEnd) {
  return {
    failedClasses: [],
    cursor: 0,
    noCloseOutFrom: lineEnd
  };
}
function isWsCode(c) {
  return c === 32 || c === 9 || c === 13 || c === 10 || c === 12 || c === 11 || c === 160;
}
function isIdentCode(c) {
  return c >= 65 && c <= 90 || // A-Z
  c >= 97 && c <= 122 || // a-z
  c >= 48 && c <= 57 || // 0-9
  c === 95 || // _
  c === 36;
}
function isRegexStartContext(line, slashIdx, lineStart = 0) {
  let j = slashIdx - 1;
  while (j >= lineStart && isWsCode(line.charCodeAt(j))) j--;
  if (j < lineStart) return true;
  const prev = line[j];
  if (prev === "!") {
    let b = j - 1;
    while (b >= lineStart && isWsCode(line.charCodeAt(b))) b--;
    if (b >= lineStart) {
      const bc = line.charCodeAt(b);
      if (isIdentCode(bc) || bc === 41 || bc === 93 || bc === 39 || bc === 96 || bc === 34) {
        return false;
      }
    }
    return true;
  }
  if ((prev === "+" || prev === "-") && j > lineStart && line[j - 1] === prev) {
    let b = j - 2;
    while (b >= lineStart && isWsCode(line.charCodeAt(b))) b--;
    if (b >= lineStart) {
      const bc = line.charCodeAt(b);
      if (isIdentCode(bc) || bc === 41 || bc === 93) return false;
    }
  }
  if ("=(,:![&|?{};~+-*%^<>".includes(prev)) return true;
  let k = j;
  while (k >= lineStart && isIdentCode(line.charCodeAt(k))) k--;
  const wordLen = j - k;
  if (wordLen < 2 || wordLen > 6) return false;
  const word = line.slice(k + 1, j + 1);
  return word === "return" || word === "case" || word === "throw" || word === "in" || word === "of" || word === "typeof" || word === "void" || word === "delete" || word === "new";
}
function findClosingRegexSlashOnLine(text, openSlashIdx, lineEnd, cache) {
  if (cache && openSlashIdx + 1 >= cache.noCloseOutFrom) {
    return -1;
  }
  let enclosingFailEnd = -1;
  if (cache && cache.failedClasses.length > 0) {
    while (cache.cursor < cache.failedClasses.length && cache.failedClasses[cache.cursor + 1] <= openSlashIdx) {
      cache.cursor += 2;
    }
    if (cache.cursor < cache.failedClasses.length && openSlashIdx >= cache.failedClasses[cache.cursor] && openSlashIdx < cache.failedClasses[cache.cursor + 1]) {
      enclosingFailEnd = cache.failedClasses[cache.cursor + 1];
    }
  }
  let escaped = false;
  let inClass = false;
  let classStart = -1;
  let localClasses = null;
  for (let i = openSlashIdx + 1; i < lineEnd; i++) {
    if (enclosingFailEnd >= 0 && !inClass && i >= enclosingFailEnd) {
      return -1;
    }
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (ch === "]") {
        inClass = false;
        if (cache && enclosingFailEnd < 0) {
          if (!localClasses) localClasses = [];
          localClasses.push(classStart, i);
        }
      }
      continue;
    }
    if (ch === "[") {
      if (enclosingFailEnd >= 0) {
        return -1;
      }
      inClass = true;
      classStart = i;
      continue;
    }
    if (ch === "/") {
      return i;
    }
  }
  if (cache && enclosingFailEnd < 0) {
    if (inClass) {
      if (!localClasses) localClasses = [];
      localClasses.push(classStart, lineEnd);
    }
    if (localClasses && localClasses.length > 0) {
      for (let k = 0; k < localClasses.length; k++) {
        cache.failedClasses.push(localClasses[k]);
      }
    } else if (openSlashIdx + 1 < cache.noCloseOutFrom) {
      cache.noCloseOutFrom = openSlashIdx + 1;
    }
  }
  return -1;
}
function isJsxSelfClosingSlash(line, slashIdx, lineStart = 0) {
  if (line[slashIdx + 1] !== ">") return false;
  let j = slashIdx - 1;
  while (j >= lineStart && /\s/.test(line[j])) j--;
  if (j >= lineStart && line[j] !== "}") return false;
  return line[slashIdx + 2] !== "/";
}
function scanBracesOnLine(line, state, lang, ignoreBracesInParensBeforeOpen = false, alreadySeenOpen = false) {
  let open = 0;
  let close = 0;
  let openParen = 0;
  let closeParen = 0;
  let openBracket = 0;
  let closeBracket = 0;
  let parenDepth = state.parenDepth ?? 0;
  let seenOpen = alreadySeenOpen;
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  let lastCodeChar = "";
  let lastTopOpenIdx = -1;
  let regexCache;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i++;
      }
      continue;
    }
    if (lang === "rust" && (state.rustRawHashes ?? -1) >= 0) {
      if (ch === '"') {
        const needed = state.rustRawHashes;
        let matchedHashes = true;
        for (let h = 0; h < needed; h++) {
          if (line[i + 1 + h] !== "#") {
            matchedHashes = false;
            break;
          }
        }
        if (matchedHashes) {
          state.rustRawHashes = -1;
          i += needed;
          lastCodeChar = '"';
        }
      }
      continue;
    }
    if (escape) {
      escape = false;
      continue;
    }
    if (state.inBacktick) {
      if (ch === "\\" && lang !== "go") {
        escape = true;
      } else if (ch === "`") {
        state.inBacktick = false;
        lastCodeChar = "`";
      } else if (lang === "js" && ch === "$" && next === "{") {
        state.inBacktick = false;
        state.templateExprStack.push(0);
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") escape = true;
      else if (ch === "'") {
        inSingle = false;
        lastCodeChar = "'";
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escape = true;
      else if (ch === '"') {
        inDouble = false;
        lastCodeChar = '"';
      }
      continue;
    }
    if (lang === "shell" && ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break;
    }
    if ((lang === "js" || lang === "c" || lang === "go" || lang === "rust") && ch === "/" && next === "/") break;
    if (lang === "css" && ch === "/" && next === "/" && (i === 0 || /[\s;{}]/.test(line[i - 1]))) break;
    if ((lang === "js" || lang === "c" || lang === "go" || lang === "rust" || lang === "css") && ch === "/" && next === "*") {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (lang === "js" && ch === "/" && next !== "/" && next !== "*" && line[i - 1] !== "<" && !isJsxSelfClosingSlash(line, i) && isRegexStartContext(line, i)) {
      if (!regexCache) regexCache = createLineRegexCache(line.length);
      const closeSlash = findClosingRegexSlashOnLine(line, i, line.length, regexCache);
      if (closeSlash >= 0) {
        i = closeSlash;
        lastCodeChar = "/";
        continue;
      }
    }
    if (lang === "rust" && (ch === "r" || (ch === "b" || ch === "c") && next === "r") && (i === 0 || !/[\w']/.test(line[i - 1]))) {
      const rIdx = ch === "r" ? i : i + 1;
      let hashEnd = rIdx + 1;
      while (hashEnd < line.length && line[hashEnd] === "#") hashEnd++;
      if (line[hashEnd] === '"') {
        state.rustRawHashes = hashEnd - (rIdx + 1);
        i = hashEnd;
        continue;
      }
    }
    if (ch === "'" && lang !== "json") {
      if (lang === "rust") {
        if (next === "\\" || line[i + 2] === "'") {
          inSingle = true;
        }
        continue;
      }
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`" && (lang === "js" || lang === "c" || lang === "go")) {
      state.inBacktick = true;
      continue;
    }
    if (ch === "{") {
      if (state.templateExprStack.length > 0) {
        state.templateExprStack[state.templateExprStack.length - 1] += 1;
      } else if (!(ignoreBracesInParensBeforeOpen && !seenOpen && parenDepth > 0)) {
        if (open === close && parenDepth === 0) lastTopOpenIdx = i;
        open++;
        seenOpen = true;
      }
      lastCodeChar = "{";
    } else if (ch === "}") {
      if (state.templateExprStack.length > 0) {
        const top = state.templateExprStack[state.templateExprStack.length - 1];
        if (top === 0) {
          state.templateExprStack.pop();
          state.inBacktick = true;
        } else {
          state.templateExprStack[state.templateExprStack.length - 1] = top - 1;
        }
      } else if (!(ignoreBracesInParensBeforeOpen && !seenOpen && parenDepth > 0)) {
        close++;
      }
      lastCodeChar = "}";
    } else if (ch === "(") {
      openParen++;
      parenDepth++;
      lastCodeChar = "(";
    } else if (ch === ")") {
      closeParen++;
      parenDepth = Math.max(0, parenDepth - 1);
      lastCodeChar = ")";
    } else if (ch === "[") {
      openBracket++;
      lastCodeChar = "[";
    } else if (ch === "]") {
      closeBracket++;
      lastCodeChar = "]";
    } else if (!/\s/.test(ch)) {
      lastCodeChar = ch;
    }
  }
  state.parenDepth = parenDepth;
  return {
    open,
    close,
    openParen,
    closeParen,
    openBracket,
    closeBracket,
    endsWithSemi: lastCodeChar === ";",
    lastCodeChar,
    lastTopOpenIdx
  };
}
function findBraceBlockEnd(lines, startIdx, lang = "c") {
  let depth = 0;
  let seenOpen = false;
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const { open, close, endsWithSemi, lastCodeChar } = scanBracesOnLine(
      lines[i],
      state,
      lang,
      lang === "js" || lang === "go",
      seenOpen
    );
    if (open > 0) seenOpen = true;
    depth += open - close;
    if (seenOpen && depth <= 0) {
      if (lang === "js" && lastCodeChar === ">" && i <= startIdx + 12) {
        seenOpen = false;
        depth = 0;
        continue;
      }
      return i + 1;
    }
    if (!seenOpen && (state.parenDepth ?? 0) <= 0 && endsWithSemi) {
      return i + 1;
    }
    if (!seenOpen && i > startIdx + 40) {
      return startIdx + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1;
}
function scanShellLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  if (state.heredocs.length > 0) {
    const cur = state.heredocs[0];
    const candidate = cur.indented ? line.trim() : line.trimEnd();
    if (candidate === cur.delim) {
      state.heredocs.shift();
    }
    return {
      code,
      openBrace,
      closeBrace,
      openParen,
      closeParen,
      wasInHeredocOrQuote: true
    };
  }
  const wasInQuote = state.inSingleQuote || state.inDoubleQuote;
  let arithDepth = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inSingleQuote) {
      if (ch === "'") state.inSingleQuote = false;
      i++;
      continue;
    }
    if (state.inDoubleQuote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') state.inDoubleQuote = false;
      i++;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break;
    }
    if (ch === "'") {
      state.inSingleQuote = true;
      code += "''";
      i++;
      continue;
    }
    if (ch === '"') {
      state.inDoubleQuote = true;
      code += '""';
      i++;
      continue;
    }
    if (ch === "(" && next === "(") {
      arithDepth++;
      openParen += 2;
      code += "((";
      i += 2;
      continue;
    }
    if (ch === ")" && next === ")" && arithDepth > 0) {
      arithDepth--;
      closeParen += 2;
      code += "))";
      i += 2;
      continue;
    }
    if (arithDepth === 0 && ch === "<" && next === "<") {
      if (line[i + 2] === "<") {
        while (i < line.length && line[i] === "<") {
          code += "<";
          i++;
        }
        continue;
      }
      const hm = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w-]*))/.exec(
        line.slice(i, i + 128)
      );
      const delim = hm?.[2] || hm?.[3] || hm?.[4];
      if (hm && delim) {
        state.heredocs.push({ delim, indented: hm[1] === "-" });
        code += "<<";
        i += hm[0].length;
        continue;
      }
    }
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    i++;
  }
  return {
    code,
    openBrace,
    closeBrace,
    openParen,
    closeParen,
    wasInHeredocOrQuote: wasInQuote
  };
}
function findShellFunctionEnd(lines, startIdx, bodyKind, openLineIdx) {
  const state = {
    inSingleQuote: false,
    inDoubleQuote: false,
    heredocs: []
  };
  let depth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanShellLine(lines[i], state);
    if (i < openLineIdx) continue;
    if (bodyKind === "{") {
      if (scan.openBrace > 0) seenOpen = true;
      depth += scan.openBrace - scan.closeBrace;
    } else {
      let openP = scan.openParen;
      let closeP = scan.closeParen;
      if (i === startIdx && openLineIdx === startIdx) {
        const sigParens = /\(\s*\)/.test(scan.code) ? 1 : 0;
        openP = Math.max(0, openP - sigParens);
        closeP = Math.max(0, closeP - sigParens);
      }
      if (openP > 0) seenOpen = true;
      depth += openP - closeP;
    }
    if (seenOpen && depth <= 0 && state.heredocs.length === 0) {
      return i + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : startIdx + 1;
}
function extractShellSymbols(lines) {
  const symbols = [];
  const state = {
    inSingleQuote: false,
    inDoubleQuote: false,
    heredocs: []
  };
  const sameLineFnRe = /^[ \t]*(?:function\s+([A-Za-z_][\w.:-]*)(?:\s*\(\s*\))?|([A-Za-z_][\w.:-]*)\s*\(\s*\))\s*([{(])/;
  const headerOnlyFnRe = /^[ \t]*(?:function\s+([A-Za-z_][\w.:-]*)(?:\s*\(\s*\))?|([A-Za-z_][\w.:-]*)\s*\(\s*\))\s*$/;
  const shellReserved = /* @__PURE__ */ new Set([
    "if",
    "for",
    "while",
    "until",
    "case",
    "select",
    "function",
    "time",
    "coproc"
  ]);
  for (let i = 0; i < lines.length; i++) {
    const scan = scanShellLine(lines[i], state);
    if (scan.wasInHeredocOrQuote) continue;
    const code = scan.code;
    if (!code.trim()) continue;
    const mSame = sameLineFnRe.exec(code);
    if (mSame) {
      const fnName = mSame[1] || mSame[2];
      const opener = mSame[3];
      if (fnName && !shellReserved.has(fnName)) {
        symbols.push({
          kind: "function",
          name: fnName,
          startLine: i + 1,
          endLine: findShellFunctionEnd(lines, i, opener, i),
          depth: 0
        });
        continue;
      }
    }
    const mHead = headerOnlyFnRe.exec(code);
    if (mHead) {
      const fnName = mHead[1] || mHead[2];
      if (fnName && !shellReserved.has(fnName)) {
        for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) {
          const nextTrim = lines[k].trim();
          if (!nextTrim || nextTrim.startsWith("#")) continue;
          if (nextTrim.startsWith("{") || nextTrim.startsWith("(")) {
            const opener = nextTrim[0];
            symbols.push({
              kind: "function",
              name: fnName,
              startLine: i + 1,
              endLine: findShellFunctionEnd(lines, i, opener, k),
              depth: 0
            });
          }
          break;
        }
      }
    }
  }
  return symbols;
}
function hasProtoOpenBraceSoon(lines, lineIdx, restAfterName) {
  const stripInlineComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/, "").trim();
  const tail = stripInlineComments(restAfterName);
  if (tail.startsWith("{")) return true;
  if (tail.length > 0) return false;
  for (let k = lineIdx + 1; k < Math.min(lines.length, lineIdx + 4); k++) {
    const nextTrim = stripInlineComments(lines[k] ?? "");
    if (!nextTrim) continue;
    return nextTrim.startsWith("{");
  }
  return false;
}
function extractProtoSymbols(lines) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  const pkgRe = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/;
  const blockDeclRe = /^\s*(message|service|enum|oneof|extend)\s+(\.?[A-Za-z_][\w.]*)(.*)$/;
  const rpcRe = /^\s*rpc\s+([A-Za-z_]\w*)\s*\(/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = state.inBlockComment;
    const depthBeforeLine = braceDepth;
    const { open, close } = scanBracesOnLine(line, state, "c");
    braceDepth = Math.max(0, braceDepth + open - close);
    if (wasInComment) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      continue;
    }
    if (depthBeforeLine === 0) {
      const pm = pkgRe.exec(line);
      if (pm && pm[1]) {
        symbols.push({
          kind: "package",
          name: pm[1],
          startLine: i + 1,
          endLine: i + 1,
          depth: 0
        });
        continue;
      }
    }
    const bm = blockDeclRe.exec(line);
    if (bm && bm[1] && bm[2] && hasProtoOpenBraceSoon(lines, i, bm[3] ?? "")) {
      symbols.push({
        kind: bm[1],
        name: bm[2],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "c"),
        depth: Math.min(2, depthBeforeLine)
      });
      continue;
    }
    const rm = rpcRe.exec(line);
    if (rm && rm[1] && depthBeforeLine >= 1) {
      symbols.push({
        kind: "rpc",
        name: rm[1],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "c"),
        depth: Math.min(2, depthBeforeLine)
      });
    }
  }
  return symbols;
}
function scanGraphqlLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openParen = 0;
  let closeParen = 0;
  let lastTokenChar = "";
  let inSingleLineStr = false;
  let i = 0;
  while (i < line.length) {
    if (state.inBlockString) {
      if (line[i] === "\\" && line.startsWith('"""', i + 1)) {
        i += 4;
        continue;
      }
      if (line.startsWith('"""', i)) {
        state.inBlockString = false;
        i += 3;
        continue;
      }
      i++;
      continue;
    }
    if (inSingleLineStr) {
      if (line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line[i] === '"') {
        inSingleLineStr = false;
        lastTokenChar = '"';
      }
      i++;
      continue;
    }
    if (line[i] === "#") break;
    if (line.startsWith('"""', i)) {
      state.inBlockString = true;
      code += " ";
      i += 3;
      continue;
    }
    if (line[i] === '"') {
      inSingleLineStr = true;
      code += '""';
      i++;
      continue;
    }
    const ch = line[i];
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    if (!/\s/.test(ch)) lastTokenChar = ch;
    i++;
  }
  return { code, openBrace, closeBrace, openParen, closeParen, lastTokenChar };
}
function findGraphqlDefinitionEnd(lines, startIdx, expectsBraceBlock) {
  const state = { inBlockString: false };
  let braceDepth = 0;
  let parenDepth = 0;
  let seenBrace = false;
  let endLineIdx = startIdx;
  let prevLastChar = "";
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  const topDefStartRe = /^(?:extend\s+)?(?:type|input|interface|enum|union|scalar|directive|schema|fragment|query|mutation|subscription)\b/;
  for (let i = startIdx; i < maxScan; i++) {
    const wasInBlockStr = state.inBlockString;
    const scan = scanGraphqlLine(lines[i], state);
    const trimmedCode = scan.code.trim();
    if (i > startIdx && !seenBrace && parenDepth === 0 && !wasInBlockStr && !state.inBlockString) {
      if (!trimmedCode) {
        if (!expectsBraceBlock && prevLastChar !== "=" && prevLastChar !== "|") {
          return endLineIdx + 1;
        }
        continue;
      }
      if (topDefStartRe.test(trimmedCode)) {
        return endLineIdx + 1;
      }
      if (!expectsBraceBlock && prevLastChar !== "=" && prevLastChar !== "|" && !trimmedCode.startsWith("|") && !trimmedCode.startsWith("@") && !trimmedCode.startsWith("=") && !/^(?:on|repeatable)\b/.test(trimmedCode)) {
        return endLineIdx + 1;
      }
    }
    if (scan.openBrace > 0) seenBrace = true;
    braceDepth += scan.openBrace - scan.closeBrace;
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (trimmedCode || wasInBlockStr || state.inBlockString) {
      endLineIdx = i;
    }
    if (scan.lastTokenChar) {
      prevLastChar = scan.lastTokenChar;
    }
    if (seenBrace && braceDepth <= 0 && parenDepth <= 0) {
      return i + 1;
    }
  }
  return endLineIdx + 1;
}
function extractGraphqlSymbols(lines) {
  const symbols = [];
  const state = { inBlockString: false };
  let braceDepth = 0;
  let parenDepth = 0;
  const namedTypeRe = /^(?:extend\s+)?(type|input|interface|enum|union|scalar)\s+([A-Za-z_]\w*)\b/;
  const directiveRe = /^directive\s+(@[A-Za-z_]\w*)\b/;
  const schemaRe = /^(?:extend\s+)?schema\b(?:\s*@|\s*\{|\s*$)/;
  const fragmentRe = /^fragment\s+([A-Za-z_]\w*)\s+on\s+[A-Za-z_]\w*/;
  const opRe = /^(query|mutation|subscription)\b(?:\s+([A-Za-z_]\w*))?\s*(?:[\({@]|$)/;
  for (let i = 0; i < lines.length; i++) {
    const wasInBlockString = state.inBlockString;
    const braceBefore = braceDepth;
    const parenBefore = parenDepth;
    const scan = scanGraphqlLine(lines[i], state);
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (wasInBlockString || braceBefore > 0 || parenBefore > 0) continue;
    const code = scan.code.trim();
    if (!code) continue;
    const tm = namedTypeRe.exec(code);
    if (tm && tm[1] && tm[2]) {
      const kind = tm[1];
      const expectsBrace = kind !== "union" && kind !== "scalar";
      symbols.push({
        kind,
        name: tm[2],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, expectsBrace),
        depth: 0
      });
      continue;
    }
    const dm = directiveRe.exec(code);
    if (dm && dm[1]) {
      symbols.push({
        kind: "directive",
        name: dm[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, false),
        depth: 0
      });
      continue;
    }
    if (schemaRe.test(code)) {
      symbols.push({
        kind: "schema",
        name: "schema",
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
      continue;
    }
    const fm = fragmentRe.exec(code);
    if (fm && fm[1]) {
      symbols.push({
        kind: "fragment",
        name: fm[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
      continue;
    }
    const om = opRe.exec(code);
    if (om && om[1]) {
      symbols.push({
        kind: om[1],
        name: om[2] || om[1],
        startLine: i + 1,
        endLine: findGraphqlDefinitionEnd(lines, i, true),
        depth: 0
      });
    }
  }
  return symbols;
}
function scanHclLine(line, state) {
  let code = "";
  let openBrace = 0;
  let closeBrace = 0;
  let openBracket = 0;
  let closeBracket = 0;
  let openParen = 0;
  let closeParen = 0;
  let lastCodeChar = "";
  if (state.heredoc) {
    const check = state.heredoc.indented ? line.trim() : line.trimEnd();
    if (check === state.heredoc.delim) {
      state.heredoc = null;
      lastCodeChar = check[check.length - 1] ?? "";
    }
    return {
      code,
      openBrace,
      closeBrace,
      openBracket,
      closeBracket,
      openParen,
      closeParen,
      lastCodeChar
    };
  }
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (state.inString) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "$" && next === "{") {
        state.inString = false;
        state.interpBraceStack.push(0);
        i += 2;
        continue;
      }
      if (ch === '"') {
        state.inString = false;
        lastCodeChar = '"';
      }
      i++;
      continue;
    }
    if (ch === "#" || ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      code += " ";
      i += 2;
      continue;
    }
    if (ch === '"') {
      state.inString = true;
      if (state.interpBraceStack.length === 0) {
        let endQ = i + 1;
        while (endQ < line.length) {
          if (line[endQ] === "\\") {
            endQ += 2;
            continue;
          }
          if (line[endQ] === "$" && line[endQ + 1] === "{") break;
          if (line[endQ] === '"') break;
          endQ++;
        }
        if (endQ < line.length && line[endQ] === '"') {
          code += line.slice(i, endQ + 1);
          state.inString = false;
          lastCodeChar = '"';
          i = endQ + 1;
          continue;
        }
      }
      code += '""';
      i++;
      continue;
    }
    if (state.interpBraceStack.length > 0) {
      if (ch === "{") {
        state.interpBraceStack[state.interpBraceStack.length - 1] += 1;
      } else if (ch === "}") {
        const top = state.interpBraceStack[state.interpBraceStack.length - 1];
        if (top === 0) {
          state.interpBraceStack.pop();
          state.inString = true;
        } else {
          state.interpBraceStack[state.interpBraceStack.length - 1] = top - 1;
        }
      }
      i++;
      continue;
    }
    if (ch === "<" && next === "<") {
      if (line[i + 2] === "<") {
        while (i < line.length && line[i] === "<") {
          code += "<";
          i++;
        }
        lastCodeChar = "<";
        continue;
      }
      const hm = /^<<(-?)([A-Za-z0-9_][A-Za-z0-9_-]*)(?=\s*(?:#|\/\/|$))/.exec(
        line.slice(i, i + 128)
      );
      if (hm && hm[2]) {
        state.heredoc = { delim: hm[2], indented: hm[1] === "-" };
        code += "<<";
        lastCodeChar = "<";
        i += hm[0].length;
        continue;
      }
    }
    code += ch;
    if (ch === "{") openBrace++;
    else if (ch === "}") closeBrace++;
    else if (ch === "[") openBracket++;
    else if (ch === "]") closeBracket++;
    else if (ch === "(") openParen++;
    else if (ch === ")") closeParen++;
    if (!/\s/.test(ch)) lastCodeChar = ch;
    i++;
  }
  return {
    code,
    openBrace,
    closeBrace,
    openBracket,
    closeBracket,
    openParen,
    closeParen,
    lastCodeChar
  };
}
function findHclEndLine(lines, startIdx, isAssignment) {
  const state = {
    inBlockComment: false,
    inString: false,
    interpBraceStack: [],
    heredoc: null
  };
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let seenOpenBrace = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanHclLine(lines[i], state);
    if (scan.openBrace > 0) seenOpenBrace = true;
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    bracketDepth = Math.max(0, bracketDepth + scan.openBracket - scan.closeBracket);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (isAssignment) {
      if (i === startIdx && scan.lastCodeChar === "=") {
        continue;
      }
      if (braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && !state.heredoc && !state.inBlockComment && !state.inString && state.interpBraceStack.length === 0) {
        return i + 1;
      }
    } else if (seenOpenBrace && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && !state.heredoc) {
      return i + 1;
    }
  }
  return Math.min(lines.length, maxScan);
}
function extractTerraformSymbols(lines) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    inString: false,
    interpBraceStack: [],
    heredoc: null
  };
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  const twoLabelRe = /^(resource|data)\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s*\{/;
  const oneLabelRe = /^(variable|output|module|provider|check)\s+(?:"([^"]+)"|([A-Za-z_][\w-]*))\s*\{/;
  const zeroLabelRe = /^(locals|terraform|moved|import)\s*\{/;
  const assignRe = /^([A-Za-z_][\w-]*)\s*=(?!=)/;
  for (let i = 0; i < lines.length; i++) {
    const wasInComment = state.inBlockComment;
    const wasInHeredoc = state.heredoc !== null;
    const wasInString = state.inString || state.interpBraceStack.length > 0;
    const atTop = braceDepth === 0 && bracketDepth === 0 && parenDepth === 0;
    const scan = scanHclLine(lines[i], state);
    braceDepth = Math.max(0, braceDepth + scan.openBrace - scan.closeBrace);
    bracketDepth = Math.max(0, bracketDepth + scan.openBracket - scan.closeBracket);
    parenDepth = Math.max(0, parenDepth + scan.openParen - scan.closeParen);
    if (!atTop || wasInComment || wasInHeredoc || wasInString) continue;
    const code = scan.code.trim();
    if (!code) continue;
    const m2 = twoLabelRe.exec(code);
    if (m2 && m2[1]) {
      const typeName = m2[2] || m2[3];
      const localName = m2[4] || m2[5];
      if (typeName && localName) {
        symbols.push({
          kind: m2[1],
          name: `${typeName}.${localName}`,
          startLine: i + 1,
          endLine: findHclEndLine(lines, i, false),
          depth: 0
        });
        continue;
      }
    }
    const m1 = oneLabelRe.exec(code);
    if (m1 && m1[1]) {
      const label = m1[2] || m1[3];
      if (label) {
        symbols.push({
          kind: m1[1],
          name: label,
          startLine: i + 1,
          endLine: findHclEndLine(lines, i, false),
          depth: 0
        });
        continue;
      }
    }
    const m0 = zeroLabelRe.exec(code);
    if (m0 && m0[1]) {
      symbols.push({
        kind: m0[1],
        name: m0[1],
        startLine: i + 1,
        endLine: findHclEndLine(lines, i, false),
        depth: 0
      });
      continue;
    }
    const ma = assignRe.exec(code);
    if (ma && ma[1]) {
      symbols.push({
        kind: "key",
        name: ma[1],
        startLine: i + 1,
        endLine: findHclEndLine(lines, i, true),
        depth: 0
      });
    }
  }
  return symbols;
}
function findDockerfileHeredocDelims(instruction) {
  const delims = [];
  let inSingle = false;
  let inDouble = false;
  for (let c = 0; c < instruction.length; c++) {
    const ch = instruction[c];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        c++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "\\") {
      c++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "#" && (c === 0 || /\s/.test(instruction[c - 1]))) {
      break;
    }
    if (ch === "<" && instruction[c + 1] === "<") {
      if (instruction[c + 2] === "<") {
        while (c < instruction.length && instruction[c] === "<") c++;
        c--;
        continue;
      }
      const hm = /^(-?)[ \t]*(?:'([A-Za-z0-9_][A-Za-z0-9_-]*)'|"([A-Za-z0-9_][A-Za-z0-9_-]*)"|([A-Za-z0-9_][A-Za-z0-9_-]*))(?=\s|$|;|&|\||>|<|\))/.exec(
        instruction.slice(c + 2, c + 130)
      );
      if (hm) {
        const delim = hm[2] || hm[3] || hm[4];
        if (delim) {
          delims.push({ delim, indented: hm[1] === "-" });
          c += 1 + hm[0].length;
          continue;
        }
      }
    }
  }
  return delims;
}
function extractDockerfileSymbols(lines) {
  const symbols = [];
  const stageEntries = [];
  let escapeChar = "\\";
  for (let i2 = 0; i2 < Math.min(lines.length, 5); i2++) {
    const trimmed = lines[i2].trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("#")) break;
    const escMatch = /^#\s*escape\s*=\s*([\\`])\s*$/i.exec(trimmed);
    if (escMatch && escMatch[1]) {
      escapeChar = escMatch[1];
      break;
    }
  }
  let i = 0;
  let activeStage = null;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) {
      i++;
      continue;
    }
    const startIdx = i;
    const parts = [];
    let endIdx = i;
    while (endIdx < lines.length) {
      const cur = lines[endIdx];
      const curTrim = cur.trim();
      if (endIdx > startIdx && curTrim.startsWith("#")) {
        endIdx++;
        continue;
      }
      const rtrimmed = cur.trimEnd();
      const hasCont = rtrimmed.length > 0 && rtrimmed[rtrimmed.length - 1] === escapeChar && (rtrimmed.length < 2 || rtrimmed[rtrimmed.length - 2] !== escapeChar);
      const cleanPart = hasCont ? rtrimmed.slice(0, -1).trim() : curTrim;
      if (cleanPart) parts.push(cleanPart);
      if (hasCont) {
        endIdx++;
        continue;
      }
      break;
    }
    const joined = parts.join(" ").replace(/\s+/g, " ").trim();
    const heredocDelims = findDockerfileHeredocDelims(joined);
    for (const hd of heredocDelims) {
      endIdx++;
      while (endIdx < lines.length) {
        const hdLine = hd.indented ? lines[endIdx].trim() : lines[endIdx].trimEnd();
        if (hdLine === hd.delim) break;
        endIdx++;
      }
    }
    const instrMatch = /^([A-Za-z]+)\s+(.*)$/.exec(joined);
    if (instrMatch && instrMatch[1]) {
      const kw = instrMatch[1].toUpperCase();
      let rest = instrMatch[2].trim();
      if (kw === "FROM") {
        while (rest.startsWith("--")) {
          const sp = rest.search(/\s/);
          if (sp < 0) break;
          rest = rest.slice(sp).trimStart();
        }
        const fromMatch = /^(\S+)(?:\s+AS\s+([A-Za-z0-9_.-]+))?/i.exec(rest);
        const image = fromMatch?.[1] ?? rest;
        const alias = fromMatch?.[2];
        const stageName = alias ? `${image} AS ${alias}` : image;
        const stageSym = {
          kind: "stage",
          name: sliceSafeChars(stageName, 64),
          startLine: startIdx + 1,
          endLine: Math.min(lines.length, endIdx + 1),
          depth: 0
        };
        symbols.push(stageSym);
        stageEntries.push(stageSym);
        activeStage = stageSym;
      } else if (kw === "ARG") {
        const argNames = rest.split(/\s+/).map((tok) => tok.split("=")[0]?.trim() ?? "").filter((n) => /^[A-Za-z_]\w*$/.test(n));
        const label = argNames.length > 0 ? argNames.join(", ") : sliceSafeChars(rest, 48);
        if (label) {
          symbols.push({
            kind: "arg",
            name: label,
            startLine: startIdx + 1,
            endLine: Math.min(lines.length, endIdx + 1),
            depth: activeStage ? 1 : 0
          });
        }
      } else if (kw === "ENTRYPOINT" || kw === "CMD") {
        symbols.push({
          kind: kw.toLowerCase(),
          name: sliceSafeChars(rest, 60),
          startLine: startIdx + 1,
          endLine: Math.min(lines.length, endIdx + 1),
          depth: activeStage ? 1 : 0
        });
      }
    }
    i = Math.max(startIdx + 1, endIdx + 1);
  }
  for (let idx = 0; idx < stageEntries.length; idx++) {
    const stage = stageEntries[idx];
    let bound = idx + 1 < stageEntries.length ? stageEntries[idx + 1].startLine - 1 : lines.length;
    while (bound > stage.startLine && (!(lines[bound - 1] ?? "").trim() || (lines[bound - 1] ?? "").trim().startsWith("#"))) {
      bound--;
    }
    stage.endLine = Math.max(stage.startLine, bound);
  }
  return symbols;
}
function stripLeadingGdAnnotations(text) {
  let rest = text;
  while (rest.startsWith("@")) {
    const m = /^@[A-Za-z_]\w*/.exec(rest);
    if (!m) break;
    let idx = m[0].length;
    while (idx < rest.length && (rest[idx] === " " || rest[idx] === "	")) idx++;
    if (rest[idx] === "(") {
      let depth = 0;
      let quote = null;
      while (idx < rest.length) {
        const ch = rest[idx];
        if (quote) {
          if (ch === "\\") {
            idx += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else {
          if (ch === '"' || ch === "'") quote = ch;
          else if (ch === "(") depth++;
          else if (ch === ")") {
            depth--;
            if (depth === 0) {
              idx++;
              break;
            }
          }
        }
        idx++;
      }
    }
    while (idx < rest.length && (rest[idx] === " " || rest[idx] === "	")) idx++;
    rest = rest.slice(idx);
  }
  return rest;
}
function extractGdScriptSymbols(rawLines) {
  const lines = rawLines.map((l, idx) => {
    const clean = l.endsWith("\r") ? l.slice(0, -1) : l;
    return idx === 0 ? clean.replace(/^\uFEFF/, "") : clean;
  });
  const info = new Array(lines.length);
  let activeTriple = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const startsInTriple = activeTriple !== null;
    let openBrace = 0;
    let closeBrace = 0;
    let openParen = 0;
    let closeParen = 0;
    let hasCode = startsInTriple;
    let j = 0;
    while (j < line.length) {
      if (activeTriple) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line.startsWith(activeTriple, j)) {
          activeTriple = null;
          j += 3;
          continue;
        }
        j++;
      } else {
        const ch = line[j];
        if (ch === "#") break;
        if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
          activeTriple = line.startsWith('"""', j) ? '"""' : "'''";
          hasCode = true;
          j += 3;
          continue;
        }
        if (ch === '"' || ch === "'") {
          hasCode = true;
          j++;
          while (j < line.length && line[j] !== ch) {
            if (line[j] === "\\") j += 2;
            else j++;
          }
          if (j < line.length) j++;
          continue;
        }
        if (ch !== " " && ch !== "	") {
          hasCode = true;
          if (ch === "{") openBrace++;
          else if (ch === "}") closeBrace++;
          else if (ch === "(") openParen++;
          else if (ch === ")") closeParen++;
        }
        j++;
      }
    }
    info[i] = {
      startsInTriple,
      openBrace,
      closeBrace,
      openParen,
      closeParen,
      hasCode
    };
  }
  const raw = [];
  const classNameRe = /^class_name\s+([A-Za-z_]\w*)\b/;
  const classRe = /^class\s+([A-Za-z_]\w*)\b/;
  const funcRe = /^(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(/;
  const signalRe = /^signal\s+([A-Za-z_]\w*)\b/;
  const enumRe = /^enum(?:\s+([A-Za-z_]\w*))?\s*(?:\{|$|#)/;
  for (let i = 0; i < lines.length; i++) {
    if (info[i].startsInTriple) continue;
    const line = lines[i];
    const indentStr = /^[ \t]*/.exec(line)?.[0] ?? "";
    const afterIndent = line.slice(indentStr.length);
    if (!afterIndent || afterIndent.startsWith("#")) continue;
    const rest = stripLeadingGdAnnotations(afterIndent);
    if (!rest || rest.startsWith("#")) continue;
    const indent = indentStr.replace(/\t/g, "    ").length;
    let m = classNameRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "class_name", name: m[1], startIdx: i });
      continue;
    }
    m = classRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "class", name: m[1], startIdx: i });
      continue;
    }
    m = funcRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "func", name: m[1], startIdx: i });
      continue;
    }
    m = signalRe.exec(rest);
    if (m && m[1]) {
      raw.push({ indent, rawKind: "signal", name: m[1], startIdx: i });
      continue;
    }
    m = enumRe.exec(rest);
    if (m) {
      if (!m[1] && info[i].openBrace === 0) {
        let nextCodeIdx = i + 1;
        while (nextCodeIdx < lines.length && !info[nextCodeIdx].hasCode) {
          nextCodeIdx++;
        }
        if (nextCodeIdx >= lines.length || info[nextCodeIdx].openBrace === 0) {
          continue;
        }
      }
      raw.push({
        indent,
        rawKind: "enum",
        name: m[1] ?? "<anonymous>",
        startIdx: i
      });
    }
  }
  const symbols = [];
  const classStack = [];
  for (const item of raw) {
    let endIdx = item.startIdx;
    if (item.rawKind === "class_name") {
      endIdx = item.startIdx;
    } else if (item.rawKind === "signal") {
      let parenDepth = info[item.startIdx].openParen - info[item.startIdx].closeParen;
      const maxSigScan = Math.min(lines.length - 1, item.startIdx + 40);
      while (parenDepth > 0 && endIdx < maxSigScan) {
        endIdx++;
        parenDepth += info[endIdx].openParen - info[endIdx].closeParen;
      }
      if (parenDepth > 0) endIdx = item.startIdx;
    } else if (item.rawKind === "enum") {
      let braceDepth = 0;
      let seenOpen = false;
      const maxEnumScan = Math.min(lines.length - 1, item.startIdx + 500);
      for (let k = item.startIdx; k <= maxEnumScan; k++) {
        const li = info[k];
        if (li.openBrace > 0) seenOpen = true;
        braceDepth += li.openBrace - li.closeBrace;
        if (seenOpen && braceDepth <= 0) {
          endIdx = k;
          break;
        }
        if (!seenOpen && k > item.startIdx && li.hasCode && li.openBrace === 0) {
          break;
        }
      }
      if (seenOpen && braceDepth > 0) {
        endIdx = maxEnumScan;
      }
    } else {
      let headerEndIdx = item.startIdx;
      let parenDepth = info[item.startIdx].openParen - info[item.startIdx].closeParen;
      const maxHeaderScan = Math.min(lines.length - 1, item.startIdx + 40);
      while (parenDepth > 0 && headerEndIdx < maxHeaderScan) {
        headerEndIdx++;
        parenDepth += info[headerEndIdx].openParen - info[headerEndIdx].closeParen;
      }
      if (parenDepth > 0) headerEndIdx = item.startIdx;
      endIdx = lines.length - 1;
      for (let j = headerEndIdx + 1; j < lines.length; j++) {
        if (info[j].startsInTriple) continue;
        const l = lines[j];
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const curIndent = (/^[ \t]*/.exec(l)?.[0] ?? "").replace(/\t/g, "    ").length;
        if (curIndent <= item.indent) {
          endIdx = j - 1;
          break;
        }
      }
      while (endIdx > headerEndIdx) {
        if (info[endIdx].startsInTriple) break;
        const endLineStr = lines[endIdx];
        const endTrimmed = endLineStr.trim();
        if (!endTrimmed) {
          endIdx--;
          continue;
        }
        if (endTrimmed.startsWith("#")) {
          const commentIndent = (/^[ \t]*/.exec(endLineStr)?.[0] ?? "").replace(
            /\t/g,
            "    "
          ).length;
          if (commentIndent <= item.indent) {
            endIdx--;
            continue;
          }
        }
        break;
      }
    }
    const startLine = item.startIdx + 1;
    const endLine = Math.max(startLine, endIdx + 1);
    while (classStack.length > 0 && (classStack[classStack.length - 1].endLine < startLine || classStack[classStack.length - 1].indent >= item.indent)) {
      classStack.pop();
    }
    const depth = classStack.length > 0 ? classStack.length : item.indent > 0 ? Math.max(1, Math.floor(item.indent / 4)) : 0;
    const kind = item.rawKind === "func" ? item.indent > 0 ? "method" : "function" : item.rawKind;
    symbols.push({
      kind,
      name: item.name,
      startLine,
      endLine,
      depth
    });
    if (item.rawKind === "class") {
      classStack.push({ indent: item.indent, endLine });
    }
  }
  return symbols;
}
function formatGoReceiverType(rawRecv) {
  const withoutGenerics = rawRecv.replace(/\[[\s\S]*\]\s*$/, "").trim();
  const parts = withoutGenerics.split(/\s+/);
  const last = parts[parts.length - 1] ?? withoutGenerics;
  return last.replace(/^\*+/, "");
}
function findGoSpecEnd(lines, startIdx) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  let parenDepth = 0;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const scan = scanBracesOnLine(lines[i], state, "go");
    braceDepth += scan.open - scan.close;
    parenDepth += scan.openParen - scan.closeParen;
    if (braceDepth <= 0 && parenDepth <= 0 && !state.inBlockComment && !state.inBacktick) {
      return i + 1;
    }
  }
  return startIdx + 1;
}
function extractGoSymbols(lines) {
  const symbols = [];
  const funcRe = /^func\s+(?:\(([^)]+)\)\s*)?([A-Za-z_]\w*)/;
  const typeGroupOpenRe = /^type\s*\(\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/;
  const singleTypeBlockRe = /^type\s+([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?(struct|interface)\b/;
  const singleTypeOtherRe = /^type\s+([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?\S/;
  const groupedTypeSpecRe = /^[ \t]*([A-Za-z_]\w*(?:\[[^\]]*\])?)\s+(?:=\s*)?(?:(struct|interface)\b|(\S))/;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  let inTypeGroup = false;
  let groupParenDepth = 0;
  let groupBraceDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInBacktick = commentState.inBacktick;
    const parenBefore = groupParenDepth;
    const braceBefore = groupBraceDepth;
    const scan = scanBracesOnLine(line, commentState, "go");
    if (inTypeGroup) {
      groupBraceDepth = Math.max(0, groupBraceDepth + scan.open - scan.close);
      groupParenDepth = Math.max(0, groupParenDepth + scan.openParen - scan.closeParen);
    }
    if (wasInComment || wasInBacktick) {
      if (inTypeGroup && groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      if (inTypeGroup && groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    if (inTypeGroup) {
      if (parenBefore === 1 && braceBefore === 0 && !trimmed.startsWith(")")) {
        const gm = groupedTypeSpecRe.exec(line);
        if (gm && gm[1]) {
          const kind = gm[2] ?? "type";
          const endLine = gm[2] ? findBraceBlockEnd(lines, i, "go") : findGoSpecEnd(lines, i);
          symbols.push({
            kind,
            name: gm[1],
            startLine: i + 1,
            endLine,
            depth: 0
          });
        }
      }
      if (groupParenDepth === 0) {
        inTypeGroup = false;
      }
      continue;
    }
    if (typeGroupOpenRe.test(trimmed)) {
      inTypeGroup = true;
      groupParenDepth = Math.max(1, scan.openParen - scan.closeParen);
      groupBraceDepth = Math.max(0, scan.open - scan.close);
      if (groupParenDepth === 0) inTypeGroup = false;
      continue;
    }
    const fm = funcRe.exec(line);
    if (fm && fm[2]) {
      const recv = fm[1]?.trim();
      const recvType = recv ? formatGoReceiverType(recv) : "";
      const name = recvType ? `${recvType}.${fm[2]}` : fm[2];
      symbols.push({
        kind: recv ? "method" : "function",
        name,
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "go"),
        depth: 0
      });
      continue;
    }
    const tm = singleTypeBlockRe.exec(line);
    if (tm && tm[1] && tm[2]) {
      symbols.push({
        kind: tm[2],
        name: tm[1],
        startLine: i + 1,
        endLine: findBraceBlockEnd(lines, i, "go"),
        depth: 0
      });
      continue;
    }
    const to = singleTypeOtherRe.exec(line);
    if (to && to[1]) {
      symbols.push({
        kind: "type",
        name: to[1],
        startLine: i + 1,
        endLine: findGoSpecEnd(lines, i),
        depth: 0
      });
    }
  }
  return symbols;
}
function extractRustSymbols(lines) {
  const symbols = [];
  const re = /^([ \t]*)(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*(fn|struct|enum|trait|impl|mod)(?:\s+|\s*(?=<))([A-Za-z_<][\w:<>,+'&\s]*?)(?:\s*[\({;]|$)/;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInRaw = (commentState.rustRawHashes ?? -1) >= 0;
    scanBracesOnLine(line, commentState, "rust");
    if (wasInComment || wasInRaw) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      continue;
    }
    const m = re.exec(line);
    if (!m || !m[2] || !m[3]) continue;
    const indent = m[1].length;
    if (indent > 4) continue;
    symbols.push({
      kind: m[2],
      name: m[3].trim(),
      startLine: i + 1,
      endLine: findBraceBlockEnd(lines, i, "rust"),
      depth: indent > 0 ? 1 : 0
    });
  }
  return symbols;
}
function skipBalancedTypeParams(lines, startLineIdx, startCol, maxLines = 6) {
  const firstLine = lines[startLineIdx] ?? "";
  let i = startCol;
  while (i < firstLine.length && /\s/.test(firstLine[i])) i++;
  if (firstLine[i] !== "<") {
    return { lineIdx: startLineIdx, col: i };
  }
  let angleDepth = 0;
  let parenDepth = 0;
  let quote = null;
  const limitLine = Math.min(lines.length - 1, startLineIdx + maxLines);
  for (let ln = startLineIdx; ln <= limitLine; ln++) {
    const text = lines[ln] ?? "";
    const fromCol = ln === startLineIdx ? i : 0;
    for (let c = fromCol; c < text.length; c++) {
      const ch = text[c];
      const prev = c > 0 ? text[c - 1] : "";
      if (quote) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "/" && text[c + 1] === "/") break;
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === "<") {
        angleDepth++;
      } else if (ch === ">" && prev !== "=") {
        angleDepth--;
        if (angleDepth === 0 && parenDepth === 0) {
          return { lineIdx: ln, col: c + 1 };
        }
      }
    }
  }
  return null;
}
function findTypeAliasEqualsPos(lines, startIdx) {
  const firstLine = lines[startIdx] ?? "";
  const headMatch = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/.exec(
    firstLine
  );
  if (!headMatch) return null;
  const afterGenerics = skipBalancedTypeParams(
    lines,
    startIdx,
    headMatch[0].length
  );
  if (!afterGenerics) return null;
  const limitLine = Math.min(lines.length - 1, afterGenerics.lineIdx + 2);
  for (let ln = afterGenerics.lineIdx; ln <= limitLine; ln++) {
    const text = lines[ln] ?? "";
    let col = ln === afterGenerics.lineIdx ? afterGenerics.col : 0;
    while (col < text.length && /\s/.test(text[col])) col++;
    if (col < text.length) {
      if (text[col] === "=" && text[col + 1] !== ">") {
        return { lineIdx: ln, col };
      }
      return null;
    }
  }
  return null;
}
function findTypeAliasEnd(lines, startIdx) {
  const eqPos = findTypeAliasEqualsPos(lines, startIdx);
  const eqLineIdx = eqPos ? eqPos.lineIdx : startIdx;
  const eqLine = lines[eqLineIdx] ?? "";
  const rhs = eqPos ? eqLine.slice(eqPos.col + 1) : eqLine;
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  const firstScan = scanBracesOnLine(rhs, state, "js");
  if (firstScan.open > firstScan.close) {
    return findBraceBlockEnd(lines, eqLineIdx, "js");
  }
  if (firstScan.endsWithSemi && firstScan.openParen <= firstScan.closeParen) {
    return eqLineIdx + 1;
  }
  let endIdx = eqLineIdx;
  let parenBal = firstScan.openParen - firstScan.closeParen;
  let prevLast = firstScan.lastCodeChar;
  const maxScan = Math.min(lines.length - 1, startIdx + 40);
  while (endIdx < maxScan) {
    const nextLine = lines[endIdx + 1] ?? "";
    const nextTrim = nextLine.trim();
    if (!nextTrim) break;
    const isContinuation = parenBal > 0 || prevLast === "=" || prevLast === "|" || prevLast === "&" || prevLast === "?" || prevLast === ":" || /^[ \t]+(?:[|&?:]|\w+\s*\?*:)/.test(nextLine);
    if (!isContinuation) break;
    endIdx++;
    const scan = scanBracesOnLine(nextLine, state, "js");
    if (scan.open > scan.close) {
      return findBraceBlockEnd(lines, endIdx, "js");
    }
    parenBal += scan.openParen - scan.closeParen;
    prevLast = scan.lastCodeChar;
    if (scan.endsWithSemi && parenBal <= 0) break;
  }
  return endIdx + 1;
}
function findParenCallEnd(lines, startIdx) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let seenParen = false;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let i = startIdx; i < maxScan; i++) {
    const { openParen } = scanBracesOnLine(lines[i], state, "js");
    if (openParen > 0) seenParen = true;
    if (seenParen && (state.parenDepth ?? 0) <= 0) {
      return i + 1;
    }
  }
  return startIdx + 1;
}
function findJsBalancedExprEnd(lines, fromLineIdx, fromCol = 0) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let seenOpen = false;
  const maxScan = Math.min(lines.length, fromLineIdx + 2e3);
  for (let i = fromLineIdx; i < maxScan; i++) {
    const slice = i === fromLineIdx ? lines[i].slice(fromCol) : lines[i];
    const scan = scanBracesOnLine(slice, state, "js");
    if (scan.open > 0 || scan.openParen > 0 || scan.openBracket > 0) {
      seenOpen = true;
    }
    braceDepth += scan.open - scan.close;
    parenDepth += scan.openParen - scan.closeParen;
    bracketDepth += scan.openBracket - scan.closeBracket;
    if (seenOpen && braceDepth <= 0 && parenDepth <= 0 && bracketDepth <= 0) {
      return i + 1;
    }
  }
  return seenOpen ? Math.min(lines.length, maxScan) : fromLineIdx + 1;
}
function findConstAssignEq(line) {
  const m = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/.exec(line);
  if (!m || !m[1]) return null;
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = null;
  for (let k = m[0].length; k < line.length; k++) {
    const ch = line[k];
    const prev = k > 0 ? line[k - 1] : "";
    if (quote) {
      if (ch === "\\") {
        k++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && line[k + 1] === "/") break;
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "<") angle++;
    else if (ch === ">" && prev !== "=" && angle > 0) angle--;
    else if (ch === "=" && prev !== "=" && prev !== "!" && line[k + 1] !== "=" && line[k + 1] !== ">" && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
      return { name: m[1], eqCol: k };
    }
  }
  return null;
}
var TS_COMPONENT_WRAPPER_RE = /^(?:(?:React\s*\.\s*)?(?:memo|forwardRef|lazy)|defineComponent|defineAsyncComponent|observer)\b/;
var TS_STATE_CONFIG_WRAPPER_RE = /^(?:(?:React\s*\.\s*)?createContext|defineStore|createStore|defineConfig|createSlice|createAsyncThunk)\b/;
function matchWrapperCallEnd(lines, lineIdx, colAfterWrapper) {
  const afterGen = skipBalancedTypeParams(lines, lineIdx, colAfterWrapper, 8);
  if (!afterGen) return null;
  for (let ln = afterGen.lineIdx; ln <= Math.min(lines.length - 1, afterGen.lineIdx + 2); ln++) {
    const text = lines[ln] ?? "";
    let c = ln === afterGen.lineIdx ? afterGen.col : 0;
    while (c < text.length && /\s/.test(text[c])) c++;
    if (c < text.length) {
      return text[c] === "(" ? findJsBalancedExprEnd(lines, ln, c) : null;
    }
  }
  return null;
}
function hasArrowOrBraceWithin(lines, startIdx, maxLookahead = 12) {
  const state = { inBlockComment: false, templateExprStack: [], inBacktick: false };
  let parenDepth = 0;
  let seenParen = false;
  let hasArrow = false;
  const end = Math.min(lines.length, startIdx + maxLookahead);
  for (let i = startIdx; i < end; i++) {
    const line = lines[i];
    const { open, openParen, closeParen, endsWithSemi } = scanBracesOnLine(line, state, "js");
    if (openParen > 0) seenParen = true;
    parenDepth += openParen - closeParen;
    if (line.includes("=>")) hasArrow = true;
    if (open > 0 && (!seenParen || parenDepth <= 0)) {
      return { hasArrow, hasBrace: true };
    }
    if (seenParen && parenDepth <= 0 && endsWithSemi) {
      return { hasArrow, hasBrace: false };
    }
  }
  return { hasArrow, hasBrace: false };
}
function extractTsJsSymbols(lines) {
  const symbols = [];
  const patterns = [
    {
      re: /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
      kind: "class",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/,
      kind: "interface",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
      kind: "enum",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/,
      kind: "function",
      nameGroup: 1
    },
    {
      re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
      kind: "function",
      nameGroup: 1
    }
  ];
  const multilineArrowStartRe = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?\(/;
  const typeHeaderRe = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)/;
  const classMemberStartRe = /^([ \t]{1,6})(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set)\s+)*(\*\s*)?(#?[A-Za-z_$][\w$]*)/;
  const controlKeywords = /* @__PURE__ */ new Set([
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "else",
    "try",
    "return",
    "new",
    "throw",
    "await",
    "super",
    "typeof",
    "delete"
  ]);
  const routeRegisterRe = /^[ \t]{1,6}(?:app|router|server|fastify)\.(get|post|put|patch|delete|all|route)\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]/;
  const testSuiteRe = /^(?:describe|suite)(?:\.(?:only|skip))?\s*\(\s*['"`]([^'"`]+)['"`]/;
  const testCaseRe = /^[ \t]{0,4}(?:it|test)(?:\.(?:only|skip))?\s*\(\s*['"`]([^'"`]+)['"`]/;
  let currentClassEnd = -1;
  let currentClassIndent = -1;
  let currentFnEnd = -1;
  let currentSuiteEnd = -1;
  const commentState = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const wasInComment = commentState.inBlockComment;
    const wasInBacktick = commentState.inBacktick;
    scanBracesOnLine(line, commentState, "js");
    if (wasInComment || wasInBacktick) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed === "*" || trimmed.startsWith("*/") || /^\*\s+(?![#A-Za-z_$][\w$]*\s*(?:<|\())/.test(trimmed)) {
      continue;
    }
    let matchedTop = false;
    if (!line.startsWith(" ") && !line.startsWith("	")) {
      for (const p of patterns) {
        const m = p.re.exec(line);
        if (m && m[p.nameGroup]) {
          const endLine = p.kind === "type" ? findTypeAliasEnd(lines, i) : findBraceBlockEnd(lines, i, "js");
          symbols.push({
            kind: p.kind,
            name: m[p.nameGroup],
            startLine: i + 1,
            endLine,
            depth: 0
          });
          if (p.kind === "class") {
            currentClassEnd = endLine;
            currentClassIndent = -1;
          } else if (p.kind === "function" && endLine - (i + 1) >= 40) {
            currentFnEnd = endLine;
          }
          matchedTop = true;
          break;
        }
      }
      if (!matchedTop) {
        const mtp = typeHeaderRe.exec(line);
        if (mtp && mtp[1] && findTypeAliasEqualsPos(lines, i) !== null) {
          const endLine = findTypeAliasEnd(lines, i);
          symbols.push({
            kind: "type",
            name: mtp[1],
            startLine: i + 1,
            endLine,
            depth: 0
          });
          matchedTop = true;
        }
      }
      if (!matchedTop) {
        const ma = multilineArrowStartRe.exec(line);
        if (ma && ma[1]) {
          const { hasArrow } = hasArrowOrBraceWithin(lines, i, 12);
          if (hasArrow) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: ma[1],
              startLine: i + 1,
              endLine,
              depth: 0
            });
            if (endLine - (i + 1) >= 40) {
              currentFnEnd = endLine;
            }
            matchedTop = true;
          }
        }
      }
      if (!matchedTop) {
        const assign = findConstAssignEq(line);
        if (assign) {
          let rhsLineIdx = i;
          let rhsCol = assign.eqCol + 1;
          while (rhsCol < line.length && /\s/.test(line[rhsCol])) rhsCol++;
          if (rhsCol >= line.length && i + 1 < lines.length) {
            rhsLineIdx = i + 1;
            const nextL = lines[rhsLineIdx];
            rhsCol = 0;
            while (rhsCol < nextL.length && /\s/.test(nextL[rhsCol])) rhsCol++;
          }
          const rhsSlice = (lines[rhsLineIdx] ?? "").slice(rhsCol);
          const compMatch = TS_COMPONENT_WRAPPER_RE.exec(rhsSlice);
          const stateMatch = !compMatch ? TS_STATE_CONFIG_WRAPPER_RE.exec(rhsSlice) : null;
          const wrapperMatch = compMatch ?? stateMatch;
          if (wrapperMatch) {
            const endLine = matchWrapperCallEnd(
              lines,
              rhsLineIdx,
              rhsCol + wrapperMatch[0].length
            );
            if (endLine !== null) {
              symbols.push({
                kind: compMatch ? "component" : "const",
                name: assign.name,
                startLine: i + 1,
                endLine,
                depth: 0
              });
              if (endLine - (i + 1) >= 40) {
                currentFnEnd = endLine;
              }
              matchedTop = true;
            }
          }
        }
      }
      if (!matchedTop && /^export\s+default\b/.test(line)) {
        const prefixMatch = /^export\s+default\s+/.exec(line);
        if (prefixMatch) {
          const restCol = prefixMatch[0].length;
          const rest = line.slice(restCol);
          if (/^(?:async\s+)?function\*?\s*\(/.test(rest)) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else if (/^(?:abstract\s+)?class\b/.test(rest)) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "class",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            currentClassEnd = endLine;
            currentClassIndent = -1;
            matchedTop = true;
          } else if (/^(?:async\s+)?(?:\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/.test(rest) || /^(?:async\s+)?\(/.test(rest) && hasArrowOrBraceWithin(lines, i, 12).hasArrow) {
            const endLine = findBraceBlockEnd(lines, i, "js");
            symbols.push({
              kind: "function",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else if (rest.startsWith("{") || rest.startsWith("[")) {
            const endLine = findJsBalancedExprEnd(lines, i, restCol);
            symbols.push({
              kind: "export",
              name: "default",
              startLine: i + 1,
              endLine,
              depth: 0
            });
            matchedTop = true;
          } else {
            const compWrap = TS_COMPONENT_WRAPPER_RE.exec(rest);
            const anyCallWrap = /^([A-Za-z_$][\w$.]*)/.exec(rest);
            if (compWrap) {
              const endLine = matchWrapperCallEnd(lines, i, restCol + compWrap[0].length);
              if (endLine !== null) {
                symbols.push({
                  kind: "component",
                  name: "default",
                  startLine: i + 1,
                  endLine,
                  depth: 0
                });
                matchedTop = true;
              }
            } else if (anyCallWrap && anyCallWrap[1]) {
              const endLine = matchWrapperCallEnd(lines, i, restCol + anyCallWrap[0].length);
              if (endLine !== null) {
                symbols.push({
                  kind: "export",
                  name: "default",
                  startLine: i + 1,
                  endLine,
                  depth: 0
                });
                matchedTop = true;
              }
            }
          }
        }
      }
      if (!matchedTop) {
        const ms = testSuiteRe.exec(line);
        if (ms && ms[1]) {
          const endLine = findParenCallEnd(lines, i);
          symbols.push({
            kind: "suite",
            name: ms[1].slice(0, 64),
            startLine: i + 1,
            endLine,
            depth: 0
          });
          currentSuiteEnd = endLine;
          matchedTop = true;
        }
      }
    }
    if (!matchedTop && i + 1 <= currentClassEnd) {
      const mm = classMemberStartRe.exec(line);
      const indentRaw = mm?.[1];
      const memberName = mm?.[3];
      if (indentRaw && memberName && !controlKeywords.has(memberName)) {
        const indentWidth = indentRaw.replace(/\t/g, "  ").length;
        const afterGen = skipBalancedTypeParams(lines, i, mm[0].length, 4);
        const tailOnLine = afterGen && afterGen.lineIdx === i ? line.slice(afterGen.col).trimStart() : afterGen ? (lines[afterGen.lineIdx] ?? "").slice(afterGen.col).trimStart() : "";
        const isMethodCallSig = tailOnLine.startsWith("(");
        const restAfterName = line.slice(mm[0].length);
        const isArrowProp = !mm[2] && /^\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|[A-Za-z_$][\w$]*\s*=>)/.test(
          restAfterName
        );
        if (isMethodCallSig || isArrowProp) {
          if (currentClassIndent === -1) {
            currentClassIndent = indentWidth;
          }
          if (indentWidth === currentClassIndent) {
            const probe = hasArrowOrBraceWithin(
              lines,
              afterGen ? afterGen.lineIdx : i,
              10
            );
            if (isMethodCallSig ? probe.hasBrace : probe.hasArrow) {
              const endLine = findBraceBlockEnd(lines, i, "js");
              symbols.push({
                kind: "method",
                name: memberName,
                startLine: i + 1,
                endLine,
                depth: 1
              });
            }
          }
        }
      }
    } else if (!matchedTop && i + 1 <= currentFnEnd) {
      const mr = routeRegisterRe.exec(line);
      if (mr && mr[1] && mr[2]) {
        const endLine = findParenCallEnd(lines, i);
        symbols.push({
          kind: "route",
          name: `${mr[1].toUpperCase()} ${mr[2]}`,
          startLine: i + 1,
          endLine,
          depth: 1
        });
      }
    } else if (!matchedTop) {
      const mt = testCaseRe.exec(line);
      if (mt && mt[1]) {
        const endLine = findParenCallEnd(lines, i);
        symbols.push({
          kind: "test",
          name: mt[1].slice(0, 64),
          startLine: i + 1,
          endLine,
          depth: i + 1 <= currentSuiteEnd ? 1 : 0
        });
      }
    }
  }
  return symbols;
}
function extractCssSymbols(lines, compactOnly = false) {
  const symbols = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  let braceDepth = 0;
  const atRuleRe = /^@(layer|media|keyframes|supports|container|font-face|theme)\b([^{;]*)/i;
  const tokenBlockRe = /^(:root\b|html(?:\[[^\]]+\]|\.[A-Za-z_-][\w-]*)?(?=\s|[,{])|\[data-theme[^\]]*\]|body\b)[^{;]*\{/;
  const sectionCommentRe = /^\/\*\s*[=\-*#]*\s*([^*/=][^*/]{1,70}?)\s*[=\-*#]*\s*\*\/$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const wasInComment = state.inBlockComment;
    if (!wasInComment && braceDepth === 0 && trimmed) {
      const cm = sectionCommentRe.exec(trimmed);
      if (cm && cm[1] && /[A-Za-z0-9\u4e00-\u9fff]/.test(cm[1])) {
        symbols.push({
          kind: "section",
          name: cm[1].trim().slice(0, 64),
          startLine: i + 1,
          endLine: i + 1,
          depth: 0
        });
      } else {
        const am = atRuleRe.exec(trimmed);
        if (am && am[1]) {
          const endLine = trimmed.includes("{") ? findBraceBlockEnd(lines, i, "css") : i + 1;
          const rest = (am[2] ?? "").trim().replace(/\s+/g, " ").slice(0, 56);
          symbols.push({
            kind: `@${am[1].toLowerCase()}`,
            name: rest || `@${am[1].toLowerCase()}`,
            startLine: i + 1,
            endLine,
            depth: 0
          });
        } else {
          const tm = tokenBlockRe.exec(trimmed);
          if (tm && tm[1]) {
            const endLine = findBraceBlockEnd(lines, i, "css");
            const header = trimmed.slice(0, trimmed.indexOf("{")).trim().replace(/\s+/g, " ").slice(0, 60);
            symbols.push({
              kind: "tokens",
              name: header || tm[1],
              startLine: i + 1,
              endLine,
              depth: 0
            });
          }
        }
      }
    }
    const { open, close } = scanBracesOnLine(line, state, "css");
    braceDepth = Math.max(0, braceDepth + open - close);
  }
  if (!compactOnly && symbols.length < 10) {
    const fallbackState = {
      inBlockComment: false,
      templateExprStack: [],
      inBacktick: false
    };
    let d = 0;
    let lastAddedLine = -999;
    const seen = new Set(symbols.map((s) => s.startLine));
    for (let i = 0; i < lines.length && symbols.length < 40; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const wasInComment = fallbackState.inBlockComment;
      if (!wasInComment && d === 0 && !seen.has(i + 1) && i - lastAddedLine >= 10 && /^[.#\[a-zA-Z*:]/.test(trimmed) && trimmed.includes("{") && !trimmed.startsWith("@")) {
        const sel = trimmed.slice(0, trimmed.indexOf("{")).trim().replace(/\s+/g, " ").slice(0, 60);
        if (sel) {
          const endLine = findBraceBlockEnd(lines, i, "css");
          symbols.push({
            kind: "rule",
            name: sel,
            startLine: i + 1,
            endLine,
            depth: 0
          });
          lastAddedLine = i;
        }
      }
      const { open, close } = scanBracesOnLine(line, fallbackState, "css");
      d = Math.max(0, d + open - close);
    }
    symbols.sort((a, b) => a.startLine - b.startLine);
  }
  return symbols;
}
var HTML_VOID_ELEMENTS = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" ")
);
var HTML_RAW_SKIP_TAGS = new Set("textarea title xmp noembed noframes".split(" "));
var HTML_SEMANTIC_TAGS = new Set(
  "head body header nav main aside section article footer form dialog template".split(" ")
);
var HTML_CONTAINER_TAGS = new Set("div ul ol table fieldset details".split(" "));
var COMPONENT_LANDMARK_RE = /^(?:[A-Z][A-Za-z0-9]*\.)?(?:[A-Z][A-Za-z0-9]*)?(?:Modal|Drawer|Dialog|Panel|Tabs?|View|Page|Form)$/;
var MAX_HTML_DEPTH = 2;
var MAX_TAG_HEADER_SCAN = 8192;
function leadingWhitespaceCols(line, tabWidth = 4) {
  let cols = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") cols += 1;
    else if (ch === "	") cols += tabWidth;
    else break;
  }
  return cols;
}
function stripLeadingCols(line, colsToStrip, tabWidth = 4) {
  if (colsToStrip <= 0) return line;
  let cols = 0;
  let idx = 0;
  while (idx < line.length && cols < colsToStrip) {
    const ch = line[idx];
    if (ch === " ") {
      cols += 1;
      idx++;
    } else if (ch === "	") {
      cols += tabWidth;
      idx++;
    } else {
      break;
    }
  }
  if (cols > colsToStrip) {
    return " ".repeat(cols - colsToStrip) + line.slice(idx);
  }
  return line.slice(idx);
}
function dedentBlockLines(lines, skipFirstLineForIndent = false) {
  const startIdx = skipFirstLineForIndent ? 1 : 0;
  let firstNonEmptyIndent = -1;
  let minPosCols = Infinity;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cols = leadingWhitespaceCols(line);
    if (firstNonEmptyIndent === -1) firstNonEmptyIndent = cols;
    if (cols > 0 && cols < minPosCols) minPosCols = cols;
  }
  if (firstNonEmptyIndent <= 0 || !Number.isFinite(minPosCols) || minPosCols <= 0) {
    return lines;
  }
  return lines.map((line, idx) => {
    if (idx < startIdx || !line.trim()) return line;
    return stripLeadingCols(line, minPosCols);
  });
}
function findMatchingBrace2(text, start, maxLookahead = 2e3) {
  const limit = Math.min(text.length, start + maxLookahead);
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let i = start; i < limit; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
function findClosingMustache(text, start, maxLookahead = 2e3) {
  const limit = Math.min(text.length, start + maxLookahead);
  let quote = null;
  let escape = false;
  for (let i = start + 2; i + 1 < limit; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "}" && text[i + 1] === "}") {
      return i;
    }
  }
  return -1;
}
function parseHtmlAttrs(attrText) {
  const attrs = /* @__PURE__ */ new Map();
  let vueSlot;
  let i = 0;
  const len = attrText.length;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrText[i])) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>"'`]/.test(attrText[i])) i++;
    const rawName = attrText.slice(nameStart, i);
    if (!rawName) {
      i++;
      continue;
    }
    const lowerName = rawName.toLowerCase();
    if (!vueSlot && rawName.startsWith("#") && rawName.length > 1) {
      vueSlot = rawName.slice(1);
    } else if (!vueSlot && lowerName.startsWith("v-slot:") && rawName.length > 7) {
      vueSlot = rawName.slice(7);
    }
    while (i < len && /\s/.test(attrText[i])) i++;
    let value = "";
    if (i < len && attrText[i] === "=") {
      i++;
      while (i < len && /\s/.test(attrText[i])) i++;
      if (i < len) {
        const ch = attrText[i];
        if (ch === '"' || ch === "'") {
          const quote = ch;
          i++;
          const valStart = i;
          while (i < len && attrText[i] !== quote) i++;
          value = attrText.slice(valStart, i);
          if (i < len) i++;
        } else if (ch === "{") {
          const endBrace = findMatchingBrace2(attrText, i);
          if (endBrace >= 0) {
            value = attrText.slice(i, endBrace + 1);
            i = endBrace + 1;
          } else {
            const valStart = i;
            while (i < len && !/[\s/>]/.test(attrText[i])) i++;
            value = attrText.slice(valStart, i);
          }
        } else {
          const valStart = i;
          while (i < len && !/[\s/>]/.test(attrText[i])) i++;
          value = attrText.slice(valStart, i);
        }
      }
    }
    if (!attrs.has(lowerName)) {
      attrs.set(lowerName, value);
    }
  }
  return { attrs, vueSlot };
}
function normalizeInlineAttr(value, maxChars) {
  if (!value) return "";
  const compact = value.replace(/\s+/g, " ").trim();
  return compact ? sliceSafeChars(compact, maxChars) : "";
}
function formatHtmlTagLabel(displayTag, lowerTag, rawAttrs, parsed) {
  if (lowerTag === "script" || lowerTag === "style") {
    const compact = normalizeInlineAttr(rawAttrs, 40);
    return compact ? `<${lowerTag} ${compact}>` : `<${lowerTag}>`;
  }
  const idVal = normalizeInlineAttr(parsed.attrs.get("id"), 36);
  if (idVal) {
    return `<${displayTag} #${idVal}>`;
  }
  const testIdVal = normalizeInlineAttr(parsed.attrs.get("data-testid"), 36);
  if (testIdVal) {
    return `<${displayTag} data-testid="${testIdVal}">`;
  }
  const roleVal = normalizeInlineAttr(parsed.attrs.get("role"), 36);
  if (roleVal) {
    return `<${displayTag} role="${roleVal}">`;
  }
  const slotVal = normalizeInlineAttr(parsed.vueSlot, 36);
  if (lowerTag === "template" && slotVal) {
    return `<template #${slotVal}>`;
  }
  return `<${displayTag}>`;
}
function isJsScriptType(typeAttr) {
  if (typeAttr === void 0) return true;
  const mime = typeAttr.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return !mime || mime === "module" || mime === "text/javascript" || mime === "application/javascript" || mime === "text/ecmascript" || mime === "application/ecmascript" || mime === "text/typescript" || mime === "ts" || mime === "tsx" || mime === "jsx";
}
function isCommentDecorChar(ch) {
  return ch === "=" || ch === "-" || ch === "*" || ch === "#" || ch === "~" || ch === ":" || ch === " " || ch === "	" || ch === "\r" || ch === "\n";
}
function extractCommentLandmark(inner) {
  let start = 0;
  let end = inner.length;
  while (start < end && isCommentDecorChar(inner[start])) start++;
  while (end > start && isCommentDecorChar(inner[end - 1])) end--;
  const cleaned = inner.slice(start, end);
  if (cleaned.length < 2 || cleaned.length > 60) return null;
  if (/[<>]/.test(cleaned)) return null;
  if (/^(?:eslint|prettier|istanbul|c8|v8|@ts-)/i.test(cleaned)) return null;
  if (!/[A-Za-z0-9\u4e00-\u9fff]/.test(cleaned)) return null;
  return cleaned;
}
function findRawBlockCloseTag(text, contentStart, lowerTag, allowLineComments) {
  const quickRe = new RegExp(`</${lowerTag}\\s*>`, "gi");
  quickRe.lastIndex = contentStart;
  if (!quickRe.exec(text)) {
    return null;
  }
  const len = text.length;
  let pos = contentStart;
  let lineStart = contentStart;
  while (lineStart > 0 && text[lineStart - 1] !== "\n") lineStart--;
  let lineEnd = -1;
  let regexCache;
  let inBlockComment = false;
  let quote = null;
  let inTemplate = false;
  const templateBraceStack = [];
  while (pos < len) {
    const ch = text[pos];
    const next = text[pos + 1];
    if (ch === "\n") {
      lineStart = pos + 1;
      lineEnd = -1;
      regexCache = void 0;
      if (quote !== null) quote = null;
      pos++;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        pos += 2;
      } else {
        pos++;
      }
      continue;
    }
    if (quote !== null) {
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === quote) quote = null;
      pos++;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") {
        pos += 2;
        continue;
      }
      if (ch === "`") {
        inTemplate = false;
        pos++;
        continue;
      }
      if (ch === "$" && next === "{") {
        inTemplate = false;
        templateBraceStack.push(0);
        pos += 2;
        continue;
      }
      pos++;
      continue;
    }
    if (ch === "<" && next === "/" && templateBraceStack.length === 0) {
      const tagEnd = pos + 2 + lowerTag.length;
      if (tagEnd < len && text.slice(pos + 2, tagEnd).toLowerCase() === lowerTag) {
        let k = tagEnd;
        while (k < len && /\s/.test(text[k])) k++;
        if (text[k] === ">") {
          return { index: pos, closeEndPos: k + 1 };
        }
      }
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      pos += 2;
      continue;
    }
    if (allowLineComments && ch === "/" && next === "/" && (lowerTag === "script" || pos === contentStart || pos === lineStart || /[\s;{}]/.test(text[pos - 1]))) {
      const nl = text.indexOf("\n", pos + 2);
      if (nl < 0) return null;
      lineStart = nl + 1;
      lineEnd = -1;
      regexCache = void 0;
      pos = nl + 1;
      continue;
    }
    if (lowerTag === "script" && ch === "/" && next !== "/" && next !== "*" && text[pos - 1] !== "<" && !isJsxSelfClosingSlash(text, pos, lineStart) && isRegexStartContext(text, pos, lineStart)) {
      if (lineEnd < 0) {
        const nl = text.indexOf("\n", pos);
        lineEnd = nl < 0 ? len : nl;
      }
      if (!regexCache) {
        regexCache = createLineRegexCache(lineEnd);
      }
      const closeSlash = findClosingRegexSlashOnLine(text, pos, lineEnd, regexCache);
      if (closeSlash >= 0) {
        pos = closeSlash + 1;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      pos++;
      continue;
    }
    if (lowerTag === "script" && ch === "`") {
      inTemplate = true;
      pos++;
      continue;
    }
    if (templateBraceStack.length > 0) {
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      } else if (ch === "}") {
        const top = templateBraceStack[templateBraceStack.length - 1];
        if (top === 0) {
          templateBraceStack.pop();
          inTemplate = true;
        } else {
          templateBraceStack[templateBraceStack.length - 1] = top - 1;
        }
      }
    }
    pos++;
  }
  return null;
}
function extractTemplateSymbols(rawLines, mode = "html") {
  if (rawLines.length === 0) return [];
  const lines = rawLines[0].startsWith("\uFEFF") ? [rawLines[0].slice(1), ...rawLines.slice(1)] : rawLines;
  const text = lines.join("\n");
  const lineStarts = new Array(lines.length);
  let acc = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    lineStarts[idx] = acc;
    acc += lines[idx].length + 1;
  }
  const offsetToLineIdx = (pos) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const symbols = [];
  const stack = [];
  const stackTagCounts = /* @__PURE__ */ new Map();
  const pushFrame = (frame) => {
    stack.push(frame);
    stackTagCounts.set(frame.lowerTag, (stackTagCounts.get(frame.lowerTag) ?? 0) + 1);
  };
  const popFrame = () => {
    const frame = stack.pop();
    const prev = stackTagCounts.get(frame.lowerTag) ?? 0;
    if (prev <= 1) stackTagCounts.delete(frame.lowerTag);
    else stackTagCounts.set(frame.lowerTag, prev - 1);
    return frame;
  };
  let emittedCount = 0;
  let noCloseSingle = false;
  let noCloseDouble = false;
  let noCloseScript = false;
  let noCloseStyle = false;
  let noCloseBodyBrace = false;
  let noCloseMustache = false;
  const noCloseRawSkip = /* @__PURE__ */ new Set();
  let nextRightBrace = text.indexOf("}");
  let nextCloseMustache = mode === "vue" ? text.indexOf("}}") : -1;
  let i = 0;
  const len = text.length;
  while (i < len) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (mode === "svelte" && !noCloseBodyBrace) {
      const bracePos = text.indexOf("{", i);
      if (bracePos >= 0 && bracePos < lt) {
        if (nextRightBrace !== -1 && nextRightBrace < bracePos) {
          nextRightBrace = text.indexOf("}", bracePos);
        }
        if (nextRightBrace === -1) {
          noCloseBodyBrace = true;
        } else if (nextRightBrace < bracePos + 2e3) {
          const endBrace = findMatchingBrace2(text, bracePos);
          if (endBrace >= 0) {
            i = endBrace + 1;
            continue;
          }
          i = bracePos + 1;
          continue;
        } else if (nextRightBrace < lt) {
          i = nextRightBrace + 1;
          continue;
        }
      }
    } else if (mode === "vue" && !noCloseMustache) {
      const mustachePos = text.indexOf("{{", i);
      if (mustachePos >= 0 && mustachePos < lt) {
        if (nextCloseMustache !== -1 && nextCloseMustache < mustachePos + 2) {
          nextCloseMustache = text.indexOf("}}", mustachePos + 2);
        }
        if (nextCloseMustache === -1) {
          noCloseMustache = true;
        } else if (nextCloseMustache < mustachePos + 2e3) {
          const endMustache = findClosingMustache(text, mustachePos);
          if (endMustache >= 0) {
            i = endMustache + 2;
            continue;
          }
          i = mustachePos + 2;
          continue;
        } else if (nextCloseMustache < lt) {
          i = nextCloseMustache + 2;
          continue;
        }
      }
    }
    i = lt;
    if (text.startsWith("<!--", i)) {
      if (text.startsWith("<!-->", i)) {
        i += 5;
        continue;
      }
      if (text.startsWith("<!--->", i)) {
        i += 6;
        continue;
      }
      const startLineIdx2 = offsetToLineIdx(i);
      const stdClose = text.indexOf("-->", i + 4);
      const bangClose = text.indexOf("--!>", i + 4);
      let closePos = -1;
      let closeLen = 3;
      if (stdClose >= 0 && (bangClose < 0 || stdClose <= bangClose)) {
        closePos = stdClose;
        closeLen = 3;
      } else if (bangClose >= 0) {
        closePos = bangClose;
        closeLen = 4;
      }
      if (closePos < 0) {
        break;
      }
      const endLineIdx = offsetToLineIdx(closePos + closeLen - 1);
      if (startLineIdx2 === endLineIdx && closeLen === 3) {
        const lineTrim = lines[startLineIdx2].trim();
        if (lineTrim.startsWith("<!--") && lineTrim.endsWith("-->") && lineTrim.indexOf("-->", 4) === lineTrim.length - 3) {
          const landmark = extractCommentLandmark(text.slice(i + 4, closePos));
          if (landmark) {
            const ln = startLineIdx2 + 1;
            symbols.push({
              kind: "section",
              name: landmark,
              startLine: ln,
              endLine: ln,
              depth: Math.min(MAX_HTML_DEPTH, emittedCount)
            });
          }
        }
      }
      i = closePos + closeLen;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const closePos = text.indexOf("]]>", i + 9);
      i = closePos < 0 ? len : closePos + 3;
      continue;
    }
    const nextCh = text[i + 1];
    if (nextCh === "?") {
      const closePi = text.indexOf("?>", i + 2);
      if (closePi >= 0) {
        i = closePi + 2;
      } else {
        const closeGt = text.indexOf(">", i + 2);
        i = closeGt >= 0 ? closeGt + 1 : len;
      }
      continue;
    }
    if (nextCh === "!") {
      let quote2 = null;
      let j2 = i + 2;
      while (j2 < len) {
        const c = text[j2];
        if (quote2) {
          if (c === quote2 || c === "\n") quote2 = null;
        } else if (c === '"' || c === "'") {
          quote2 = c;
        } else if (c === ">") {
          j2++;
          break;
        }
        j2++;
      }
      i = j2;
      continue;
    }
    if (nextCh === "/") {
      const nameStart = i + 2;
      if (nameStart >= len || !/[A-Za-z]/.test(text[nameStart])) {
        i += 2;
        continue;
      }
      let j2 = nameStart + 1;
      while (j2 < len && /[A-Za-z0-9:._-]/.test(text[j2])) j2++;
      const closeLowerTag = text.slice(nameStart, j2).toLowerCase();
      while (j2 < len && text[j2] !== ">") j2++;
      if (j2 < len && text[j2] === ">") j2++;
      const closeLine = offsetToLineIdx(Math.max(i, j2 - 1)) + 1;
      if ((stackTagCounts.get(closeLowerTag) ?? 0) > 0) {
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].lowerTag === closeLowerTag) {
            matchIdx = s;
            break;
          }
        }
        if (matchIdx >= 0) {
          for (let s = stack.length - 1; s > matchIdx; s--) {
            const unclosed = popFrame();
            if (unclosed.emitted) {
              emittedCount = Math.max(0, emittedCount - 1);
              if (unclosed.symbol) {
                unclosed.symbol.endLine = Math.max(
                  unclosed.symbol.endLine,
                  closeLine > unclosed.startLine ? closeLine - 1 : unclosed.startLine
                );
              }
            }
          }
          const matched = popFrame();
          if (matched.emitted) {
            emittedCount = Math.max(0, emittedCount - 1);
            if (matched.symbol) {
              matched.symbol.endLine = Math.max(matched.symbol.endLine, closeLine);
            }
          }
        }
      }
      i = j2;
      continue;
    }
    if (!nextCh || !/[A-Za-z]/.test(nextCh)) {
      i++;
      continue;
    }
    const tagStart = i;
    let nameEnd = i + 1;
    while (nameEnd < len && /[A-Za-z0-9:._-]/.test(text[nameEnd])) nameEnd++;
    const afterNameCh = text[nameEnd];
    if (afterNameCh !== void 0 && !/[\s/>]/.test(afterNameCh)) {
      i = nameEnd;
      continue;
    }
    const rawTag = text.slice(i + 1, nameEnd);
    const lowerTag = rawTag.toLowerCase();
    const headerLimit = Math.min(len, nameEnd + MAX_TAG_HEADER_SCAN);
    let j = nameEnd;
    let quote = null;
    let braceDepth = 0;
    let braceQuote = null;
    let braceEscape = false;
    let lastUnquotedNonWs = "";
    let foundGt = false;
    while (j < headerLimit) {
      const c = text[j];
      if (braceDepth > 0) {
        if (braceEscape) {
          braceEscape = false;
        } else if (braceQuote) {
          if (c === "\\") braceEscape = true;
          else if (c === braceQuote) braceQuote = null;
        } else if (c === '"' || c === "'" || c === "`") {
          braceQuote = c;
        } else if (c === "{") {
          braceDepth++;
        } else if (c === "}") {
          braceDepth--;
          if (braceDepth === 0) lastUnquotedNonWs = "}";
        }
        j++;
        continue;
      }
      if (quote) {
        if (c === quote) quote = null;
        j++;
        continue;
      }
      if ((c === '"' || c === "'") && lastUnquotedNonWs === "=") {
        if (c === '"' && !noCloseDouble || c === "'" && !noCloseSingle) {
          quote = c;
        }
        lastUnquotedNonWs = c;
        j++;
        continue;
      }
      if (c === "{") {
        if (nextRightBrace !== -1 && nextRightBrace < j) {
          nextRightBrace = text.indexOf("}", j);
        }
        if (nextRightBrace === -1 || nextRightBrace >= headerLimit) {
          foundGt = false;
          break;
        }
        braceDepth = 1;
        braceQuote = null;
        braceEscape = false;
        j++;
        continue;
      }
      if (c === "<") {
        foundGt = false;
        break;
      }
      if (c === "&" && text[j + 1] === "&" || c === "|" && text[j + 1] === "|" || c === "=" && text[j + 1] === ">") {
        foundGt = false;
        break;
      }
      if (c === ">") {
        foundGt = true;
        break;
      }
      if (!/\s/.test(c)) {
        lastUnquotedNonWs = c;
      }
      j++;
    }
    if (!foundGt) {
      if (j === len) {
        if (quote === '"') noCloseDouble = true;
        else if (quote === "'") noCloseSingle = true;
      }
      i = tagStart + 1;
      continue;
    }
    const gtPos = j;
    const selfClosing = lastUnquotedNonWs === "/";
    const rawAttrSlice = text.slice(
      nameEnd,
      selfClosing ? text.lastIndexOf("/", gtPos) : gtPos
    );
    const startLineIdx = offsetToLineIdx(tagStart);
    const openEndLineIdx = offsetToLineIdx(gtPos);
    const startLine = startLineIdx + 1;
    const openEndLine = openEndLineIdx + 1;
    if (HTML_RAW_SKIP_TAGS.has(lowerTag)) {
      if (selfClosing || noCloseRawSkip.has(lowerTag)) {
        i = gtPos + 1;
        continue;
      }
      const closeRe = new RegExp(`</${lowerTag}\\s*>`, "gi");
      closeRe.lastIndex = gtPos + 1;
      const closeMatch = closeRe.exec(text);
      if (closeMatch) {
        i = closeMatch.index + closeMatch[0].length;
      } else {
        noCloseRawSkip.add(lowerTag);
        i = gtPos + 1;
      }
      continue;
    }
    if (lowerTag === "script" || lowerTag === "style") {
      const parsed = parseHtmlAttrs(rawAttrSlice);
      const tagDepth = Math.min(MAX_HTML_DEPTH, emittedCount);
      const label = formatHtmlTagLabel(lowerTag, lowerTag, rawAttrSlice, parsed);
      if (selfClosing) {
        symbols.push({
          kind: lowerTag,
          name: label,
          startLine,
          endLine: openEndLine,
          depth: tagDepth
        });
        i = gtPos + 1;
        continue;
      }
      const noCloseLatch = lowerTag === "script" ? noCloseScript : noCloseStyle;
      let closeInfo = null;
      if (!noCloseLatch) {
        const styleLang = lowerTag === "style" ? parsed.attrs.get("lang")?.toLowerCase().trim() : void 0;
        const allowLineComments = lowerTag === "script" || styleLang === "scss" || styleLang === "sass" || styleLang === "less" || styleLang === "stylus" || styleLang === "styl";
        closeInfo = findRawBlockCloseTag(text, gtPos + 1, lowerTag, allowLineComments);
        if (!closeInfo) {
          if (lowerTag === "script") noCloseScript = true;
          else noCloseStyle = true;
        }
      }
      let closeStart;
      let endLine;
      let nextPos;
      if (closeInfo) {
        closeStart = closeInfo.index;
        const closeEndPos = closeInfo.closeEndPos;
        endLine = Math.max(startLine, offsetToLineIdx(closeEndPos - 1) + 1);
        nextPos = closeEndPos;
      } else if (lowerTag === "script" && parsed.attrs.has("src")) {
        closeStart = gtPos + 1;
        endLine = openEndLine;
        nextPos = gtPos + 1;
      } else {
        closeStart = len;
        endLine = Math.max(startLine, lines.length);
        nextPos = len;
      }
      symbols.push({
        kind: lowerTag,
        name: label,
        startLine,
        endLine,
        depth: tagDepth
      });
      const shouldRecurse = closeStart > gtPos + 1 && (lowerTag === "style" || !parsed.attrs.has("src") && isJsScriptType(parsed.attrs.get("type")));
      if (shouldRecurse) {
        const closeLineIdx = offsetToLineIdx(
          closeStart < len ? closeStart : Math.max(0, len - 1)
        );
        const innerLines = [];
        let innerBaseLineIdx;
        let hasFirstRest = false;
        if (openEndLineIdx === closeLineIdx) {
          innerBaseLineIdx = openEndLineIdx;
          const singleInner = text.slice(gtPos + 1, closeStart);
          if (singleInner.trim()) {
            innerLines.push(singleInner);
          }
        } else {
          const openLineEnd = openEndLineIdx + 1 < lineStarts.length ? lineStarts[openEndLineIdx + 1] - 1 : len;
          const firstRest = text.slice(gtPos + 1, openLineEnd);
          if (firstRest.trim()) {
            innerBaseLineIdx = openEndLineIdx;
            innerLines.push(firstRest.trimStart());
            hasFirstRest = true;
          } else {
            innerBaseLineIdx = openEndLineIdx + 1;
          }
          for (let li = openEndLineIdx + 1; li < closeLineIdx; li++) {
            innerLines.push(lines[li]);
          }
          if (closeStart < len) {
            const lastPrefix = text.slice(lineStarts[closeLineIdx], closeStart);
            if (lastPrefix.trim()) {
              innerLines.push(lastPrefix);
            }
          } else if (closeLineIdx >= openEndLineIdx + 1) {
            innerLines.push(lines[closeLineIdx]);
          }
        }
        if (innerLines.some((l) => l.trim().length > 0)) {
          const dedented = dedentBlockLines(innerLines, hasFirstRest);
          const innerSyms = lowerTag === "script" ? extractTsJsSymbols(dedented) : extractCssSymbols(dedented, true);
          for (const s of innerSyms) {
            const childStart = s.startLine + innerBaseLineIdx;
            const childEnd = Math.max(childStart, s.endLine + innerBaseLineIdx);
            symbols.push({
              kind: s.kind,
              name: s.name,
              startLine: childStart,
              endLine: childEnd,
              depth: Math.min(MAX_HTML_DEPTH, tagDepth + 1 + s.depth)
            });
          }
        }
      }
      i = nextPos;
      continue;
    }
    const isVoid = HTML_VOID_ELEMENTS.has(lowerTag);
    const isComponent = COMPONENT_LANDMARK_RE.test(rawTag);
    const isSemantic = HTML_SEMANTIC_TAGS.has(lowerTag);
    const isContainer = HTML_CONTAINER_TAGS.has(lowerTag);
    let shouldEmit = false;
    let emittedSymbol;
    if (isComponent || isSemantic || isContainer) {
      const parsed = parseHtmlAttrs(rawAttrSlice);
      const hasIdentityAttr = Boolean(parsed.attrs.get("id")?.trim()) || Boolean(parsed.attrs.get("data-testid")?.trim()) || Boolean(parsed.attrs.get("role")?.trim());
      const keepTemplate = lowerTag !== "template" || emittedCount === 0 || Boolean(parsed.vueSlot) || hasIdentityAttr;
      if (keepTemplate && (isComponent || isSemantic || isContainer && hasIdentityAttr)) {
        shouldEmit = true;
        const displayTag = isComponent ? rawTag : lowerTag;
        const kind = lowerTag === "template" ? "template" : isComponent ? "component" : "block";
        emittedSymbol = {
          kind,
          name: formatHtmlTagLabel(displayTag, lowerTag, rawAttrSlice, parsed),
          startLine,
          endLine: openEndLine,
          depth: Math.min(MAX_HTML_DEPTH, emittedCount)
        };
        symbols.push(emittedSymbol);
      }
    }
    if (!selfClosing && !isVoid) {
      pushFrame({
        lowerTag,
        startLine,
        emitted: shouldEmit,
        symbol: emittedSymbol
      });
      if (shouldEmit) emittedCount++;
    }
    i = gtPos + 1;
  }
  const eofLine = lines.length;
  while (stack.length > 0) {
    const frame = popFrame();
    if (frame.emitted && frame.symbol) {
      frame.symbol.endLine = Math.max(frame.symbol.endLine, eofLine);
    }
  }
  return symbols;
}
function extractHtmlSymbols(lines) {
  return extractTemplateSymbols(lines, "html");
}
function extractSfcSymbols(lines, mode) {
  const symbols = extractTemplateSymbols(lines, mode);
  return symbols.length > 0 ? symbols : extractTsJsSymbols(lines);
}
function extractAstroSymbols(rawLines) {
  if (rawLines.length === 0) return [];
  const lines = rawLines[0].startsWith("\uFEFF") ? [rawLines[0].slice(1), ...rawLines.slice(1)] : rawLines;
  let firstNonEmpty = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().length > 0) {
      firstNonEmpty = i;
      break;
    }
  }
  if (firstNonEmpty >= 0 && /^---\s*$/.test(lines[firstNonEmpty])) {
    const fmState = {
      inBlockComment: false,
      templateExprStack: [],
      inBacktick: false
    };
    let closeFence = -1;
    for (let k = firstNonEmpty + 1; k < lines.length; k++) {
      const wasInComment = fmState.inBlockComment;
      const wasInBacktick = fmState.inBacktick || fmState.templateExprStack.length > 0;
      scanBracesOnLine(lines[k], fmState, "js");
      if (!wasInComment && !wasInBacktick && /^---\s*$/.test(lines[k])) {
        closeFence = k;
        break;
      }
    }
    if (closeFence > firstNonEmpty) {
      const symbols = [
        {
          kind: "frontmatter",
          name: "---",
          startLine: firstNonEmpty + 1,
          endLine: closeFence + 1,
          depth: 0
        }
      ];
      const fmInner = lines.slice(firstNonEmpty + 1, closeFence);
      if (fmInner.some((l) => l.trim().length > 0)) {
        const dedented = dedentBlockLines(fmInner);
        const baseOffset = firstNonEmpty + 1;
        for (const s of extractTsJsSymbols(dedented)) {
          const childStart = s.startLine + baseOffset;
          const childEnd = Math.max(childStart, s.endLine + baseOffset);
          symbols.push({
            kind: s.kind,
            name: s.name,
            startLine: childStart,
            endLine: childEnd,
            depth: Math.min(MAX_HTML_DEPTH, 1 + s.depth)
          });
        }
      }
      const bodyLines = lines.map((l, idx) => idx <= closeFence ? "" : l);
      symbols.push(...extractTemplateSymbols(bodyLines, "astro"));
      return symbols;
    }
  }
  return extractTemplateSymbols(lines, "astro");
}
function isPythonFStringPrefix(line, quoteIdx) {
  let k = quoteIdx - 1;
  while (k >= 0 && /[A-Za-z]/.test(line[k])) k--;
  if (k >= 0 && /[0-9_]/.test(line[k])) return false;
  const prefix = line.slice(k + 1, quoteIdx).toLowerCase();
  return prefix === "f" || prefix === "fr" || prefix === "rf";
}
function isPythonPep695TypeAlias(lines, startIdx) {
  const firstLine = lines[startIdx] ?? "";
  const m = /^([ \t]*)type\s+([A-Za-z_]\w*)\s*(\[|=)/.exec(firstLine);
  if (!m || !m[2] || !m[3]) return null;
  if (m[3] === "=") {
    return firstLine[m[0].length] === "=" ? null : m[2];
  }
  let bracket = 0;
  let quote = null;
  const maxLine = Math.min(lines.length - 1, startIdx + 8);
  for (let ln = startIdx; ln <= maxLine; ln++) {
    const text = lines[ln] ?? "";
    const fromCol = ln === startIdx ? m[0].length - 1 : 0;
    for (let c = fromCol; c < text.length; c++) {
      const ch = text[c];
      if (quote) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "[") bracket++;
      else if (ch === "]") {
        bracket--;
        if (bracket === 0) {
          for (let a = ln; a <= Math.min(lines.length - 1, ln + 2); a++) {
            const tail = a === ln ? text.slice(c + 1) : lines[a] ?? "";
            const trimmedTail = tail.replace(/#.*$/, "").trimStart();
            if (!trimmedTail) continue;
            return trimmedTail.startsWith("=") && !trimmedTail.startsWith("==") ? m[2] : null;
          }
          return null;
        }
      }
    }
  }
  return null;
}
function parsePythonMatchSubject(lines, startIdx, isContinuation) {
  const firstLine = lines[startIdx] ?? "";
  const m = /^[ \t]*match(?:\s+|\s*(?=[(\[]))(.*)$/.exec(firstLine);
  if (!m) return null;
  const chunks = [m[1] ?? ""];
  let k = startIdx + 1;
  while (k < lines.length && isContinuation[k]) {
    chunks.push(lines[k] ?? "");
    k++;
  }
  let cleaned = "";
  let bracket = 0;
  let quote = null;
  for (const rawChunk of chunks) {
    for (let c = 0; c < rawChunk.length; c++) {
      const ch = rawChunk[c];
      if (quote) {
        cleaned += ch;
        if (ch === "\\") {
          if (c + 1 < rawChunk.length) cleaned += rawChunk[c + 1];
          c++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "#") break;
      if (ch === '"' || ch === "'") {
        quote = ch;
        cleaned += ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") bracket++;
      else if (ch === ")" || ch === "]" || ch === "}") bracket = Math.max(0, bracket - 1);
      else if (bracket === 0 && ch === "=" && rawChunk[c - 1] !== "=" && rawChunk[c - 1] !== "!" && rawChunk[c - 1] !== "<" && rawChunk[c - 1] !== ">" && rawChunk[c - 1] !== ":" && rawChunk[c + 1] !== "=") {
        return null;
      }
      cleaned += ch;
    }
    cleaned += " ";
  }
  const trimmed = cleaned.trim();
  if (!trimmed.endsWith(":") || bracket !== 0) return null;
  const subject = trimmed.slice(0, -1).replace(/\s+/g, " ").trim();
  if (!subject || /^[=:,]/.test(subject)) return null;
  return sliceSafeChars(subject, 48);
}
function extractPythonSymbols(lines) {
  const symbols = [];
  const re = /^([ \t]*)(async\s+def|def|class)\s+([A-Za-z_]\w*)/;
  const indentOf = (l) => (/^[ \t]*/.exec(l)?.[0] ?? "").replace(/\t/g, "    ").length;
  const isContinuation = new Array(lines.length).fill(false);
  const inStringContinuation = new Array(lines.length).fill(false);
  let activeQuote = null;
  let activeTripleIsFString = false;
  let activeSingleQuote = null;
  let activeSingleIsFString = false;
  let bracketDepth = 0;
  let backslashContinued = false;
  const fExprStack = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    inStringContinuation[i] = activeQuote !== null || activeSingleQuote !== null || backslashContinued;
    if (!inStringContinuation[i] && (bracketDepth > 0 || fExprStack.length > 0) && re.test(line)) {
      bracketDepth = 0;
      fExprStack.length = 0;
      const defIndent = indentOf(line);
      for (let k = i - 1; k >= 0; k--) {
        if (inStringContinuation[k]) break;
        const t = lines[k].trim();
        if (!t || t.startsWith("#")) {
          isContinuation[k] = false;
          continue;
        }
        if (t.startsWith("@") && indentOf(lines[k]) === defIndent) {
          isContinuation[k] = false;
          continue;
        }
        break;
      }
    }
    isContinuation[i] = inStringContinuation[i] || bracketDepth > 0 || fExprStack.length > 0;
    backslashContinued = false;
    let j = 0;
    while (j < line.length) {
      if (activeQuote) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (activeTripleIsFString) {
          if (line[j] === "{") {
            if (line[j + 1] === "{") {
              j += 2;
              continue;
            }
            fExprStack.push({
              quote: activeQuote,
              braceDepth: 1,
              baseBracketDepth: bracketDepth
            });
            activeQuote = null;
            activeTripleIsFString = false;
            j++;
            continue;
          }
          if (line[j] === "}" && line[j + 1] === "}") {
            j += 2;
            continue;
          }
        }
        if (line.startsWith(activeQuote, j)) {
          activeQuote = null;
          activeTripleIsFString = false;
          j += 3;
          continue;
        }
        j++;
      } else if (activeSingleQuote) {
        if (line[j] === "\\") {
          if (j === line.length - 1) {
            backslashContinued = true;
            break;
          }
          j += 2;
          continue;
        }
        if (activeSingleIsFString) {
          if (line[j] === "{") {
            if (line[j + 1] === "{") {
              j += 2;
              continue;
            }
            fExprStack.push({
              quote: activeSingleQuote,
              braceDepth: 1,
              baseBracketDepth: bracketDepth
            });
            activeSingleQuote = null;
            activeSingleIsFString = false;
            j++;
            continue;
          }
          if (line[j] === "}" && line[j + 1] === "}") {
            j += 2;
            continue;
          }
        }
        if (line[j] === activeSingleQuote) {
          activeSingleQuote = null;
          activeSingleIsFString = false;
          j++;
          continue;
        }
        j++;
      } else {
        if (line[j] === "#") break;
        if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
          activeQuote = line.startsWith('"""', j) ? '"""' : "'''";
          activeTripleIsFString = isPythonFStringPrefix(line, j);
          j += 3;
          continue;
        }
        if (line[j] === '"' || line[j] === "'") {
          activeSingleQuote = line[j] === '"' ? '"' : "'";
          activeSingleIsFString = isPythonFStringPrefix(line, j);
          j++;
          continue;
        }
        if (fExprStack.length > 0) {
          const top = fExprStack[fExprStack.length - 1];
          if (top.braceDepth === 1 && bracketDepth === top.baseBracketDepth && line[j] === ":" && line[j + 1] !== "=") {
            let specDepth = 1;
            j++;
            while (j < line.length && specDepth > 0) {
              if (line[j] === "\\") {
                j += 2;
                continue;
              }
              if (line[j] === "{") specDepth++;
              else if (line[j] === "}") specDepth--;
              j++;
            }
            if (specDepth === 0) {
              fExprStack.pop();
              if (top.quote === '"""' || top.quote === "'''") {
                activeQuote = top.quote;
                activeTripleIsFString = true;
              } else {
                activeSingleQuote = top.quote;
                activeSingleIsFString = true;
              }
            }
            continue;
          }
          if (line[j] === "{") {
            top.braceDepth++;
            bracketDepth++;
            j++;
            continue;
          }
          if (line[j] === "}") {
            if (top.braceDepth === 1) {
              fExprStack.pop();
              if (top.quote === '"""' || top.quote === "'''") {
                activeQuote = top.quote;
                activeTripleIsFString = true;
              } else {
                activeSingleQuote = top.quote;
                activeSingleIsFString = true;
              }
              j++;
              continue;
            }
            top.braceDepth--;
            bracketDepth = Math.max(0, bracketDepth - 1);
            j++;
            continue;
          }
        }
        if (line[j] === "(" || line[j] === "[" || line[j] === "{") bracketDepth++;
        else if (line[j] === ")" || line[j] === "]" || line[j] === "}") {
          bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (line[j] === "\\" && j === line.length - 1) backslashContinued = true;
        j++;
      }
    }
    if (activeSingleQuote && !backslashContinued) {
      activeSingleQuote = null;
      activeSingleIsFString = false;
    }
  }
  const raw = [];
  for (let i = 0; i < lines.length; i++) {
    if (isContinuation[i]) continue;
    const line = lines[i];
    const indent = indentOf(line);
    const m = re.exec(line);
    if (m && m[3]) {
      raw.push({
        indent,
        rawKind: m[2] === "class" ? "class" : "callable",
        name: m[3],
        defIdx: i,
        isSuiteBlock: true
      });
      continue;
    }
    const typeAliasName = isPythonPep695TypeAlias(lines, i);
    if (typeAliasName) {
      raw.push({
        indent,
        rawKind: "type",
        name: typeAliasName,
        defIdx: i,
        isSuiteBlock: false
      });
      continue;
    }
    const matchSubj = parsePythonMatchSubject(lines, i, isContinuation);
    if (matchSubj) {
      raw.push({
        indent,
        rawKind: "match",
        name: matchSubj,
        defIdx: i,
        isSuiteBlock: true
      });
    }
  }
  const extractPythonStringLiteral = (expr) => {
    const s = expr.trim();
    let idx = 0;
    if (s.length >= 2 && (s[0] === "r" || s[0] === "R" || s[0] === "u" || s[0] === "U") && (s[1] === "'" || s[1] === '"')) {
      idx = 1;
    }
    const q = s[idx];
    if (q !== "'" && q !== '"') return null;
    if (s.startsWith(q.repeat(3), idx)) return null;
    idx++;
    let out = "";
    while (idx < s.length) {
      const ch = s[idx];
      if (ch === "\\" && idx + 1 < s.length) {
        const next = s[idx + 1];
        if (next === "\n" || next === "\r") return null;
        out += ch + next;
        idx += 2;
        continue;
      }
      if (ch === q) {
        return idx === s.length - 1 && !/[\r\n\t\x00-\x1f]/.test(out) ? out : null;
      }
      if (ch === "\n" || ch === "\r" || ch === "	") return null;
      out += ch;
      idx++;
    }
    return null;
  };
  const matchPythonStringStart = (text, pos) => {
    let quoteStart = -1;
    let isFString = false;
    const ch = text[pos];
    if (ch === "'" || ch === '"') {
      quoteStart = pos;
    } else if (pos === 0 || !/[A-Za-z0-9_]/.test(text[pos - 1])) {
      const p2 = text.slice(pos, pos + 2).toLowerCase();
      if ((p2 === "rf" || p2 === "fr" || p2 === "rb" || p2 === "br") && (text[pos + 2] === "'" || text[pos + 2] === '"')) {
        quoteStart = pos + 2;
        isFString = p2.includes("f");
      } else {
        const p1 = (ch ?? "").toLowerCase();
        if ((p1 === "r" || p1 === "u" || p1 === "b" || p1 === "f") && (text[pos + 1] === "'" || text[pos + 1] === '"')) {
          quoteStart = pos + 1;
          isFString = p1 === "f";
        }
      }
    }
    if (quoteStart < 0) return null;
    const qChar = text[quoteStart];
    const triple = qChar === "'" ? "'''" : '"""';
    if (text.startsWith(triple, quoteStart)) {
      return { nextIdx: quoteStart + 3, quote: triple, isFString };
    }
    return { nextIdx: quoteStart + 1, quote: qChar, isFString };
  };
  const stepPythonLexFrame = (text, pos, stack) => {
    const top = stack[stack.length - 1];
    const ch = text[pos];
    if (top.kind === "string") {
      if (ch === "\\" && pos + 1 < text.length) {
        return pos + 2;
      }
      if (top.isFString && ch === "{") {
        if (text[pos + 1] === "{") return pos + 2;
        stack.push({ kind: "expr", braceDepth: 1, parenDepth: 0 });
        return pos + 1;
      }
      if (top.isFString && ch === "}" && text[pos + 1] === "}") {
        return pos + 2;
      }
      if (top.quote.length === 3) {
        if (text.startsWith(top.quote, pos)) {
          stack.pop();
          return pos + 3;
        }
        return pos + 1;
      }
      if (ch === top.quote) {
        stack.pop();
        return pos + 1;
      }
      if (ch === "\n" || ch === "\r") {
        stack.pop();
        return pos + 1;
      }
      return pos + 1;
    }
    if (ch === "#") {
      let next = pos + 1;
      while (next < text.length && text[next] !== "\n") next++;
      return next;
    }
    const strStart = matchPythonStringStart(text, pos);
    if (strStart) {
      stack.push({
        kind: "string",
        quote: strStart.quote,
        isFString: strStart.isFString
      });
      return strStart.nextIdx;
    }
    if (top.braceDepth === 1 && top.parenDepth === 0 && ch === ":" && text[pos + 1] !== "=") {
      let specDepth = 1;
      let next = pos + 1;
      while (next < text.length && specDepth > 0) {
        if (text[next] === "\\" && next + 1 < text.length) {
          next += 2;
          continue;
        }
        if (text[next] === "{") specDepth++;
        else if (text[next] === "}") specDepth--;
        next++;
      }
      if (specDepth === 0) {
        stack.pop();
      }
      return next;
    }
    if (ch === "(" || ch === "[") {
      top.parenDepth++;
      return pos + 1;
    }
    if (ch === ")" || ch === "]") {
      top.parenDepth = Math.max(0, top.parenDepth - 1);
      return pos + 1;
    }
    if (ch === "{") {
      top.braceDepth++;
      return pos + 1;
    }
    if (ch === "}") {
      top.braceDepth--;
      if (top.braceDepth === 0) {
        stack.pop();
      }
      return pos + 1;
    }
    return pos + 1;
  };
  const splitTopLevelPythonArgs = (argsText) => {
    const parts = [];
    const lexStack = [];
    let depth = 0;
    let start = 0;
    let k = 0;
    while (k < argsText.length) {
      if (lexStack.length > 0) {
        k = stepPythonLexFrame(argsText, k, lexStack);
        continue;
      }
      const strStart = matchPythonStringStart(argsText, k);
      if (strStart) {
        lexStack.push({
          kind: "string",
          quote: strStart.quote,
          isFString: strStart.isFString
        });
        k = strStart.nextIdx;
        continue;
      }
      const ch = argsText[k];
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (ch === "," && depth === 0) {
        const seg = argsText.slice(start, k).trim();
        if (seg) parts.push(seg);
        start = k + 1;
      }
      k++;
    }
    const tail = argsText.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  };
  const parsePythonDecorators = (rawBlock) => {
    const parsed = [];
    let i = 0;
    let atLineStart = true;
    const skipToLineEnd = () => {
      while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
      if (rawBlock[i] === "\n") i++;
      atLineStart = true;
    };
    const skipDecoratorExpression = () => {
      const lexStack = [];
      let exprDepth = 0;
      while (i < rawBlock.length) {
        if (lexStack.length > 0) {
          i = stepPythonLexFrame(rawBlock, i, lexStack);
          continue;
        }
        const cur = rawBlock[i];
        if (cur === "\n") {
          i++;
          if (exprDepth === 0) {
            atLineStart = true;
            return;
          }
          continue;
        }
        if (cur === "\r") {
          i++;
          if (rawBlock[i] === "\n") i++;
          if (exprDepth === 0) {
            atLineStart = true;
            return;
          }
          continue;
        }
        if (cur === "#") {
          while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
          continue;
        }
        if (cur === "\\") {
          if (rawBlock[i + 1] === "\n") {
            i += 2;
            continue;
          }
          if (rawBlock[i + 1] === "\r" && rawBlock[i + 2] === "\n") {
            i += 3;
            continue;
          }
          i++;
          continue;
        }
        const strStart = matchPythonStringStart(rawBlock, i);
        if (strStart) {
          lexStack.push({
            kind: "string",
            quote: strStart.quote,
            isFString: strStart.isFString
          });
          i = strStart.nextIdx;
          continue;
        }
        if (cur === "(" || cur === "[" || cur === "{") {
          exprDepth++;
        } else if (cur === ")" || cur === "]" || cur === "}") {
          exprDepth = Math.max(0, exprDepth - 1);
        }
        i++;
      }
      atLineStart = true;
    };
    while (i < rawBlock.length) {
      const ch = rawBlock[i];
      if (ch === "\n" || ch === "\r") {
        i++;
        atLineStart = true;
        continue;
      }
      if (ch === " " || ch === "	") {
        i++;
        continue;
      }
      if (ch === "#") {
        skipToLineEnd();
        continue;
      }
      if (!atLineStart || ch !== "@") {
        atLineStart = false;
        skipDecoratorExpression();
        continue;
      }
      i++;
      while (i < rawBlock.length && (rawBlock[i] === " " || rawBlock[i] === "	")) i++;
      const nameStart = i;
      while (i < rawBlock.length && /[A-Za-z0-9_.\s]/.test(rawBlock[i]) && rawBlock[i] !== "\n" && rawBlock[i] !== "\r") {
        if (rawBlock[i] === "(" || rawBlock[i] === "#") break;
        i++;
      }
      const compactName = rawBlock.slice(nameStart, i).replace(/\s+/g, "");
      if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(compactName)) {
        skipDecoratorExpression();
        continue;
      }
      while (i < rawBlock.length && (rawBlock[i] === " " || rawBlock[i] === "	")) i++;
      const nextCh = rawBlock[i];
      if (nextCh !== "(") {
        if (nextCh === void 0 || nextCh === "\n" || nextCh === "\r" || nextCh === "#") {
          parsed.push({ name: compactName });
        }
        skipDecoratorExpression();
        continue;
      }
      i++;
      let parenDepth = 1;
      const lexStack = [];
      const argChunks = [];
      let segStart = i;
      let closed = false;
      while (i < rawBlock.length && parenDepth > 0) {
        if (lexStack.length > 0) {
          i = stepPythonLexFrame(rawBlock, i, lexStack);
          continue;
        }
        const cur = rawBlock[i];
        if (cur === "#") {
          argChunks.push(rawBlock.slice(segStart, i));
          while (i < rawBlock.length && rawBlock[i] !== "\n") i++;
          if (rawBlock[i] === "\n") {
            argChunks.push("\n");
            i++;
          }
          segStart = i;
          continue;
        }
        const strStart = matchPythonStringStart(rawBlock, i);
        if (strStart) {
          lexStack.push({
            kind: "string",
            quote: strStart.quote,
            isFString: strStart.isFString
          });
          i = strStart.nextIdx;
          continue;
        }
        if (cur === "(") {
          parenDepth++;
        } else if (cur === ")") {
          parenDepth--;
          if (parenDepth === 0) {
            argChunks.push(rawBlock.slice(segStart, i));
            i++;
            closed = true;
            break;
          }
        }
        i++;
      }
      if (closed) {
        parsed.push({ name: compactName, args: argChunks.join("") });
      }
      skipDecoratorExpression();
    }
    return parsed;
  };
  const NON_ROUTE_RECEIVER_SEGMENTS = /* @__PURE__ */ new Set([
    "mock",
    "mocker",
    "responses",
    "respx",
    "httpretty"
  ]);
  const MAX_ROUTE_PATH_LEN = 100;
  const extractPythonDecoratorDetail = (fromIdx, toIdx) => {
    if (fromIdx >= toIdx) return void 0;
    const decorators = parsePythonDecorators(lines.slice(fromIdx, toIdx).join("\n"));
    if (decorators.length === 0) return void 0;
    const tags = [];
    for (const dec of decorators) {
      const routeMatch = /^(.+)\.(route|api_route|get|post|put|delete|patch|options|head)$/.exec(
        dec.name
      );
      if (!routeMatch || dec.args === void 0) continue;
      const receiver = routeMatch[1];
      const receiverSegments = receiver.split(".");
      if (receiver === "cache" || receiverSegments.some((seg) => NON_ROUTE_RECEIVER_SEGMENTS.has(seg))) {
        continue;
      }
      const topArgs = splitTopLevelPythonArgs(dec.args);
      let routePath = null;
      let kwMethodsExpr = null;
      for (const arg of topArgs) {
        const pathKw = /^(?:path|rule)\s*=\s*([\s\S]+)$/.exec(arg);
        if (pathKw && routePath === null) {
          routePath = extractPythonStringLiteral(pathKw[1]);
        }
        const methodsKw = /^methods\s*=\s*([\[\(\{][\s\S]*[\]\)\}])$/.exec(arg);
        if (methodsKw && kwMethodsExpr === null) {
          kwMethodsExpr = methodsKw[1];
        }
      }
      if (routePath === null && topArgs[0] && !/^[A-Za-z_]\w*\s*=/.test(topArgs[0])) {
        routePath = extractPythonStringLiteral(topArgs[0]);
      }
      if (!routePath || !routePath.startsWith("/")) continue;
      const displayPath = routePath.length > MAX_ROUTE_PATH_LEN ? `${routePath.slice(0, MAX_ROUTE_PATH_LEN - 3)}...` : routePath;
      const verb = routeMatch[2];
      let methodLabel = verb === "route" || verb === "api_route" ? "" : verb.toUpperCase();
      if (!methodLabel && kwMethodsExpr) {
        const inner = kwMethodsExpr.slice(1, -1);
        const methods = splitTopLevelPythonArgs(inner).map((item) => extractPythonStringLiteral(item)).filter((val) => val !== null && /^[A-Za-z]+$/.test(val)).map((val) => val.toUpperCase());
        if (methods.length > 0) {
          methodLabel = methods.join("|");
        }
      }
      tags.push(methodLabel ? `route ${methodLabel} ${displayPath}` : `route ${displayPath}`);
      if (tags.length >= 2) break;
    }
    if (tags.length === 0) {
      for (const dec of decorators) {
        if (dec.name === "dataclass" || dec.name === "dataclasses.dataclass") {
          tags.push("@dataclass");
          break;
        }
        if (dec.name === "pytest.fixture") {
          tags.push("@pytest.fixture");
          break;
        }
      }
    }
    return tags.length > 0 ? `(${tags.join("; ")})` : void 0;
  };
  const suiteStack = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
    while (suiteStack.length > 0 && (item.defIdx + 1 > suiteStack[suiteStack.length - 1].endLine || item.indent <= suiteStack[suiteStack.length - 1].indent)) {
      suiteStack.pop();
    }
    let startIdx = item.defIdx;
    if (item.rawKind === "class" || item.rawKind === "callable") {
      const prevFloor = idx > 0 ? raw[idx - 1].defIdx : -1;
      for (let j = item.defIdx - 1; j > prevFloor; j--) {
        if (isContinuation[j] || !lines[j].trim()) continue;
        const trimmed = lines[j].trimStart();
        if (trimmed.startsWith("#")) continue;
        if (!trimmed.startsWith("@") || indentOf(lines[j]) !== item.indent) break;
        startIdx = j;
      }
    }
    let endIdx = item.defIdx;
    if (!item.isSuiteBlock) {
      while (endIdx + 1 < lines.length && isContinuation[endIdx + 1]) {
        endIdx++;
      }
    } else {
      endIdx = lines.length - 1;
      for (let j = item.defIdx + 1; j < lines.length; j++) {
        if (isContinuation[j]) continue;
        const l = lines[j];
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        if (indentOf(l) <= item.indent) {
          endIdx = j - 1;
          break;
        }
      }
      while (endIdx > item.defIdx) {
        const trimmed = lines[endIdx].trim();
        if (trimmed && !(!isContinuation[endIdx] && trimmed.startsWith("#") && indentOf(lines[endIdx]) <= item.indent)) {
          break;
        }
        endIdx--;
      }
    }
    const inClass = suiteStack.some((s) => s.kind === "class");
    const finalKind = item.rawKind === "callable" ? inClass ? "method" : "function" : item.rawKind;
    const depth = suiteStack.length > 0 ? Math.min(2, suiteStack.length) : item.indent > 0 ? 1 : 0;
    const detail = item.rawKind === "class" || item.rawKind === "callable" ? extractPythonDecoratorDetail(startIdx, item.defIdx) : void 0;
    symbols.push({
      kind: finalKind,
      name: item.name,
      startLine: startIdx + 1,
      endLine: endIdx + 1,
      depth,
      ...detail ? { detail } : {}
    });
    if (item.isSuiteBlock) {
      suiteStack.push({
        kind: finalKind,
        indent: item.indent,
        endLine: endIdx + 1
      });
    }
  }
  return symbols;
}
var MAX_SQL_HEADER_LINE_CHARS = 512;
function isSqlIdentCharCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95 || code === 36;
}
function isSqlIdentStartCode(code) {
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95;
}
function matchesSqlKeywordAt(line, col, kwUpper) {
  const len = kwUpper.length;
  if (col + len > line.length) return false;
  for (let k = 0; k < len; k++) {
    const c = line.charCodeAt(col + k);
    const u = c >= 97 && c <= 122 ? c - 32 : c;
    if (u !== kwUpper.charCodeAt(k)) return false;
  }
  if (col + len < line.length && isSqlIdentCharCode(line.charCodeAt(col + len))) {
    return false;
  }
  return true;
}
function stripSqlCommentsForHeader(raw) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (quote !== null) {
      out += ch;
      if (ch === quote && next === quote) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "-" && next === "-") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    out += ch;
    i++;
  }
  return out;
}
function extractSqlQualifiedName(rest) {
  const parts = [];
  let i = 0;
  const len = rest.length;
  while (i < len && parts.length < 3) {
    while (i < len && /\s/.test(rest[i])) i++;
    if (i >= len) break;
    const ch = rest[i];
    if (ch === '"' || ch === "`") {
      const q = ch;
      i++;
      let buf = "";
      while (i < len) {
        if (rest[i] === q && rest[i + 1] === q) {
          buf += q;
          i += 2;
          continue;
        }
        if (rest[i] === q) {
          i++;
          break;
        }
        buf += rest[i];
        i++;
      }
      if (!buf) break;
      parts.push(buf);
    } else if (ch === "[") {
      i++;
      const start = i;
      while (i < len && rest[i] !== "]") i++;
      const buf = rest.slice(start, i).trim();
      if (i < len && rest[i] === "]") i++;
      if (!buf) break;
      parts.push(buf);
    } else if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[\w$]/.test(rest[i])) i++;
      parts.push(rest.slice(start, i));
    } else {
      break;
    }
    let k = i;
    while (k < len && /\s/.test(rest[k])) k++;
    if (rest[k] === ".") {
      i = k + 1;
    } else {
      break;
    }
  }
  return parts.length > 0 ? parts.join(".") : null;
}
function parseSqlDdlHeader(rawHeader) {
  const cleaned = stripSqlCommentsForHeader(rawHeader).replace(/\s+/g, " ").trimStart();
  const createMatch = /^CREATE\s+(?:(?:OR\s+REPLACE|GLOBAL|LOCAL|TEMP(?:ORARY)?|UNLOGGED|EXTERNAL|VIRTUAL|MATERIALIZED|UNIQUE|FULLTEXT|SPATIAL|CLUSTERED|NONCLUSTERED|TRANSIENT|SECURE)\s+)*(TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER|TYPE|SCHEMA|SEQUENCE)\b\s*(.*)$/i.exec(
    cleaned
  );
  if (createMatch && createMatch[1]) {
    const kind = createMatch[1].toLowerCase();
    let rest = (createMatch[2] ?? "").trimStart();
    for (let pass = 0; pass < 3; pass++) {
      const nextRest = rest.replace(/^CONCURRENTLY\b\s*/i, "").replace(/^IF\s+NOT\s+EXISTS\b\s*/i, "").replace(kind === "schema" ? /^AUTHORIZATION\b\s*/i : /^$/, "");
      if (nextRest === rest) break;
      rest = nextRest;
    }
    if (kind === "index" && /^ON\b\s+/i.test(rest)) {
      const tbl = extractSqlQualifiedName(rest.replace(/^ON\b\s+/i, ""));
      return tbl ? { kind, name: `on ${tbl}` } : null;
    }
    const name = extractSqlQualifiedName(rest);
    return name ? { kind, name } : null;
  }
  const alterMatch = /^ALTER\s+(?:FOREIGN\s+)?TABLE\b\s*(.*)$/i.exec(cleaned);
  if (alterMatch) {
    let rest = (alterMatch[1] ?? "").trimStart();
    for (let pass = 0; pass < 2; pass++) {
      const nextRest = rest.replace(/^IF\s+EXISTS\b\s*/i, "").replace(/^ONLY\b\s*/i, "");
      if (nextRest === rest) break;
      rest = nextRest;
    }
    const name = extractSqlQualifiedName(rest);
    return name ? { kind: "alter", name } : null;
  }
  return null;
}
function extractSqlSymbols(lines) {
  const symbols = [];
  let inBlockComment = false;
  let dollarTag = null;
  let inSingleQuote = false;
  let singleQuoteBackslash = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let parenDepth = 0;
  let beginDepth = 0;
  let caseDepth = 0;
  let atStatementStart = true;
  let activeSym = null;
  let lastCodeLine = 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let col = 0;
    let seenCodeOnLine = false;
    while (col < line.length) {
      const ch = line[col];
      const next = line[col + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          col += 2;
        } else {
          col++;
        }
        continue;
      }
      if (dollarTag !== null) {
        if (ch === "$" && line.startsWith(dollarTag, col)) {
          col += dollarTag.length;
          dollarTag = null;
          lastCodeLine = i + 1;
          seenCodeOnLine = true;
        } else {
          col++;
        }
        continue;
      }
      if (inSingleQuote) {
        if (singleQuoteBackslash && ch === "\\") {
          col += 2;
          continue;
        }
        if (ch === "'" && next === "'") {
          col += 2;
          continue;
        }
        if (ch === "'") {
          inSingleQuote = false;
          singleQuoteBackslash = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (inDoubleQuote) {
        if (ch === '"' && next === '"') {
          col += 2;
          continue;
        }
        if (ch === '"') {
          inDoubleQuote = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (inBacktick) {
        if (ch === "`" && next === "`") {
          col += 2;
          continue;
        }
        if (ch === "`") {
          inBacktick = false;
          lastCodeLine = i + 1;
        }
        col++;
        continue;
      }
      if (/\s/.test(ch)) {
        col++;
        continue;
      }
      if (ch === "-" && next === "-") {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        col += 2;
        continue;
      }
      if (!seenCodeOnLine && atStatementStart && ch === "\\") {
        break;
      }
      if (!seenCodeOnLine && parenDepth === 0 && beginDepth === 0 && matchesSqlKeywordAt(line, col, "GO") && /^\s*(?:--.*)?$/.test(line.slice(col + 2, col + 256))) {
        if (activeSym) {
          activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
          activeSym = null;
        }
        atStatementStart = true;
        break;
      }
      if (atStatementStart || !seenCodeOnLine && parenDepth === 0 && beginDepth === 0) {
        const isDdlStart = matchesSqlKeywordAt(line, col, "CREATE") || matchesSqlKeywordAt(line, col, "ALTER");
        if (isDdlStart) {
          const headerWindow = [
            line.slice(col, col + MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 1] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 2] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS),
            (lines[i + 3] ?? "").slice(0, MAX_SQL_HEADER_LINE_CHARS)
          ].join("\n");
          const ddl = parseSqlDdlHeader(headerWindow);
          if (ddl) {
            if (activeSym) {
              activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
            }
            activeSym = {
              kind: ddl.kind,
              name: ddl.name,
              startLine: i + 1,
              endLine: i + 1,
              depth: 0
            };
            symbols.push(activeSym);
            parenDepth = 0;
            beginDepth = 0;
            caseDepth = 0;
            atStatementStart = false;
          } else if (atStatementStart) {
            atStatementStart = false;
          }
        } else if (atStatementStart) {
          atStatementStart = false;
        }
      }
      seenCodeOnLine = true;
      lastCodeLine = i + 1;
      if (ch === "$" && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        const dm = /^\$(?:[A-Za-z_]\w*)?\$/.exec(line.slice(col, col + 64));
        if (dm) {
          dollarTag = dm[0];
          col += dm[0].length;
          continue;
        }
      }
      if ((ch === "E" || ch === "e") && next === "'" && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        inSingleQuote = true;
        singleQuoteBackslash = true;
        col += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = true;
        singleQuoteBackslash = false;
        col++;
        continue;
      }
      if (ch === '"') {
        inDoubleQuote = true;
        col++;
        continue;
      }
      if (ch === "`") {
        inBacktick = true;
        col++;
        continue;
      }
      if (ch === "(") {
        parenDepth++;
        col++;
        continue;
      }
      if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
        col++;
        continue;
      }
      if (activeSym && parenDepth === 0 && (activeSym.kind === "function" || activeSym.kind === "procedure" || activeSym.kind === "trigger") && isSqlIdentStartCode(line.charCodeAt(col)) && (col === 0 || !isSqlIdentCharCode(line.charCodeAt(col - 1)))) {
        let wordEnd = col + 1;
        while (wordEnd < line.length && isSqlIdentCharCode(line.charCodeAt(wordEnd))) {
          wordEnd++;
        }
        const wordLen = wordEnd - col;
        if (wordLen === 5 || wordLen === 4 || wordLen === 3) {
          const upper = line.slice(col, wordEnd).toUpperCase();
          if (upper === "BEGIN") {
            const afterWord = line.slice(wordEnd, wordEnd + 32);
            if (!/^\s*(?:TRANSACTION\b|WORK\b)?\s*;/.test(afterWord)) {
              beginDepth++;
            }
            col = wordEnd;
            continue;
          }
          if (upper === "CASE") {
            caseDepth++;
            col = wordEnd;
            continue;
          }
          if (upper === "END") {
            const afterWord = line.slice(wordEnd, wordEnd + 32);
            const endCaseMatch = /^\s+CASE\b/i.exec(afterWord);
            if (endCaseMatch) {
              caseDepth = Math.max(0, caseDepth - 1);
              col = wordEnd + endCaseMatch[0].length;
              continue;
            }
            if (!/^\s+(?:IF|LOOP|WHILE|REPEAT)\b/i.test(afterWord)) {
              if (caseDepth > 0) {
                caseDepth--;
              } else {
                beginDepth = Math.max(0, beginDepth - 1);
              }
            }
            col = wordEnd;
            continue;
          }
        }
        col = wordEnd;
        continue;
      }
      if (ch === ";" && parenDepth === 0 && beginDepth === 0) {
        if (activeSym) {
          activeSym.endLine = i + 1;
          activeSym = null;
        }
        caseDepth = 0;
        atStatementStart = true;
        col++;
        continue;
      }
      col++;
    }
  }
  if (activeSym) {
    activeSym.endLine = Math.max(activeSym.startLine, lastCodeLine);
  }
  return symbols;
}
function extractMarkdownSymbols(lines) {
  const headings = [];
  let activeFenceChar = null;
  let activeFenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (activeFenceChar !== null) {
      const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
      if (closeMatch && closeMatch[1][0] === activeFenceChar && closeMatch[1].length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }
    const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (openMatch) {
      const marker = openMatch[1];
      const info = openMatch[2] ?? "";
      if (marker[0] !== "`" || !info.includes("`")) {
        activeFenceChar = marker[0];
        activeFenceLen = marker.length;
        continue;
      }
    }
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
    }
  }
  return headings.map((h, idx) => {
    let endLine = lines.length;
    for (let j = idx + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        endLine = headings[j].line - 1;
        break;
      }
    }
    return {
      kind: `h${h.level}`,
      name: h.text,
      startLine: h.line,
      endLine: Math.max(h.line, endLine),
      depth: Math.min(2, h.level - 1)
    };
  });
}
var YAML_SECTION_PARENTS = new Set(
  "jobs services packages paths components environments workflows stages pipelines containers volumes networks resources definitions schemas scripts tasks targets profiles spec".split(
    " "
  )
);
var YAML_KEY_RE = /^(?:"((?:[^"\\]|\\.)+)"|'((?:[^']|'')+)'|([A-Za-z0-9_./{}-]+))\s*:(?:\s*(?:#.*)?$|\s+([\s\S]*))$/;
var YAML_BLOCK_SCALAR_TAIL_RE = /^(?:(?:![^\s]+|&[^\s]+)\s+)*[|>](?:[+-]|\d+[+-]?|[+-]\d+)?(?:\s+#.*|\s*)$/;
function extractJsonYamlSymbols(lines, isJson) {
  const symbols = [];
  if (isJson) {
    const stack = [];
    const activeSymStack = [];
    let inString = false;
    let escape = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (escape) {
          escape = false;
          continue;
        }
        if (inString) {
          if (ch === "\\") escape = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === "/" && line[c + 1] === "/") break;
        if (ch === '"') {
          if (stack.length === 1 && stack[0] === "{") {
            let endQuote = c + 1;
            let strEsc = false;
            while (endQuote < line.length) {
              const sc = line[endQuote];
              if (strEsc) strEsc = false;
              else if (sc === "\\") strEsc = true;
              else if (sc === '"') break;
              endQuote++;
            }
            if (endQuote < line.length) {
              const keyName = line.slice(c + 1, endQuote);
              let colonIdx = endQuote + 1;
              while (colonIdx < line.length && /\s/.test(line[colonIdx])) {
                colonIdx++;
              }
              if (line[colonIdx] === ":") {
                if (activeSymStack[0]) {
                  activeSymStack[0].endLine = Math.max(
                    activeSymStack[0].startLine,
                    i
                  );
                }
                const entry = {
                  kind: "key",
                  name: keyName,
                  startLine: i + 1,
                  endLine: i + 1,
                  depth: 0
                };
                symbols.push(entry);
                activeSymStack[0] = entry;
                c = colonIdx;
                continue;
              }
            }
          }
          inString = true;
          continue;
        }
        if (ch === "{" || ch === "[") {
          stack.push(ch);
          if (stack.length === 1) activeSymStack[0] = null;
        } else if (ch === "}" || ch === "]") {
          if (stack.length === 1 && activeSymStack[0]) {
            activeSymStack[0].endLine = Math.max(
              activeSymStack[0].startLine,
              i > activeSymStack[0].startLine - 1 ? i : i + 1
            );
            activeSymStack[0] = null;
          }
          stack.pop();
        } else if (ch === "," && stack.length === 1 && activeSymStack[0]) {
          activeSymStack[0].endLine = i + 1;
          activeSymStack[0] = null;
        }
      }
    }
    if (activeSymStack[0]) {
      activeSymStack[0].endLine = Math.max(
        activeSymStack[0].startLine,
        lines.length
      );
    }
    return symbols;
  }
  const rawEntries = [];
  let blockScalarBaseIndent = null;
  let flowDepth = 0;
  let multiQuote = null;
  let seqItemIndent = null;
  const scanYamlFlowFrom = (text, startCol, initialCanOpen) => {
    let lineQuote = null;
    let canOpen = initialCanOpen;
    for (let c = startCol; c < text.length; c++) {
      const ch = text[c];
      if (lineQuote !== null) {
        if (lineQuote === '"' && ch === "\\") {
          c++;
          continue;
        }
        if (lineQuote === "'" && ch === "'" && text[c + 1] === "'") {
          c++;
          continue;
        }
        if (ch === lineQuote) {
          lineQuote = null;
          canOpen = false;
        }
        continue;
      }
      if (ch === " " || ch === "	") continue;
      if (ch === "#" && (c === 0 || /\s/.test(text[c - 1]))) break;
      if (canOpen && (ch === '"' || ch === "'")) {
        lineQuote = ch;
        canOpen = false;
        continue;
      }
      if (canOpen && (ch === "{" || ch === "[")) {
        flowDepth++;
        canOpen = true;
        continue;
      }
      if (ch === "}" || ch === "]") {
        flowDepth = Math.max(0, flowDepth - 1);
        canOpen = false;
        if (flowDepth === 0) break;
        continue;
      }
      if (ch === ",") {
        canOpen = true;
        continue;
      }
      if (ch === ":") {
        const next = text[c + 1];
        if (next === void 0 || /\s|[,}\]]/.test(next)) {
          canOpen = true;
          continue;
        }
      }
      canOpen = false;
    }
    if (lineQuote !== null) {
      multiQuote = lineQuote;
    }
  };
  const scanYamlValueBoundary = (valueText) => {
    let c = 0;
    const len = valueText.length;
    while (c < len) {
      while (c < len && (valueText[c] === " " || valueText[c] === "	")) c++;
      if (c >= len) return;
      const ch = valueText[c];
      if (ch === "!" || ch === "&") {
        while (c < len && valueText[c] !== " " && valueText[c] !== "	") c++;
        continue;
      }
      if (ch === "#") return;
      if (ch === '"' || ch === "'") {
        const q = ch;
        c++;
        while (c < len) {
          if (q === '"' && valueText[c] === "\\") {
            c += 2;
            continue;
          }
          if (q === "'" && valueText[c] === "'" && valueText[c + 1] === "'") {
            c += 2;
            continue;
          }
          if (valueText[c] === q) {
            return;
          }
          c++;
        }
        multiQuote = q;
        return;
      }
      if (ch === "{" || ch === "[") {
        flowDepth++;
        scanYamlFlowFrom(valueText, c + 1, true);
        return;
      }
      return;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    let indent = 0;
    let wsChars = 0;
    for (let c = 0; c < line.length; c++) {
      if (line[c] === " ") {
        indent += 1;
        wsChars++;
      } else if (line[c] === "	") {
        indent += 2;
        wsChars++;
      } else {
        break;
      }
    }
    if (blockScalarBaseIndent !== null) {
      if (!trimmed) continue;
      if (indent > blockScalarBaseIndent) continue;
      blockScalarBaseIndent = null;
    }
    if (multiQuote !== null) {
      let resumeCol = -1;
      for (let c = 0; c < line.length; c++) {
        if (multiQuote === '"' && line[c] === "\\") {
          c++;
          continue;
        }
        if (multiQuote === "'" && line[c] === "'" && line[c + 1] === "'") {
          c++;
          continue;
        }
        if (line[c] === multiQuote) {
          multiQuote = null;
          resumeCol = c + 1;
          break;
        }
      }
      if (multiQuote === null && resumeCol >= 0 && flowDepth > 0) {
        scanYamlFlowFrom(line, resumeCol, false);
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (indent === 0 && /^(?:---|\.\.\.)(?:\s+#.*|\s*)$/.test(trimmed)) {
      rawEntries.push({
        lineNum: i + 1,
        indent: 0,
        keyName: "",
        hasInlineScalarValue: false,
        isDocBoundary: true
      });
      flowDepth = 0;
      seqItemIndent = null;
      continue;
    }
    const wasInFlow = flowDepth > 0;
    const afterIndent = line.slice(wsChars);
    if (wasInFlow) {
      scanYamlFlowFrom(line, wsChars, true);
      continue;
    }
    const isSeqItem = /^-(?:\s|$)/.test(afterIndent);
    if (isSeqItem) {
      if (seqItemIndent === null || indent < seqItemIndent) {
        seqItemIndent = indent;
      }
      const seqRest = afterIndent.slice(1).trimStart();
      if (YAML_BLOCK_SCALAR_TAIL_RE.test(seqRest)) {
        blockScalarBaseIndent = indent;
        continue;
      }
      const seqKeyMatch = YAML_KEY_RE.exec(seqRest);
      if (seqKeyMatch) {
        const seqTail = (seqKeyMatch[4] ?? "").trim();
        if (YAML_BLOCK_SCALAR_TAIL_RE.test(seqTail)) {
          blockScalarBaseIndent = indent;
          continue;
        }
        scanYamlValueBoundary(seqTail);
      } else {
        scanYamlValueBoundary(seqRest);
      }
      continue;
    }
    if (seqItemIndent !== null && indent <= seqItemIndent) {
      seqItemIndent = null;
    }
    const insideSeqItem = seqItemIndent !== null && indent > seqItemIndent;
    const km = YAML_KEY_RE.exec(afterIndent);
    const matchedKey = km?.[1] || km?.[2] || km?.[3];
    const inlineTail = (km?.[4] ?? "").trim();
    if (matchedKey && YAML_BLOCK_SCALAR_TAIL_RE.test(inlineTail)) {
      if (!insideSeqItem) {
        rawEntries.push({
          lineNum: i + 1,
          indent,
          keyName: matchedKey,
          hasInlineScalarValue: true
        });
      }
      blockScalarBaseIndent = indent;
      continue;
    }
    if (matchedKey) {
      scanYamlValueBoundary(inlineTail);
      if (!insideSeqItem) {
        rawEntries.push({
          lineNum: i + 1,
          indent,
          keyName: matchedKey,
          hasInlineScalarValue: inlineTail.length > 0 && !inlineTail.startsWith("#")
        });
      }
    } else {
      scanYamlValueBoundary(afterIndent);
    }
  }
  const trimTrailingBlankYamlLine = (startLine, rawEndLine) => {
    let end = rawEndLine;
    while (end > startLine && !(lines[end - 1] ?? "").trim()) {
      end--;
    }
    return Math.max(startLine, end);
  };
  const topIndices = [];
  for (let r = 0; r < rawEntries.length; r++) {
    if (rawEntries[r].indent === 0) topIndices.push(r);
  }
  for (let t = 0; t < topIndices.length; t++) {
    const rawIdx = topIndices[t];
    const entry = rawEntries[rawIdx];
    if (entry.isDocBoundary) continue;
    const nextTopRawIdx = t + 1 < topIndices.length ? topIndices[t + 1] : -1;
    const rawBound = nextTopRawIdx >= 0 ? rawEntries[nextTopRawIdx].lineNum - 1 : lines.length;
    const parentEndLine = trimTrailingBlankYamlLine(entry.lineNum, rawBound);
    symbols.push({
      kind: "key",
      name: entry.keyName,
      startLine: entry.lineNum,
      endLine: parentEndLine,
      depth: 0
    });
    if (!entry.hasInlineScalarValue) {
      const sliceEnd = nextTopRawIdx >= 0 ? nextTopRawIdx : rawEntries.length;
      let childIndent = Infinity;
      for (let k = rawIdx + 1; k < sliceEnd; k++) {
        const cand = rawEntries[k];
        if (cand.indent > 0 && cand.indent < childIndent) {
          childIndent = cand.indent;
        }
      }
      if (Number.isFinite(childIndent)) {
        const children = rawEntries.slice(rawIdx + 1, sliceEnd).filter((c) => c.indent === childIndent);
        const parentSpan = parentEndLine - entry.lineNum;
        const shouldExpandChildren = children.length >= 2 || children.length === 1 && parentSpan >= 3 && (YAML_SECTION_PARENTS.has(entry.keyName) || parentSpan >= 6);
        if (shouldExpandChildren) {
          for (let cIdx = 0; cIdx < children.length; cIdx++) {
            const child = children[cIdx];
            const rawChildEnd = cIdx + 1 < children.length ? children[cIdx + 1].lineNum - 1 : parentEndLine;
            symbols.push({
              kind: "section",
              name: `${entry.keyName}.${child.keyName}`,
              startLine: child.lineNum,
              endLine: trimTrailingBlankYamlLine(child.lineNum, rawChildEnd),
              depth: 1
            });
          }
        }
      }
    }
  }
  return symbols;
}
function cLikeDialectForExt(ext) {
  switch (ext) {
    case ".cs":
      return "csharp";
    case ".java":
      return "java";
    case ".kt":
    case ".kts":
      return "kotlin";
    case ".swift":
      return "swift";
    default:
      return "c-cpp";
  }
}
function extractSymbolsFromLines(filePath, lines) {
  const base = path5.basename(filePath).toLowerCase();
  const ext = path5.extname(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "containerfile" || base.startsWith("containerfile.") || ext === ".dockerfile" || ext === ".containerfile") {
    return extractDockerfileSymbols(lines);
  }
  switch (ext) {
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return extractTsJsSymbols(lines);
    case ".html":
    case ".htm":
      return extractHtmlSymbols(lines);
    case ".vue":
      return extractSfcSymbols(lines, "vue");
    case ".svelte":
      return extractSfcSymbols(lines, "svelte");
    case ".astro":
      return extractAstroSymbols(lines);
    case ".css":
    case ".scss":
    case ".less":
    case ".pcss":
      return extractCssSymbols(lines);
    case ".py":
    case ".pyi":
      return extractPythonSymbols(lines);
    case ".gd":
      return extractGdScriptSymbols(lines);
    case ".go":
      return extractGoSymbols(lines);
    case ".rs":
      return extractRustSymbols(lines);
    case ".java":
    case ".kt":
    case ".kts":
    case ".cs":
    case ".swift":
    case ".c":
    case ".cc":
    case ".cpp":
    case ".cxx":
    case ".h":
    case ".hh":
    case ".hpp":
    case ".hxx":
      return extractCLikeSymbols(lines, cLikeDialectForExt(ext));
    case ".sh":
    case ".bash":
    case ".zsh":
      return extractShellSymbols(lines);
    case ".md":
    case ".mdx":
      return extractMarkdownSymbols(lines);
    case ".json":
      return extractJsonYamlSymbols(lines, true);
    case ".yaml":
    case ".yml":
      return extractJsonYamlSymbols(lines, false);
    case ".sql":
      return extractSqlSymbols(lines);
    case ".proto":
      return extractProtoSymbols(lines);
    case ".graphql":
    case ".gql":
    case ".graphqls":
      return extractGraphqlSymbols(lines);
    case ".tf":
    case ".tfvars":
    case ".hcl":
      return extractTerraformSymbols(lines);
    default:
      return extractTsJsSymbols(lines);
  }
}
function extractSymbols(filePath, content) {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const lines = normalized.replace(/\r\n/g, "\n").split("\n");
  return extractSymbolsFromLines(filePath, lines);
}

// src/utils/skeleton.ts
var SKELETON_EXT_MAP = {
  ".ts": "ts",
  ".tsx": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "ts",
  ".jsx": "ts",
  ".mjs": "ts",
  ".cjs": "ts",
  ".py": "py",
  ".pyi": "py",
  ".go": "go",
  ".rs": "rust",
  ".java": "clike",
  ".kt": "clike",
  ".kts": "clike",
  ".cs": "clike",
  ".swift": "clike",
  ".c": "clike",
  ".cc": "clike",
  ".cpp": "clike",
  ".cxx": "clike",
  ".h": "clike",
  ".hpp": "clike",
  ".hh": "clike",
  ".hxx": "clike"
};
var SKELETON_TYPE_KINDS = /* @__PURE__ */ new Set([
  "interface",
  "type",
  "enum",
  "struct",
  "trait",
  "record",
  "protocol",
  "union"
]);
var SKELETON_CONTAINER_KINDS = /* @__PURE__ */ new Set(["class", "impl", "namespace", "mod"]);
function skeletonBraceLang(lang) {
  return lang === "ts" ? "js" : lang === "go" ? "go" : lang === "rust" ? "rust" : "c";
}
function capSkeletonLine(line, maxLen = 140) {
  return line.length <= maxLen ? line : `${sliceSafeChars(line, maxLen - 3)}...`;
}
function formatSymbolLine(s) {
  const indent = "  ".repeat(s.depth);
  const span = s.endLine > s.startLine ? `L${s.startLine}-L${s.endLine}` : `L${s.startLine}`;
  const detail = s.detail ? ` ${s.detail}` : "";
  return `${indent}${span} [${s.kind}] ${s.name}${detail}`;
}
function formatStandardOutlineSection(relPath, lines, symbols, headerSuffix = "") {
  const header = `## Outline: ${relPath} (${lines.length} lines)${headerSuffix}`;
  if (symbols.length === 0) {
    return {
      kind: "static",
      fullText: `${header}
(no top-level symbols detected)`
    };
  }
  return {
    kind: "outline",
    header,
    symbols,
    fullText: `${header}
${symbols.map(formatSymbolLine).join("\n")}`
  };
}
function advancePythonTripleQuote(line, activeTriple) {
  let active = activeTriple;
  let j = 0;
  while (j < line.length) {
    if (active) {
      if (line[j] === "\\") {
        j += 2;
        continue;
      }
      if (line.startsWith(active, j)) {
        active = null;
        j += 3;
        continue;
      }
      j++;
    } else {
      const ch = line[j];
      if (ch === "#") break;
      if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
        active = line.startsWith('"""', j) ? '"""' : "'''";
        j += 3;
        continue;
      }
      if (ch === '"' || ch === "'") {
        j++;
        while (j < line.length && line[j] !== ch) {
          if (line[j] === "\\") j += 2;
          else j++;
        }
        if (j < line.length) j++;
        continue;
      }
      j++;
    }
  }
  return active;
}
function extractSkeletonImports(lines, lang) {
  const imports = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  const bLang = lang === "py" ? "c" : skeletonBraceLang(lang);
  let pyTriple = null;
  const collapseUntil = (start, maxSpan, done) => {
    const parts = [lines[start].trim()];
    let j = start + 1;
    const lim = Math.min(lines.length, start + maxSpan);
    while (j < lim) {
      const t = lines[j].trim();
      if (t && !(lang === "py" && t.startsWith("#"))) parts.push(t);
      if (done(t)) break;
      j++;
    }
    imports.push(capSkeletonLine(parts.join(" ").replace(/\s+/g, " ")));
    return Math.min(j, lines.length - 1);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (lang === "py") {
      const wasInTriple = pyTriple !== null;
      pyTriple = advancePythonTripleQuote(line, pyTriple);
      if (wasInTriple) continue;
    } else {
      const skip = state.inBlockComment || state.inBacktick || (state.rustRawHashes ?? -1) >= 0;
      scanBracesOnLine(line, state, bLang);
      if (skip) continue;
    }
    const t = line.trim();
    if (!t) continue;
    const indented = line.startsWith(" ") || line.startsWith("	");
    if (lang === "ts" && !indented) {
      if (/^import\b(?!\s*\()/.test(t)) {
        if (t.includes("{") && !t.includes("}") && !/;\s*$/.test(t)) {
          i = collapseUntil(i, 30, (s) => /\bfrom\s+['"`]/.test(s) || s.endsWith(";"));
        } else {
          imports.push(capSkeletonLine(t));
        }
      } else if (/^(?:const|let|var)\s+[^=]+=\s*require\s*\(/.test(t)) {
        imports.push(capSkeletonLine(t));
      }
    } else if (lang === "py" && !indented && /^(?:import\s+\S|from\s+\S+\s+import\b)/.test(t)) {
      if (t.includes("(") && !t.includes(")")) {
        i = collapseUntil(i, 20, (s) => s.includes(")"));
      } else {
        imports.push(capSkeletonLine(t));
      }
    } else if (lang === "go") {
      if (/^import\s*\(/.test(t)) {
        let j = i + 1;
        while (j < lines.length && !lines[j].trim().startsWith(")")) {
          const spec = lines[j].trim().replace(/\/\/.*$/, "").trim();
          if (spec.includes('"')) imports.push(capSkeletonLine(`import ${spec}`));
          j++;
        }
        i = Math.min(j, lines.length - 1);
      } else if (/^import\s+(?:[A-Za-z_.]\w*\s+)?"/.test(t)) {
        imports.push(capSkeletonLine(t));
      }
    } else if (lang === "rust" && !indented && /^(?:pub(?:\([^)]*\))?\s+)?(?:use|extern\s+crate)\s+/.test(t)) {
      if (!t.endsWith(";")) i = collapseUntil(i, 20, (s) => s.endsWith(";"));
      else imports.push(capSkeletonLine(t));
    } else if (lang === "clike" && /^(?:import\s+|using\s+(?!\()|#include\s+[<"])/.test(t)) {
      imports.push(capSkeletonLine(t));
    }
  }
  if (imports.length <= 6) return imports;
  const cmt = lang === "py" ? "#" : "//";
  return [...imports.slice(0, 6), `${cmt} ... (+${imports.length - 6} more imports)`];
}
function extractPrecedingDoc(lines, startIdx, minIdx, lang) {
  const prevIdx = startIdx - 1;
  if (prevIdx < minIdx || prevIdx < 0) return [];
  const prevTrim = lines[prevIdx].trim();
  if (!prevTrim) return [];
  const linePrefix = lang === "py" ? "#" : "//";
  if (prevTrim.startsWith(linePrefix)) {
    const block = [];
    for (let k = prevIdx; k >= minIdx && prevIdx - k < 12; k--) {
      const t = lines[k].trim();
      if (!t.startsWith(linePrefix)) break;
      const body = t.replace(lang === "py" ? /^#+\s*/ : /^\/+\s*/, "").replace(/^[-=*_]+$/, "");
      if (body.length > 0) block.unshift(lines[k]);
    }
    return block.slice(0, 2);
  }
  if (lang !== "py" && prevTrim.endsWith("*/")) {
    let openIdx = prevIdx;
    while (openIdx >= minIdx && prevIdx - openIdx < 20 && !lines[openIdx].includes("/*")) {
      openIdx--;
    }
    if (openIdx < minIdx) return [];
    const openTrim = lines[openIdx].trim();
    if (!openTrim.startsWith("/*")) return [];
    if (openIdx === prevIdx) {
      if (openTrim.indexOf("*/") !== openTrim.length - 2) return [];
    } else if (openTrim.includes("*/")) {
      return [];
    }
    if (prevIdx - openIdx + 1 <= 2) return lines.slice(openIdx, prevIdx + 1);
    const ind = /^[ \t]*/.exec(lines[startIdx])?.[0] ?? "";
    const summary2 = [];
    for (let k = openIdx; k <= prevIdx && summary2.length < 2; k++) {
      const c = lines[k].trim().replace(/^\/\*+\s?/, "").replace(/\*+\/$/, "").replace(/^\*\s?/, "").trim();
      if (c && !c.startsWith("@") && !/^[-=*_]+$/.test(c)) summary2.push(c);
    }
    if (summary2.length === 1) return [`${ind}/** ${summary2[0]} */`];
    if (summary2.length === 2) {
      return [`${ind}/** ${summary2[0]}`, `${ind} * ${summary2[1]} */`];
    }
  }
  return [];
}
function collapseBraceCallable(lines, startLine, endLine, lang, isContainer = false) {
  const startIdx = startLine - 1;
  const endIdx = Math.min(lines.length - 1, endLine - 1);
  const bLang = skeletonBraceLang(lang);
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  const sigLines = [];
  const maxIdx = Math.min(endIdx, startIdx + 5);
  for (let i = startIdx; i <= maxIdx; i++) {
    const line = lines[i];
    const scan = scanBracesOnLine(line, state, bLang, true, false);
    if (scan.open > scan.close && scan.lastTopOpenIdx >= 0) {
      const before = line.slice(0, scan.lastTopOpenIdx).trimEnd();
      const suffix = isContainer ? "{" : `{ ... } // L${startLine}-L${endLine}`;
      if (before.trim()) {
        sigLines.push(`${before} ${suffix}`);
      } else if (sigLines.length > 0) {
        sigLines[sigLines.length - 1] = `${sigLines[sigLines.length - 1].trimEnd()} ${suffix}`;
      } else {
        sigLines.push(
          isContainer ? line.trimEnd() : `${/^[ \t]*/.exec(line)?.[0] ?? ""}${suffix}`
        );
      }
      return { outLines: sigLines, headerEndLine: i + 1 };
    }
    sigLines.push(line);
    if (i === endIdx || scan.endsWithSemi && (state.parenDepth ?? 0) === 0 && scan.open === scan.close) {
      return { outLines: sigLines, headerEndLine: i + 1 };
    }
  }
  if (sigLines.length > 0) {
    const last = sigLines[sigLines.length - 1].trimEnd();
    if (isContainer) {
      if (!last.endsWith("{")) sigLines[sigLines.length - 1] = `${last} ... {`;
    } else if (endLine > startLine) {
      sigLines[sigLines.length - 1] = `${last}${maxIdx < endIdx ? ` ... { ... } // L${startLine}-L${endLine}` : ` // L${startLine}-L${endLine}`}`;
    }
  }
  return { outLines: sigLines, headerEndLine: maxIdx + 1 };
}
function collapsePythonCallable(lines, startLine, endLine, isClass = false) {
  const startIdx = startLine - 1;
  const endIdx = Math.min(lines.length - 1, endLine - 1);
  let defIdx = startIdx;
  for (let k = startIdx; k <= Math.min(endIdx, startIdx + 12); k++) {
    if (/^[ \t]*(?:async\s+def|def|class)\b/.test(lines[k])) {
      defIdx = k;
      break;
    }
  }
  const outLines = [];
  for (let k = startIdx; k < defIdx && outLines.length < 2; k++) {
    if (lines[k].trim().startsWith("@")) outLines.push(lines[k]);
  }
  let bracketDepth = 0;
  let quote = null;
  const maxIdx = Math.min(endIdx, defIdx + 5);
  for (let i = defIdx; i <= maxIdx; i++) {
    const line = lines[i];
    let colonPos = -1;
    for (let j = 0; j < line.length; ) {
      if (quote) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line.startsWith(quote, j)) {
          j += quote.length;
          quote = null;
          continue;
        }
        j++;
      } else {
        const ch = line[j];
        if (ch === "#") break;
        if (line.startsWith('"""', j) || line.startsWith("'''", j)) {
          quote = line.slice(j, j + 3);
          j += 3;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          j++;
          continue;
        }
        if ("([{".includes(ch)) bracketDepth++;
        else if (")]}".includes(ch)) bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === ":" && bracketDepth === 0) {
          colonPos = j;
          break;
        }
        j++;
      }
    }
    if (quote && quote.length === 1) quote = null;
    if (colonPos >= 0) {
      const prefix = line.slice(0, colonPos + 1).trimEnd();
      outLines.push(
        isClass ? prefix : endLine === startLine && line.length <= 120 ? line : `${prefix} ... # L${startLine}-L${endLine}`
      );
      return { outLines, headerEndLine: i + 1 };
    }
    outLines.push(line);
  }
  if (outLines.length > 0) {
    outLines[outLines.length - 1] = `${outLines[outLines.length - 1].trimEnd()}${isClass ? " ...:" : ` ... # L${startLine}-L${endLine}`}`;
  }
  return { outLines, headerEndLine: maxIdx + 1 };
}
function renderTypeBlock(lines, sym, lang) {
  const s = sym.startLine - 1;
  const e = Math.min(lines.length - 1, sym.endLine - 1);
  if (e - s + 1 <= 15) return lines.slice(s, e + 1);
  const cmt = lang === "py" ? "#" : "//";
  const lastTrim = lines[e].trim();
  if (lastTrim === "}" || lastTrim === "};") {
    return [
      ...lines.slice(s, s + 13),
      `  ${cmt} ... (L${sym.startLine + 13}-L${sym.endLine - 1})`,
      lines[e]
    ];
  }
  return [
    ...lines.slice(s, s + 14),
    `  ${cmt} ... (L${sym.startLine + 14}-L${sym.endLine})`
  ];
}
function buildTypeSkeletonBlock(docLines, lines, sym, lang) {
  const rendered = renderTypeBlock(lines, sym, lang);
  const fullText = [...docLines, ...rendered].join("\n");
  const s = sym.startLine - 1;
  const e = Math.min(lines.length - 1, sym.endLine - 1);
  if (e <= s) {
    return { text: fullText };
  }
  const lastTrim = lines[e].trim();
  const hasClosing = lastTrim === "}" || lastTrim === "};";
  const interiorEndExclusive = hasClosing ? e : e + 1;
  const totalInterior = Math.max(0, interiorEndExclusive - (s + 1));
  if (totalInterior === 0) {
    return { text: fullText };
  }
  const maxStored = hasClosing ? 12 : 13;
  const memberChunks = lines.slice(s + 1, Math.min(interiorEndExclusive, s + 1 + maxStored));
  const extraOmittedCount = Math.max(0, totalInterior - memberChunks.length);
  const firstMemberIndent = /^[ \t]*/.exec(memberChunks[0] ?? "")?.[0];
  const baseIndent = /^[ \t]*/.exec(lines[s] ?? "")?.[0] ?? "";
  const memberIndent = firstMemberIndent || `${baseIndent}  `;
  const unitLabel = hasClosing || sym.kind === "interface" || sym.kind === "struct" || sym.kind === "enum" || sym.kind === "trait" || sym.kind === "record" || sym.kind === "protocol" || sym.kind === "union" ? "members" : "lines";
  return {
    text: fullText,
    partial: {
      docLines,
      declLines: [lines[s]],
      memberChunks,
      extraOmittedCount,
      closingLine: hasClosing ? lines[e] : void 0,
      memberIndent,
      unitLabel
    }
  };
}
var CLASS_FIELD_MODIFIERS = /* @__PURE__ */ new Set([
  "public",
  "private",
  "protected",
  "internal",
  "static",
  "readonly",
  "final",
  "volatile",
  "const",
  "override",
  "declare",
  "abstract",
  "lateinit",
  "val",
  "var"
]);
function isPythonClassFieldLine(t) {
  if (t.length === 0 || t.length > 300) return false;
  if (/^(?:pass|return|raise|if|for|while|with|try|except|else|elif|assert)\b/.test(t)) {
    return false;
  }
  let eqIdx = -1;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "=" && t[i - 1] !== "=" && t[i - 1] !== "!" && t[i - 1] !== "<" && t[i - 1] !== ">" && t[i + 1] !== "=") {
      eqIdx = i;
      break;
    }
  }
  const lhs = eqIdx >= 0 ? t.slice(0, eqIdx).trimEnd() : t;
  if (!lhs) return false;
  const colonIdx = lhs.indexOf(":");
  if (colonIdx >= 0 && !lhs.slice(colonIdx + 1).trim()) return false;
  const ident = colonIdx >= 0 ? lhs.slice(0, colonIdx).trimEnd() : lhs;
  return /^[A-Za-z_]\w*$/.test(ident);
}
function isClassMemberFieldLine(t) {
  if (t.length === 0 || t.length > 300) return false;
  const core = t.endsWith(";") ? t.slice(0, -1).trimEnd() : t;
  if (!core) return false;
  let eqIdx = -1;
  for (let i = 0; i < core.length; i++) {
    if (core[i] === "=" && core[i - 1] !== "=" && core[i - 1] !== "!" && core[i - 1] !== "<" && core[i - 1] !== ">" && core[i + 1] !== "=" && core[i + 1] !== ">") {
      eqIdx = i;
      break;
    }
  }
  let lhs = core;
  if (eqIdx >= 0) {
    if (!core.slice(eqIdx + 1).trim()) return false;
    lhs = core.slice(0, eqIdx).trimEnd();
    if (!lhs) return false;
  }
  let colonIdx = -1;
  for (let i = 0; i < lhs.length; i++) {
    if (lhs[i] === ":" && lhs[i - 1] !== ":" && lhs[i + 1] !== ":") {
      colonIdx = i;
      break;
    }
  }
  let declHead = lhs;
  if (colonIdx >= 0) {
    const typeAnn = lhs.slice(colonIdx + 1).trim();
    if (!typeAnn || typeAnn.includes("=")) return false;
    declHead = lhs.slice(0, colonIdx).trimEnd();
    if (!declHead) return false;
  }
  let pos = 0;
  while (pos < declHead.length) {
    let wordEnd = pos;
    while (wordEnd < declHead.length && /[a-z]/.test(declHead[wordEnd])) {
      wordEnd++;
    }
    if (wordEnd === pos || wordEnd >= declHead.length) break;
    const sep = declHead[wordEnd];
    if (sep !== " " && sep !== "	") break;
    const word = declHead.slice(pos, wordEnd);
    if (!CLASS_FIELD_MODIFIERS.has(word)) break;
    pos = wordEnd;
    while (pos < declHead.length && (declHead[pos] === " " || declHead[pos] === "	")) {
      pos++;
    }
  }
  const rest = declHead.slice(pos);
  return /^[A-Za-z_#$][\w:<>,[\]?*& ]*$/.test(rest);
}
function scanClassMemberFields(lines, headerEndLine, classEndLine, children, lang, classIndent) {
  const fields = [];
  const inChild = (ln) => children.some((c) => ln >= c.startLine && ln <= c.endLine);
  if (lang === "py") {
    let memberInd = -1;
    for (let ln = headerEndLine + 1; ln <= classEndLine && fields.length < 12; ln++) {
      if (inChild(ln)) continue;
      const raw = lines[ln - 1];
      const t = raw.trim();
      if (!t || t.length > 300 || t.startsWith("#") || t.startsWith('"""') || t.startsWith("'''")) {
        continue;
      }
      const ind = (/^[ \t]*/.exec(raw)?.[0] ?? "").replace(/\t/g, "    ").length;
      if (ind <= classIndent) continue;
      if (memberInd === -1) memberInd = ind;
      if (ind === memberInd && isPythonClassFieldLine(t)) {
        fields.push({ line: ln, text: capSkeletonLine(raw) });
      }
    }
    return fields;
  }
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  const bLang = skeletonBraceLang(lang);
  let depth = 0;
  for (let ln = headerEndLine + 1; ln < classEndLine && fields.length < 12; ln++) {
    const raw = lines[ln - 1];
    if (inChild(ln)) {
      depth = 0;
      state.inBlockComment = false;
      state.inBacktick = false;
      state.rustRawHashes = -1;
      continue;
    }
    const skip = state.inBlockComment || state.inBacktick || (state.rustRawHashes ?? -1) >= 0 || depth > 0;
    const scan = scanBracesOnLine(raw, state, bLang);
    depth = Math.max(0, depth + scan.open - scan.close);
    if (skip || scan.open > scan.close) continue;
    const t = raw.trim();
    if (!t || t.length > 300 || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.includes("(")) {
      continue;
    }
    if (/^(?:if|for|while|switch|case|default|return|throw|try|catch|finally|else|break|continue|super|this\.|\{|\})/.test(
      t
    )) {
      continue;
    }
    if (isClassMemberFieldLine(t)) {
      fields.push({ line: ln, text: capSkeletonLine(raw) });
    }
  }
  return fields;
}
function findBalancedConstEnd(lines, startIdx) {
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false,
    parenDepth: 0
  };
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  const maxScan = Math.min(lines.length, startIdx + 2e3);
  for (let j = startIdx; j < maxScan; j++) {
    const scan = scanBracesOnLine(lines[j], state, "js");
    braceDepth += scan.open - scan.close;
    bracketDepth += scan.openBracket - scan.closeBracket;
    parenDepth += scan.openParen - scan.closeParen;
    if (braceDepth <= 0 && bracketDepth <= 0 && parenDepth <= 0 && !state.inBacktick && !state.inBlockComment && state.templateExprStack.length === 0) {
      if (j === startIdx && scan.lastCodeChar === "=" && j + 1 < maxScan) {
        continue;
      }
      return j + 1;
    }
  }
  return startIdx + 1;
}
function scanTopLevelExportedConsts(lines, existing) {
  const extras = [];
  const state = {
    inBlockComment: false,
    templateExprStack: [],
    inBacktick: false
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const skip = state.inBlockComment || state.inBacktick;
    scanBracesOnLine(line, state, "js");
    if (skip || line.startsWith(" ") || line.startsWith("	")) continue;
    const m = /^export\s+const\s+([A-Za-z_$][\w$]*)\b/.exec(line);
    if (!m?.[1] || /^export\s+const\s+enum\b/.test(line)) continue;
    const startLine = i + 1;
    if (existing.some((s) => startLine >= s.startLine && startLine <= s.endLine)) {
      continue;
    }
    const endLine = findBalancedConstEnd(lines, i);
    extras.push({ kind: "const", name: m[1], startLine, endLine, depth: 0 });
  }
  return extras;
}
function findConstRhsDelimiter(line) {
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = null;
  let inBlock = false;
  let eqIdx = -1;
  for (let k = 0; k < line.length; k++) {
    const ch = line[k];
    const next = line[k + 1];
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        k++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") {
        k++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") break;
    if (ch === "/" && next === "*") {
      inBlock = true;
      k++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    const prev = k > 0 ? line[k - 1] : "";
    if (eqIdx < 0) {
      if (ch === "(") paren++;
      else if (ch === ")") paren = Math.max(0, paren - 1);
      else if (ch === "{") brace++;
      else if (ch === "}") brace = Math.max(0, brace - 1);
      else if (ch === "[") bracket++;
      else if (ch === "]") bracket = Math.max(0, bracket - 1);
      else if (ch === "<") angle++;
      else if (ch === ">" && prev !== "=" && angle > 0) angle--;
      else if (ch === "=" && prev !== "=" && prev !== "!" && next !== "=" && next !== ">" && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
        eqIdx = k;
      }
    } else {
      if (ch === "(") paren++;
      else if (ch === ")") paren = Math.max(0, paren - 1);
      else if (ch === "<") angle++;
      else if (ch === ">" && prev !== "=" && angle > 0) angle--;
      else if (paren === 0 && angle === 0 && (ch === "{" || ch === "[")) {
        return { kind: ch, idx: k };
      }
    }
  }
  return null;
}
function buildSkeletonSection(relPath, extPath, lines, symbols, headerSuffix = "") {
  const lang = SKELETON_EXT_MAP[path6.extname(extPath).toLowerCase()] ?? null;
  if (!lang) return formatStandardOutlineSection(relPath, lines, symbols, headerSuffix);
  const extraConsts = lang === "ts" ? scanTopLevelExportedConsts(lines, symbols) : [];
  if (symbols.length === 0 && extraConsts.length === 0) {
    return formatStandardOutlineSection(relPath, lines, symbols, headerSuffix);
  }
  const all = [...symbols, ...extraConsts].sort(
    (a, b) => a.startLine - b.startLine || a.depth - b.depth || b.endLine - a.endLine
  );
  const tops = [];
  let covered = 0;
  for (const sym of all) {
    if (sym.startLine <= covered) continue;
    tops.push(sym);
    covered = Math.max(covered, sym.endLine);
  }
  const header = `## Skeleton: ${relPath} (${lines.length} lines)${headerSuffix}`;
  const blocks = [];
  const imports = extractSkeletonImports(lines, lang);
  if (imports.length > 0) {
    blocks.push({
      text: imports.join("\n"),
      ...imports.length > 1 ? {
        partial: {
          docLines: [],
          declLines: [imports[0]],
          memberChunks: imports.slice(1),
          memberIndent: "",
          unitLabel: "lines"
        }
      } : {}
    });
  }
  let prevEnd = 0;
  for (const sym of tops) {
    const docLines = extractPrecedingDoc(lines, sym.startLine - 1, prevEnd, lang);
    if (SKELETON_TYPE_KINDS.has(sym.kind)) {
      blocks.push(buildTypeSkeletonBlock(docLines, lines, sym, lang));
    } else if (SKELETON_CONTAINER_KINDS.has(sym.kind)) {
      const children = [];
      let cEnd = sym.startLine;
      for (const c of all) {
        if (c !== sym && c.startLine > sym.startLine && c.endLine <= sym.endLine && c.startLine > cEnd) {
          children.push(c);
          cEnd = Math.max(cEnd, c.endLine);
        }
      }
      const hdr = lang === "py" ? collapsePythonCallable(lines, sym.startLine, sym.endLine, true) : collapseBraceCallable(lines, sym.startLine, sym.endLine, lang, true);
      const ind = /^[ \t]*/.exec(lines[sym.startLine - 1])?.[0] ?? "";
      const fields = scanClassMemberFields(
        lines,
        hdr.headerEndLine,
        sym.endLine,
        children,
        lang,
        ind.replace(/\t/g, "    ").length
      );
      const members = [
        ...fields.map((f) => ({
          line: f.line,
          text: f.text,
          sym: null
        })),
        ...children.map((c) => ({ line: c.startLine, text: "", sym: c }))
      ].sort((a, b) => a.line - b.line);
      const hasClosing = lang !== "py" && sym.endLine > hdr.headerEndLine;
      const closingLine = hasClosing ? `${ind}}` : void 0;
      if (members.length === 0 && sym.endLine > hdr.headerEndLine) {
        const bodyLines = lang === "py" ? [`${ind}    ... # L${sym.startLine}-L${sym.endLine}`] : [`${ind}  // ... (L${sym.startLine}-L${sym.endLine})`, `${ind}}`];
        blocks.push({
          text: [...docLines, ...hdr.outLines, ...bodyLines].join("\n")
        });
      } else {
        const memberChunks = [];
        let mPrev = hdr.headerEndLine;
        for (const item of members) {
          if (!item.sym) {
            memberChunks.push(item.text);
            mPrev = Math.max(mPrev, item.line);
          } else {
            const c = item.sym;
            const cDoc = extractPrecedingDoc(lines, c.startLine - 1, mPrev, lang);
            const cBody = SKELETON_TYPE_KINDS.has(c.kind) ? renderTypeBlock(lines, c, lang) : lang === "py" ? collapsePythonCallable(lines, c.startLine, c.endLine).outLines : collapseBraceCallable(lines, c.startLine, c.endLine, lang).outLines;
            memberChunks.push([...cDoc, ...cBody].join("\n"));
            mPrev = Math.max(mPrev, c.endLine);
          }
        }
        const chunkLines = [
          ...docLines,
          ...hdr.outLines,
          ...memberChunks,
          ...closingLine ? [closingLine] : []
        ];
        const firstMemberLine = memberChunks[0]?.split("\n")[0] ?? "";
        const detectedIndent = /^[ \t]*/.exec(firstMemberLine)?.[0];
        const memberIndent = detectedIndent && detectedIndent.length > ind.length ? detectedIndent : lang === "py" ? `${ind}    ` : `${ind}  `;
        blocks.push({
          text: chunkLines.join("\n"),
          ...memberChunks.length > 0 ? {
            partial: {
              docLines,
              declLines: hdr.outLines,
              memberChunks,
              closingLine,
              memberIndent,
              unitLabel: "members"
            }
          } : {}
        });
      }
    } else if (sym.kind === "const") {
      const chunk = [...docLines];
      const first = lines[sym.startLine - 1];
      if (sym.endLine <= sym.startLine) {
        chunk.push(capSkeletonLine(first, 160));
      } else {
        const delim = findConstRhsDelimiter(first);
        if (delim?.kind === "{") {
          chunk.push(
            `${first.slice(0, delim.idx).trimEnd()} { ... } // L${sym.startLine}-L${sym.endLine}`
          );
        } else if (delim?.kind === "[") {
          chunk.push(
            `${first.slice(0, delim.idx).trimEnd()} [ ... ] // L${sym.startLine}-L${sym.endLine}`
          );
        } else {
          chunk.push(
            `${capSkeletonLine(first.trimEnd(), 120)} ... // L${sym.startLine}-L${sym.endLine}`
          );
        }
      }
      blocks.push({ text: chunk.join("\n") });
    } else if (lang === "py") {
      blocks.push({
        text: [
          ...docLines,
          ...collapsePythonCallable(lines, sym.startLine, sym.endLine).outLines
        ].join("\n")
      });
    } else {
      blocks.push({
        text: [
          ...docLines,
          ...collapseBraceCallable(lines, sym.startLine, sym.endLine, lang).outLines
        ].join("\n")
      });
    }
    prevEnd = Math.max(prevEnd, sym.endLine);
  }
  return {
    kind: "skeleton",
    header,
    blocks,
    fullText: `${header}
${blocks.map((b) => b.text).join("\n\n")}`
  };
}
function pickSkeletonOuterFooter(omitted, availChars, availBytes) {
  if (availChars < 0 || availBytes < 0) return null;
  if (omitted <= 0) return "";
  const candidates = [
    `
... (+${omitted} more skeleton items omitted; use gwh read)`,
    `
... (+${omitted} more items omitted)`,
    `
... (+${omitted} omitted)`
  ];
  for (const cand of candidates) {
    if (cand.length <= availChars && Buffer.byteLength(cand, "utf8") <= availBytes) {
      return cand;
    }
  }
  return null;
}
function pickMemberOmissionLine(omitted, memberIndent, unitLabel, availChars, availBytes) {
  const candidates = [
    `
${memberIndent}... (+${omitted} more ${unitLabel} omitted)`,
    `
... (+${omitted} ${unitLabel} omitted)`,
    `
... (+${omitted} omitted)`
  ];
  for (const cand of candidates) {
    if (cand.length <= availChars && Buffer.byteLength(cand, "utf8") <= availBytes) {
      return cand;
    }
  }
  return null;
}
function packPartialSkeletonBlock(block, availChars, availBytes, requireMember) {
  if (availChars <= 0 || availBytes <= 0) return null;
  if (block.partial) {
    const {
      docLines,
      declLines,
      memberChunks,
      extraOmittedCount = 0,
      closingLine,
      memberIndent,
      unitLabel
    } = block.partial;
    const closeStr = closingLine ? `
${closingLine}` : "";
    const closeChars = closeStr.length;
    const closeBytes = Buffer.byteLength(closeStr, "utf8");
    const attempt = (headerLines) => {
      const hdrText = headerLines.join("\n");
      const hdrChars = hdrText.length;
      const hdrBytes = Buffer.byteLength(hdrText, "utf8");
      if (hdrChars > availChars || hdrBytes > availBytes) return null;
      let usedChars2 = hdrChars;
      let usedBytes2 = hdrBytes;
      const pickedMembers = [];
      let chosenOmit = "";
      let includeClose = closeStr.length > 0;
      for (let k = 0; k < memberChunks.length; k++) {
        const chunk = memberChunks[k];
        const cChars = 1 + chunk.length;
        const cBytes = 1 + Buffer.byteLength(chunk, "utf8");
        const remOmitted = memberChunks.length - (k + 1) + extraOmittedCount;
        const nextChars = usedChars2 + cChars;
        const nextBytes = usedBytes2 + cBytes;
        if (remOmitted === 0) {
          if (nextChars + closeChars <= availChars && nextBytes + closeBytes <= availBytes) {
            pickedMembers.push(chunk);
            usedChars2 = nextChars;
            usedBytes2 = nextBytes;
            chosenOmit = "";
            includeClose = closeStr.length > 0;
          }
          break;
        }
        const omitWithClose = pickMemberOmissionLine(
          remOmitted,
          memberIndent,
          unitLabel,
          availChars - nextChars - closeChars,
          availBytes - nextBytes - closeBytes
        );
        if (omitWithClose !== null) {
          pickedMembers.push(chunk);
          usedChars2 = nextChars;
          usedBytes2 = nextBytes;
          chosenOmit = omitWithClose;
          includeClose = closeStr.length > 0;
          continue;
        }
        break;
      }
      if (pickedMembers.length > 0) {
        const tail = `${chosenOmit}${includeClose ? closeStr : ""}`;
        const text = `${hdrText}
${pickedMembers.join("\n")}${tail}`;
        if (text.length <= availChars && Buffer.byteLength(text, "utf8") <= availBytes) {
          return { text, memberCount: pickedMembers.length };
        }
      }
      if (requireMember) return null;
      const totalOmitted = memberChunks.length + extraOmittedCount;
      const zeroOmitWithClose = pickMemberOmissionLine(
        totalOmitted,
        memberIndent,
        unitLabel,
        availChars - hdrChars - closeChars,
        availBytes - hdrBytes - closeBytes
      );
      if (zeroOmitWithClose !== null) {
        return {
          text: `${hdrText}${zeroOmitWithClose}${closeStr}`,
          memberCount: 0
        };
      }
      const zeroOmitNoClose = pickMemberOmissionLine(
        totalOmitted,
        memberIndent,
        unitLabel,
        availChars - hdrChars,
        availBytes - hdrBytes
      );
      if (zeroOmitNoClose !== null) {
        return { text: `${hdrText}${zeroOmitNoClose}`, memberCount: 0 };
      }
      return null;
    };
    if (docLines.length > 0) {
      const withDoc = attempt([...docLines, ...declLines]);
      if (withDoc && withDoc.memberCount > 0) return withDoc.text;
      const noDoc = attempt(declLines);
      if (noDoc && (noDoc.memberCount > 0 || !withDoc)) return noDoc.text;
      return withDoc?.text ?? null;
    }
    return attempt(declLines)?.text ?? null;
  }
  if (requireMember) return null;
  const rawLines = block.text.split("\n");
  if (rawLines.length <= 1) return null;
  const suffix = "\n... (truncated)";
  const suffixChars = suffix.length;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const kept = [];
  let usedChars = 0;
  let usedBytes = 0;
  for (const line of rawLines) {
    const sep = kept.length === 0 ? 0 : 1;
    const nChars = usedChars + sep + line.length;
    const nBytes = usedBytes + sep + Buffer.byteLength(line, "utf8");
    if (nChars + suffixChars <= availChars && nBytes + suffixBytes <= availBytes) {
      kept.push(line);
      usedChars = nChars;
      usedBytes = nBytes;
    } else {
      break;
    }
  }
  return kept.length > 0 ? `${kept.join("\n")}${suffix}` : null;
}
function packSkeletonToBudget(header, blocks, charBudget, byteBudget) {
  const fullText = blocks.length > 0 ? `${header}
${blocks.map((b) => b.text).join("\n\n")}` : header;
  if (fullText.length <= charBudget && Buffer.byteLength(fullText, "utf8") <= byteBudget) {
    return { text: fullText, truncated: false };
  }
  const picked = [];
  let usedChars = header.length;
  let usedBytes = Buffer.byteLength(header, "utf8");
  let outerFooter = "";
  let emittedPartial = false;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const sep = picked.length === 0 ? 1 : 2;
    const remAfter = blocks.length - (i + 1);
    const nChars = usedChars + sep + block.text.length;
    const nBytes = usedBytes + sep + Buffer.byteLength(block.text, "utf8");
    const candFooter = pickSkeletonOuterFooter(remAfter, charBudget - nChars, byteBudget - nBytes);
    if (candFooter !== null) {
      picked.push(block.text);
      usedChars = nChars;
      usedBytes = nBytes;
      outerFooter = candFooter;
      continue;
    }
    let chosenPartial = null;
    let chosenFooter = "";
    if (remAfter === 0) {
      chosenPartial = packPartialSkeletonBlock(
        block,
        charBudget - (usedChars + sep),
        byteBudget - (usedBytes + sep),
        picked.length > 0
      );
      chosenFooter = "";
    } else {
      const footerCands = [
        `
... (+${remAfter} more skeleton items omitted; use gwh read)`,
        `
... (+${remAfter} more items omitted)`,
        `
... (+${remAfter} omitted)`
      ];
      for (const fc of footerCands) {
        const remC = charBudget - (usedChars + sep + fc.length);
        const remB = byteBudget - (usedBytes + sep + Buffer.byteLength(fc, "utf8"));
        if (remC <= 0 || remB <= 0) continue;
        const partial = packPartialSkeletonBlock(block, remC, remB, picked.length > 0);
        if (partial !== null) {
          chosenPartial = partial;
          chosenFooter = fc;
          break;
        }
      }
    }
    if (chosenPartial !== null) {
      picked.push(chosenPartial);
      usedChars += sep + chosenPartial.length;
      usedBytes += sep + Buffer.byteLength(chosenPartial, "utf8");
      outerFooter = chosenFooter;
      emittedPartial = true;
    } else if (picked.length > 0) {
      const totalOmitted = blocks.length - i;
      const recomputed = pickSkeletonOuterFooter(
        totalOmitted,
        charBudget - usedChars,
        byteBudget - usedBytes
      );
      if (recomputed !== null) {
        outerFooter = recomputed;
      }
    }
    break;
  }
  if (picked.length > 0) {
    return {
      text: `${header}
${picked.join("\n\n")}${outerFooter}`,
      truncated: emittedPartial || outerFooter.length > 0 || picked.length < blocks.length
    };
  }
  const fallbackFooter = pickSkeletonOuterFooter(
    blocks.length,
    charBudget - header.length,
    byteBudget - Buffer.byteLength(header, "utf8")
  );
  return {
    text: fallbackFooter ? `${header}${fallbackFooter}` : header,
    truncated: true
  };
}
function formatNestedOmissionFooter(omittedNested, compact = false) {
  return compact ? `
... (+${omittedNested} nested)` : `
... (+${omittedNested} nested symbols omitted)`;
}
function pickTopLevelOmissionFooter(omittedTop, minStart, maxEnd, hasOmittedNested, availChars, availBytes) {
  const candidates = [
    hasOmittedNested ? `
... (+${omittedTop} more top-level symbols in L${minStart}-L${maxEnd} omitted, plus nested; use gwh slices or gwh read)` : `
... (+${omittedTop} more top-level symbols in L${minStart}-L${maxEnd} omitted; use gwh slices or gwh read)`,
    `
... (+${omittedTop} more in L${minStart}-L${maxEnd} omitted)`,
    `
... (+${omittedTop} L${minStart}-L${maxEnd})`
  ];
  for (const cand of candidates) {
    if (cand.length <= availChars && Buffer.byteLength(cand, "utf8") <= availBytes) {
      return cand;
    }
  }
  return null;
}
function packOutlineToBudget(header, symbols, charBudget, byteBudget) {
  const items = symbols.map((sym) => {
    const line = formatSymbolLine(sym);
    return {
      line,
      chars: line.length + 1,
      bytes: Buffer.byteLength(line, "utf8") + 1
    };
  });
  const headerChars = header.length;
  const headerBytes = Buffer.byteLength(header, "utf8");
  let fullChars = headerChars;
  let fullBytes = headerBytes;
  for (const item of items) {
    fullChars += item.chars;
    fullBytes += item.bytes;
  }
  if (fullChars <= charBudget && fullBytes <= byteBudget) {
    return {
      text: `${header}
${items.map((it) => it.line).join("\n")}`,
      truncated: false
    };
  }
  const byDepth = /* @__PURE__ */ new Map();
  for (let idx = 0; idx < symbols.length; idx++) {
    const d = symbols[idx].depth;
    let list = byDepth.get(d);
    if (!list) {
      list = [];
      byDepth.set(d, list);
    }
    list.push(idx);
  }
  const depths = [...byDepth.keys()].sort((a, b) => a - b);
  const topDepth = depths[0] ?? 0;
  const topIndices = byDepth.get(topDepth) ?? [];
  const nestedTotalCount = symbols.length - topIndices.length;
  let topChars = headerChars;
  let topBytes = headerBytes;
  for (const idx of topIndices) {
    topChars += items[idx].chars;
    topBytes += items[idx].bytes;
  }
  if (nestedTotalCount > 0) {
    const fullNestedFooterLen = formatNestedOmissionFooter(nestedTotalCount, false).length;
    const compactNestedFooterLen = formatNestedOmissionFooter(nestedTotalCount, true).length;
    const fitsFullNested = topChars + fullNestedFooterLen <= charBudget && topBytes + fullNestedFooterLen <= byteBudget;
    const fitsCompactNested = !fitsFullNested && topChars + compactNestedFooterLen <= charBudget && topBytes + compactNestedFooterLen <= byteBudget;
    if (fitsFullNested || fitsCompactNested) {
      const useCompact = !fitsFullNested;
      const selected = new Set(topIndices);
      let usedChars = topChars;
      let usedBytes = topBytes;
      let omittedNested = nestedTotalCount;
      let stopped = false;
      for (const d of depths) {
        if (d === topDepth) continue;
        if (stopped) break;
        const indices = byDepth.get(d);
        for (const idx of indices) {
          const item = items[idx];
          const nextOmitted = omittedNested - 1;
          const nextFooterLen = nextOmitted > 0 ? formatNestedOmissionFooter(nextOmitted, useCompact).length : 0;
          if (usedChars + item.chars + nextFooterLen <= charBudget && usedBytes + item.bytes + nextFooterLen <= byteBudget) {
            selected.add(idx);
            usedChars += item.chars;
            usedBytes += item.bytes;
            omittedNested = nextOmitted;
          } else {
            stopped = true;
            break;
          }
        }
      }
      const ordered = [...selected].sort((a, b) => a - b);
      const footer = omittedNested > 0 ? formatNestedOmissionFooter(omittedNested, useCompact) : "";
      if (ordered.length === 0) {
        return { text: `${header}${footer}`, truncated: omittedNested > 0 };
      }
      return {
        text: `${header}
${ordered.map((idx) => items[idx].line).join("\n")}${footer}`,
        truncated: omittedNested > 0
      };
    }
  }
  const m = topIndices.length;
  const suffixMinStart = new Array(m);
  const suffixMaxEnd = new Array(m);
  for (let k = m - 1; k >= 0; k--) {
    const sym = symbols[topIndices[k]];
    if (k === m - 1) {
      suffixMinStart[k] = sym.startLine;
      suffixMaxEnd[k] = sym.endLine;
    } else {
      suffixMinStart[k] = Math.min(sym.startLine, suffixMinStart[k + 1]);
      suffixMaxEnd[k] = Math.max(sym.endLine, suffixMaxEnd[k + 1]);
    }
  }
  const tryPackPrefixWithTier = (tier) => {
    let usedChars = headerChars;
    let usedBytes = headerBytes;
    let pickedCount = 0;
    let chosenFooter = "";
    for (let k = 0; k < m; k++) {
      const nextOmitted = m - (k + 1);
      const item = items[topIndices[k]];
      if (nextOmitted === 0) {
        if (usedChars + item.chars <= charBudget && usedBytes + item.bytes <= byteBudget) {
          pickedCount = k + 1;
          chosenFooter = "";
        }
        break;
      }
      const remChars = charBudget - (usedChars + item.chars);
      const remBytes = byteBudget - (usedBytes + item.bytes);
      const candFooter = tier === "full" ? (() => {
        const full = nestedTotalCount > 0 ? `
... (+${nextOmitted} more top-level symbols in L${suffixMinStart[k + 1]}-L${suffixMaxEnd[k + 1]} omitted, plus nested; use gwh slices or gwh read)` : `
... (+${nextOmitted} more top-level symbols in L${suffixMinStart[k + 1]}-L${suffixMaxEnd[k + 1]} omitted; use gwh slices or gwh read)`;
        return full.length <= remChars && Buffer.byteLength(full, "utf8") <= remBytes ? full : null;
      })() : pickTopLevelOmissionFooter(
        nextOmitted,
        suffixMinStart[k + 1],
        suffixMaxEnd[k + 1],
        nestedTotalCount > 0,
        remChars,
        remBytes
      );
      if (candFooter !== null) {
        usedChars += item.chars;
        usedBytes += item.bytes;
        pickedCount = k + 1;
        chosenFooter = candFooter;
      } else {
        break;
      }
    }
    return { pickedCount, footer: chosenFooter };
  };
  let packed = tryPackPrefixWithTier("full");
  if (packed.pickedCount === 0) {
    packed = tryPackPrefixWithTier("compact");
  }
  if (packed.pickedCount > 0) {
    const pickedLines = topIndices.slice(0, packed.pickedCount).map((idx) => items[idx].line);
    return {
      text: `${header}
${pickedLines.join("\n")}${packed.footer}`,
      truncated: packed.pickedCount < m || nestedTotalCount > 0
    };
  }
  const fallbackFooter = m > 0 ? pickTopLevelOmissionFooter(
    m,
    suffixMinStart[0],
    suffixMaxEnd[0],
    nestedTotalCount > 0,
    charBudget - headerChars,
    byteBudget - headerBytes
  ) : null;
  return {
    text: fallbackFooter ? `${header}${fallbackFooter}` : header,
    truncated: true
  };
}

// src/commands/search.ts
var registeredBatchDispatcher;
function registerBatchDispatcher(fn) {
  registeredBatchDispatcher = fn;
}
var ALLOWED_BATCH_COMMANDS = /* @__PURE__ */ new Set([
  "read",
  "grep",
  "glob",
  "outline",
  "symbol",
  "related",
  "slices",
  "search",
  "batch_search",
  "pack",
  "stat",
  "edit",
  "write",
  "todo",
  "ctx",
  "job"
]);
var TYPE_EXTENSIONS = {
  ts: [".ts", ".tsx", ".mts", ".cts"],
  js: [".js", ".jsx", ".mjs", ".cjs"],
  py: [".py", ".pyi"],
  go: [".go"],
  rs: [".rs"],
  rust: [".rs"],
  java: [".java"],
  kt: [".kt", ".kts"],
  cs: [".cs"],
  c: [".c", ".h"],
  cpp: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"],
  md: [".md", ".mdx"],
  json: [".json", ".jsonc"],
  yaml: [".yml", ".yaml"],
  yml: [".yml", ".yaml"],
  css: [".css", ".scss", ".less"],
  html: [".html", ".htm"],
  sh: [".sh", ".bash", ".zsh"],
  ps1: [".ps1", ".psm1"],
  sql: [".sql"]
};
function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (ch === "?") {
      re += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "{") {
      const close = normalized.indexOf("}", i + 1);
      if (close !== -1) {
        const alts = normalized.slice(i + 1, close).split(",").map((s) => s.replace(/[.+^$|()[\]\\]/g, "\\$&"));
        re += `(?:${alts.join("|")})`;
        i = close + 1;
        continue;
      }
    }
    if (/[.+^$|()[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i += 1;
  }
  re += "$";
  return new RegExp(re, process.platform === "win32" ? "i" : "");
}
function matchesGlob(relPosix, pattern) {
  const normalized = pattern.replace(/\\/g, "/");
  const isNegated = normalized.startsWith("!");
  const raw = isNegated ? normalized.slice(1) : normalized;
  const re = globToRegExp(raw);
  const matched = !raw.includes("/") ? re.test(path7.posix.basename(relPosix)) || re.test(relPosix) : re.test(relPosix);
  return isNegated ? !matched : matched;
}
function walkWorkspaceFiles(cwd, rootDir, options) {
  const results = [];
  const skipReference = options?.skipReference ?? true;
  const maxFiles = options?.maxFiles ?? Infinity;
  function visit(dir) {
    if (results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs5.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const full = path7.join(dir, entry.name);
      const rel = toDisplayPath(cwd, full);
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        if (skipReference && entry.name === "reference") continue;
        if (rel === ".harness/state" || rel.startsWith(".harness/state/")) continue;
        if (options?.skipHarnessAll && entry.name === ".harness") continue;
        visit(full);
      } else if (entry.isFile()) {
        let mtimeMs = 0;
        try {
          mtimeMs = fs5.statSync(full).mtimeMs;
        } catch {
          continue;
        }
        results.push({ absPath: full, relPosix: rel, mtimeMs });
      }
    }
  }
  const st = fs5.existsSync(rootDir) ? fs5.statSync(rootDir) : void 0;
  if (!st) return results;
  if (st.isFile()) {
    return [
      {
        absPath: rootDir,
        relPosix: toDisplayPath(cwd, rootDir),
        mtimeMs: st.mtimeMs
      }
    ];
  }
  visit(rootDir);
  return results;
}
function handleSearchError(err) {
  if (err instanceof FileEncodingError) {
    return { exitCode: EXIT_CODES.ENCODING_OR_BINARY, stderr: `Error: ${err.message}
` };
  }
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}
` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
  };
}
var rgAvailableCache;
function isRgAvailable() {
  if (rgAvailableCache !== void 0) return rgAvailableCache;
  const res = spawnSync2("rg", ["--version"], { stdio: "ignore", windowsHide: true });
  rgAvailableCache = !res.error && res.status === 0;
  return rgAvailableCache;
}
function normalizeRgLine(cwd, line) {
  const trimmed = line.replace(/\r$/, "");
  const cleaned = trimmed.replace(/^\.[\\/]/, "");
  const normCwd = path7.resolve(cwd).replace(/\\/g, "/");
  const normLine = cleaned.replace(/\\/g, "/");
  if (normLine.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return normLine.slice(normCwd.length + 1);
  }
  const colonIdx = cleaned.indexOf(":");
  if (colonIdx > 0) {
    const prefix = cleaned.slice(0, colonIdx).replace(/\\/g, "/");
    return prefix + cleaned.slice(colonIdx);
  }
  return cleaned.replace(/\\/g, "/");
}
function normalizeRgFilePath(cwd, rawFile) {
  const cleaned = rawFile.replace(/\\/g, "/").replace(/^\.\//, "");
  const normCwd = path7.resolve(cwd).replace(/\\/g, "/");
  if (cleaned.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return cleaned.slice(normCwd.length + 1);
  }
  return cleaned;
}
function runNodeStructuredSearch(opts) {
  const flags = opts.ignoreCase ? "i" : "";
  const regex = opts.fixedStrings ? new RegExp(opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags) : new RegExp(opts.pattern, flags);
  const files = opts.walkedFilesCache ?? walkWorkspaceFiles(opts.cwd, opts.targetAbs, { skipReference: true });
  const allowedExts = opts.typeFilter ? TYPE_EXTENSIONS[opts.typeFilter.toLowerCase()] : void 0;
  const maxMatches = opts.maxMatches ?? 200;
  const ctxLines = Math.max(0, opts.contextLines ?? 0);
  const outFiles = [];
  let totalMatches = 0;
  let truncated = false;
  for (const file of files) {
    if (opts.targetDisplay !== ".") {
      const prefix = opts.targetDisplay + "/";
      if (file.relPosix !== opts.targetDisplay && !file.relPosix.startsWith(prefix)) {
        continue;
      }
    }
    if (opts.globFilter && !matchesGlob(file.relPosix, opts.globFilter)) continue;
    if (allowedExts) {
      const ext = path7.extname(file.relPosix).toLowerCase();
      if (!allowedExts.includes(ext)) continue;
    }
    let buf;
    try {
      buf = fs5.readFileSync(file.absPath);
    } catch {
      continue;
    }
    if (isBinaryBuffer(buf)) continue;
    let text;
    try {
      text = decodeTextBuffer(buf, file.relPosix).text;
    } catch {
      continue;
    }
    const lines = text.split("\n");
    const matchedIndices = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (regex.test(lines[i])) {
        matchedIndices.push(i);
        totalMatches += 1;
        if (totalMatches >= maxMatches) {
          truncated = true;
          break;
        }
      }
    }
    if (matchedIndices.length > 0) {
      const matchSet = new Set(matchedIndices);
      const included = /* @__PURE__ */ new Set();
      for (const idx of matchedIndices) {
        const start = Math.max(0, idx - ctxLines);
        const end = Math.min(lines.length - 1, idx + ctxLines);
        for (let k = start; k <= end; k += 1) included.add(k);
      }
      const sorted = [...included].sort((a, b) => a - b);
      const lineMatches = sorted.map((idx) => ({
        lineNumber: idx + 1,
        text: lines[idx],
        isMatch: matchSet.has(idx)
      }));
      outFiles.push({ file: file.relPosix, lines: lineMatches });
    }
    if (truncated) break;
  }
  return { files: outFiles, totalMatches, truncated };
}
async function runStructuredSearch(opts) {
  const forceNode = process.env.GWH_DISABLE_RG === "1";
  const maxMatches = opts.maxMatches ?? 200;
  if (forceNode || !isRgAvailable()) {
    return runNodeStructuredSearch(opts);
  }
  const rgArgs = [
    "--json",
    "--color=never",
    "--glob=!.git/**",
    "--glob=!.harness/state/**",
    "--glob=!node_modules/**",
    "--glob=!reference/**"
  ];
  if (opts.fixedStrings) rgArgs.push("-F");
  if (opts.ignoreCase) rgArgs.push("-i");
  if (opts.globFilter) rgArgs.push("-g", opts.globFilter);
  if (opts.typeFilter) rgArgs.push("-t", opts.typeFilter);
  if (opts.contextLines && opts.contextLines > 0) rgArgs.push("-C", String(opts.contextLines));
  rgArgs.push("--", opts.pattern, opts.targetDisplay);
  return new Promise((resolve, reject) => {
    const child = spawn2("rg", rgArgs, {
      cwd: opts.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const fileMap = /* @__PURE__ */ new Map();
    let totalMatches = 0;
    let truncated = false;
    let leftover = "";
    let stderrText = "";
    let stopped = false;
    const processLine = (rawLine) => {
      if (!rawLine || stopped) return;
      let ev;
      try {
        ev = JSON.parse(rawLine);
      } catch {
        return;
      }
      if (ev.type !== "match" && ev.type !== "context") return;
      const fileRaw = ev.data?.path?.text;
      const lineNum = ev.data?.line_number;
      const textRaw = ev.data?.lines?.text ?? "";
      if (!fileRaw || typeof lineNum !== "number") return;
      const relFile = normalizeRgFilePath(opts.cwd, fileRaw);
      const lineText = textRaw.replace(/\r?\n$/, "");
      let list = fileMap.get(relFile);
      if (!list) {
        list = [];
        fileMap.set(relFile, list);
      }
      const isMatch = ev.type === "match";
      list.push({ lineNumber: lineNum, text: lineText, isMatch });
      if (isMatch) {
        totalMatches += 1;
        if (totalMatches >= maxMatches) {
          truncated = true;
          stopped = true;
          try {
            child.kill();
          } catch {
          }
        }
      }
    };
    child.stdout?.on("data", (chunk) => {
      if (stopped) return;
      leftover += chunk.toString("utf8");
      let nlIdx = leftover.indexOf("\n");
      while (nlIdx !== -1) {
        const line = leftover.slice(0, nlIdx).trim();
        leftover = leftover.slice(nlIdx + 1);
        processLine(line);
        if (stopped) break;
        nlIdx = leftover.indexOf("\n");
      }
    });
    child.stderr?.on("data", (chunk) => {
      if (stderrText.length < 4096) {
        stderrText += chunk.toString("utf8");
      }
    });
    child.on("error", () => {
      resolve(runNodeStructuredSearch(opts));
    });
    child.on("close", (code) => {
      if (!stopped && leftover.trim().length > 0) {
        processLine(leftover.trim());
      }
      if (!stopped && code === 2) {
        reject(new Error(`rg failed: ${stderrText.trim() || "invalid pattern"}`));
        return;
      }
      const files = [...fileMap.entries()].map(([file, lines]) => ({
        file,
        lines
      }));
      resolve({ files, totalMatches, truncated });
    });
  });
}
function computeLineIndexTable(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}
function offsetToLineIndex(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
function runNodeFallbackGrep(opts) {
  const files = walkWorkspaceFiles(opts.cwd, opts.targetAbs, { skipReference: false });
  const allowedExts = opts.typeFilter ? TYPE_EXTENSIONS[opts.typeFilter.toLowerCase()] : void 0;
  const linesOut = [];
  let fileCount = 0;
  let occurrenceCount = 0;
  for (const file of files) {
    if (opts.globFilter && !matchesGlob(file.relPosix, opts.globFilter)) continue;
    if (allowedExts) {
      const ext = path7.extname(file.relPosix).toLowerCase();
      if (!allowedExts.includes(ext)) continue;
    }
    let buf;
    try {
      buf = fs5.readFileSync(file.absPath);
    } catch {
      continue;
    }
    if (isBinaryBuffer(buf)) continue;
    let text;
    try {
      text = decodeTextBuffer(buf, file.relPosix).text;
    } catch {
      continue;
    }
    const lines = text.split("\n");
    if (opts.multiline) {
      const flags = `${opts.ignoreCase ? "i" : ""}gms`;
      const regex = new RegExp(opts.pattern, flags);
      const lineStarts = computeLineIndexTable(text);
      const matches = [];
      let m;
      while ((m = regex.exec(text)) !== null) {
        const startLineIdx = offsetToLineIndex(lineStarts, m.index);
        const endOffset = Math.max(m.index, m.index + Math.max(1, m[0].length) - 1);
        const endLineIdx = offsetToLineIndex(lineStarts, endOffset);
        matches.push({ startLineIdx, endLineIdx, matched: m[0] });
        if (m[0].length === 0) regex.lastIndex += 1;
      }
      if (matches.length === 0) continue;
      fileCount += 1;
      occurrenceCount += matches.length;
      if (opts.mode === "files") {
        linesOut.push(file.relPosix);
      } else if (opts.mode === "count") {
        linesOut.push(`${file.relPosix}:${matches.length}`);
      } else if (opts.onlyMatching) {
        for (const item of matches) {
          const segs = item.matched.split("\n");
          for (let k = 0; k < segs.length; k++) {
            linesOut.push(`${file.relPosix}:${item.startLineIdx + k + 1}:${segs[k]}`);
          }
        }
      } else {
        const matchLines = /* @__PURE__ */ new Set();
        const included = /* @__PURE__ */ new Set();
        for (const item of matches) {
          for (let k = item.startLineIdx; k <= item.endLineIdx; k++) matchLines.add(k);
          const s = Math.max(0, item.startLineIdx - opts.beforeCtx);
          const e = Math.min(lines.length - 1, item.endLineIdx + opts.afterCtx);
          for (let k = s; k <= e; k++) included.add(k);
        }
        const sorted = [...included].sort((a, b) => a - b);
        for (const idx of sorted) {
          const sep = matchLines.has(idx) ? ":" : "-";
          linesOut.push(`${file.relPosix}:${idx + 1}${sep}${lines[idx]}`);
        }
      }
      continue;
    }
    const lineRegex = new RegExp(opts.pattern, `${opts.ignoreCase ? "i" : ""}g`);
    const matchedIndices = [];
    const onlyMatchItems = [];
    for (let i = 0; i < lines.length; i += 1) {
      lineRegex.lastIndex = 0;
      let m;
      let lineMatched = false;
      while ((m = lineRegex.exec(lines[i])) !== null) {
        lineMatched = true;
        onlyMatchItems.push({ idx: i, matched: m[0] });
        if (m[0].length === 0) lineRegex.lastIndex += 1;
        if (!opts.onlyMatching) break;
      }
      if (lineMatched) {
        matchedIndices.push(i);
      }
    }
    if (matchedIndices.length === 0) continue;
    fileCount += 1;
    occurrenceCount += opts.onlyMatching ? onlyMatchItems.length : matchedIndices.length;
    if (opts.mode === "files") {
      linesOut.push(file.relPosix);
    } else if (opts.mode === "count") {
      linesOut.push(`${file.relPosix}:${matchedIndices.length}`);
    } else if (opts.onlyMatching) {
      for (const item of onlyMatchItems) {
        linesOut.push(`${file.relPosix}:${item.idx + 1}:${item.matched}`);
      }
    } else {
      const included = /* @__PURE__ */ new Set();
      for (const idx of matchedIndices) {
        const start = Math.max(0, idx - opts.beforeCtx);
        const end = Math.min(lines.length - 1, idx + opts.afterCtx);
        for (let k = start; k <= end; k += 1) included.add(k);
      }
      const matchSet = new Set(matchedIndices);
      const sorted = [...included].sort((a, b) => a - b);
      for (const idx of sorted) {
        const sep = matchSet.has(idx) ? ":" : "-";
        linesOut.push(`${file.relPosix}:${idx + 1}${sep}${lines[idx]}`);
      }
    }
  }
  return { lines: linesOut, fileCount, occurrenceCount };
}
function summarizeGrepLines(mode, rawLines) {
  if (mode === "files") {
    const fileCount2 = rawLines.length;
    return {
      fileCount: fileCount2,
      occurrenceCount: fileCount2,
      header: `Found ${fileCount2} file${fileCount2 === 1 ? "" : "s"}`
    };
  }
  if (mode === "count") {
    let total = 0;
    for (const line of rawLines) {
      const lastColon = line.lastIndexOf(":");
      const n = lastColon >= 0 ? Number.parseInt(line.slice(lastColon + 1), 10) : 0;
      if (Number.isFinite(n)) total += n;
    }
    const fileCount2 = rawLines.length;
    return {
      fileCount: fileCount2,
      occurrenceCount: total,
      header: `Found ${total} occurrence${total === 1 ? "" : "s"} across ${fileCount2} file${fileCount2 === 1 ? "" : "s"}`
    };
  }
  const files = /* @__PURE__ */ new Set();
  let matches = 0;
  for (const line of rawLines) {
    if (line === "--") continue;
    const m = /^([^:]+):\d+:/.exec(line);
    if (m) {
      files.add(m[1]);
      matches += 1;
    } else {
      const ctxM = /^([^:]+):\d+-/.exec(line);
      if (ctxM) files.add(ctxM[1]);
    }
  }
  const fileCount = files.size;
  return {
    fileCount,
    occurrenceCount: matches,
    header: `Found ${matches} occurrence${matches === 1 ? "" : "s"} across ${fileCount} file${fileCount === 1 ? "" : "s"}`
  };
}
async function handleGrep(args, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set([
      "-m",
      "--mode",
      "-g",
      "--glob",
      "-t",
      "--type",
      "-C",
      "-A",
      "-B",
      "--limit",
      "--offset"
    ]);
    const positionals = getPositionalArgs(args, valueFlags);
    const pattern = positionals[0];
    if (!pattern) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh grep <pattern> [path] [-m files|content|count] [-g glob] [-t type] [-i] [-U|--multiline] [-o|--only-matching] [-C N] [-A N] [-B N] [--limit N] [--offset N]\n"
      };
    }
    const targetInput = positionals[1] ?? ".";
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(
      ctx.cwd,
      targetInput
    );
    if (!fs5.existsSync(targetAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Search path not found: ${targetDisplay}
`
      };
    }
    const rawMode = (extractFlagValue(args, "--mode", "-m") ?? "files").toLowerCase();
    const mode = rawMode === "content" ? "content" : rawMode === "count" ? "count" : rawMode === "files" || rawMode === "files_with_matches" ? "files" : "files";
    const globFilter = extractFlagValue(args, "--glob", "-g");
    const typeFilter = extractFlagValue(args, "--type", "-t");
    const ignoreCase = hasFlag(args, "--ignore-case", "-i");
    const multiline = hasFlag(args, "--multiline", "-U");
    const onlyMatching = hasFlag(args, "--only-matching", "-o");
    const ctxAll = Number.parseInt(extractFlagValue(args, "-C") ?? "0", 10) || 0;
    const beforeCtx = Number.parseInt(extractFlagValue(args, "-B") ?? String(ctxAll), 10) || 0;
    const afterCtx = Number.parseInt(extractFlagValue(args, "-A") ?? String(ctxAll), 10) || 0;
    const defaultLimit = ctx.ptcInternal ? 5e3 : 250;
    const limit = Math.max(
      1,
      Number.parseInt(extractFlagValue(args, "--limit") ?? String(defaultLimit), 10) || defaultLimit
    );
    const offset = Math.max(0, Number.parseInt(extractFlagValue(args, "--offset") ?? "0", 10) || 0);
    const forceNode = process.env.GWH_DISABLE_RG === "1";
    let rawLines = [];
    if (!forceNode && isRgAvailable()) {
      const rgArgs = [
        "--color=never",
        "--no-heading",
        "--glob=!.git/**",
        "--glob=!.harness/state/**",
        "--glob=!node_modules/**"
      ];
      if (mode === "files") {
        rgArgs.push("--files-with-matches");
      } else if (mode === "count") {
        rgArgs.push("--count", "--with-filename");
      } else {
        rgArgs.push("--line-number", "--with-filename");
        if (onlyMatching) rgArgs.push("-o");
        if (beforeCtx > 0 && !onlyMatching) rgArgs.push("-B", String(beforeCtx));
        if (afterCtx > 0 && !onlyMatching) rgArgs.push("-A", String(afterCtx));
      }
      if (ignoreCase) rgArgs.push("-i");
      if (multiline) rgArgs.push("-U", "--multiline-dotall");
      if (globFilter) rgArgs.push("-g", globFilter);
      if (typeFilter) rgArgs.push("-t", typeFilter);
      rgArgs.push("--", pattern, targetDisplay);
      const res = spawnSync2("rg", rgArgs, {
        cwd: ctx.cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      });
      if (res.error) {
        rawLines = runNodeFallbackGrep({
          cwd: ctx.cwd,
          targetAbs,
          pattern,
          mode,
          globFilter,
          typeFilter,
          ignoreCase,
          multiline,
          onlyMatching,
          beforeCtx,
          afterCtx
        }).lines;
      } else if (res.status === 2) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: rg failed: ${(res.stderr || "").trim()}
`
        };
      } else if (res.status === 0 && res.stdout) {
        rawLines = res.stdout.split("\n").filter((l) => l.length > 0).map((l) => normalizeRgLine(ctx.cwd, l));
      }
    } else {
      rawLines = runNodeFallbackGrep({
        cwd: ctx.cwd,
        targetAbs,
        pattern,
        mode,
        globFilter,
        typeFilter,
        ignoreCase,
        multiline,
        onlyMatching,
        beforeCtx,
        afterCtx
      }).lines;
    }
    if (rawLines.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no matches)\n",
        data: { mode, fileCount: 0, occurrenceCount: 0, totalLines: 0, lines: [] }
      };
    }
    const summary2 = summarizeGrepLines(mode, rawLines);
    const total = rawLines.length;
    const paged = rawLines.slice(offset, offset + limit);
    if (ctx.json) {
      const payload = {
        mode,
        summary: summary2.header,
        fileCount: summary2.fileCount,
        occurrenceCount: summary2.occurrenceCount,
        totalLines: total,
        offset,
        limit,
        truncated: offset + paged.length < total,
        lines: paged
      };
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(payload, null, 2) + "\n",
        data: payload
      };
    }
    let output = `${summary2.header}
${paged.join("\n")}`;
    if (offset + paged.length < total) {
      output += `
... [showing ${offset + 1}-${offset + paged.length} of ${total} lines; pass --offset ${offset + paged.length} --limit ${limit}]`;
    }
    if (!ctx.ptcInternal && utf8Bytes(output) > ctx.config.budgets.grepSpillBytes) {
      const spilled = spillOutputToArtifact(
        ctx.cwd,
        "grep",
        `${summary2.header}
${rawLines.join("\n")}`,
        2048
      );
      return {
        exitCode: EXIT_CODES.OK,
        stdout: spilled.output + "\n",
        data: {
          mode,
          summary: summary2.header,
          fileCount: summary2.fileCount,
          occurrenceCount: summary2.occurrenceCount,
          totalLines: total,
          spilledPath: spilled.displayPath,
          artifactId: spilled.artifactId
        }
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: output + "\n",
      data: {
        mode,
        summary: summary2.header,
        fileCount: summary2.fileCount,
        occurrenceCount: summary2.occurrenceCount,
        totalLines: total,
        lines: paged
      }
    };
  } catch (err) {
    return handleSearchError(err);
  }
}
async function handleGlob(args, ctx) {
  try {
    const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set(["--sort", "--limit"]));
    const pattern = positionals[0] ?? "**/*";
    const dirInput = positionals[1] ?? ".";
    const sortMode = (extractFlagValue(args, "--sort") ?? "mtime").toLowerCase();
    const defaultLimit = ctx.ptcInternal ? 2e3 : 100;
    const limit = Math.max(
      1,
      Number.parseInt(extractFlagValue(args, "--limit") ?? String(defaultLimit), 10) || defaultLimit
    );
    const { absPath: rootAbs, displayPath: rootDisplay } = resolveWorkspacePath(ctx.cwd, dirInput);
    if (!fs5.existsSync(rootAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Directory not found: ${rootDisplay}
`
      };
    }
    const allFiles = walkWorkspaceFiles(ctx.cwd, rootAbs, { skipReference: true });
    const matched = allFiles.filter((f) => {
      const relFromRoot = rootDisplay === "." ? f.relPosix : f.relPosix.startsWith(rootDisplay + "/") ? f.relPosix.slice(rootDisplay.length + 1) : f.relPosix;
      return matchesGlob(relFromRoot, pattern) || matchesGlob(f.relPosix, pattern);
    });
    if (sortMode === "path") {
      matched.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
    } else {
      matched.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPosix.localeCompare(b.relPosix));
    }
    if (matched.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no files matched)\n",
        data: { total: 0, truncated: false, files: [] }
      };
    }
    const shown = matched.slice(0, limit).map((f) => f.relPosix);
    const payload = { total: matched.length, truncated: matched.length > limit, files: shown };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(payload, null, 2) + "\n",
        data: payload
      };
    }
    let out = shown.join("\n");
    if (matched.length > limit) {
      out += `
... [showing ${limit} of ${matched.length} files; refine glob pattern or pass --limit N]`;
    }
    const imageMatches = matched.filter((f) => isImageFilePath(f.relPosix));
    let imageBatchGuard;
    if (imageMatches.length >= IMAGE_BATCH_COUNT_THRESHOLD) {
      let imgBytes = 0;
      for (const img of imageMatches) {
        try {
          imgBytes += fs5.statSync(img.absPath).size;
        } catch {
        }
      }
      const sampleDir = path7.posix.dirname(imageMatches[0].relPosix);
      imageBatchGuard = {
        count: imageMatches.length,
        totalBytes: imgBytes > 0 ? imgBytes : void 0,
        targetHint: sampleDir === "." ? pattern : sampleDir
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: out + "\n",
      data: payload,
      ...imageBatchGuard ? { reminderEvent: { imageBatchGuard } } : {}
    };
  } catch (err) {
    return handleSearchError(err);
  }
}
async function handleOutline(args, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set(["--limit", "--mode", "-m", "--max-bytes"]);
    const positionals = getPositionalArgs(args, valueFlags);
    if (positionals.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh outline <path> [path2...] [--mode outline|skeleton] [--max-bytes 16000] [--limit N]\n"
      };
    }
    const modeRaw = (extractFlagValue(args, "--mode", "-m") ?? "outline").toLowerCase();
    const mode = modeRaw === "skeleton" ? "skeleton" : "outline";
    const limitFlag = extractFlagValue(args, "--limit");
    const symbolLimit = limitFlag !== void 0 ? Math.max(1, Number.parseInt(limitFlag, 10) || 200) : void 0;
    const defaultMaxBytes = ctx.ptcInternal ? 512 * 1024 : 16e3;
    const maxBytesRaw = Number.parseInt(
      extractFlagValue(args, "--max-bytes") ?? String(defaultMaxBytes),
      10
    );
    const maxBytes = Number.isFinite(maxBytesRaw) && maxBytesRaw > 0 ? maxBytesRaw : defaultMaxBytes;
    const maxChars = maxBytes;
    const sectionEntries = [];
    const jsonEntries = [];
    for (const target of positionals) {
      let absPath;
      let displayPath;
      try {
        ({ absPath, displayPath } = resolveWorkspacePath(ctx.cwd, target));
      } catch (err) {
        if (positionals.length === 1) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        sectionEntries.push({ kind: "static", fullText: `## Outline: ${target}
ERROR: ${msg}` });
        jsonEntries.push({
          path: target,
          mode,
          lineCount: 0,
          symbols: [],
          text: "",
          error: msg
        });
        continue;
      }
      if (!fs5.existsSync(absPath)) {
        if (positionals.length === 1) {
          return {
            exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
            stderr: `Error: File not found: ${displayPath}
`
          };
        }
        sectionEntries.push({
          kind: "static",
          fullText: `## ${mode === "skeleton" ? "Skeleton" : "Outline"}: ${displayPath}
ERROR: File not found`
        });
        jsonEntries.push({
          path: displayPath,
          mode,
          lineCount: 0,
          symbols: [],
          text: "",
          error: "File not found"
        });
        continue;
      }
      const buf = fs5.readFileSync(absPath);
      const decoded = decodeTextBuffer(buf, displayPath);
      const lines = decoded.text.split("\n");
      const rawSymbols = extractSymbolsFromLines(absPath, lines);
      const symbols = symbolLimit !== void 0 ? rawSymbols.slice(0, symbolLimit) : rawSymbols;
      const sec = mode === "skeleton" ? buildSkeletonSection(displayPath, absPath, lines, symbols) : formatStandardOutlineSection(displayPath, lines, symbols);
      sectionEntries.push(sec);
      jsonEntries.push({
        path: displayPath,
        mode,
        lineCount: lines.length,
        symbols,
        text: sec.fullText
      });
    }
    const separator = "\n\n";
    const sepBytes = utf8Bytes(separator) * Math.max(0, sectionEntries.length - 1);
    const charSizes = sectionEntries.map((s) => s.fullText.length);
    const byteSizes = sectionEntries.map((s) => utf8Bytes(s.fullText));
    const totalBytes = byteSizes.reduce((sum, n) => sum + n, 0) + sepBytes;
    let rendered;
    if (totalBytes <= maxBytes) {
      rendered = sectionEntries.map((s) => s.fullText).join(separator);
    } else {
      const availBytes = Math.max(256, maxBytes - sepBytes);
      const availChars = Math.max(256, maxChars - separator.length * (sectionEntries.length - 1));
      const charBudgets = computeWaterFillBudgets(charSizes, availChars);
      const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);
      const packedSections = sectionEntries.map((entry, idx) => {
        const exceeds = charSizes[idx] > charBudgets[idx] || byteSizes[idx] > byteBudgets[idx];
        if (entry.kind === "outline" && exceeds) {
          return packOutlineToBudget(entry.header, entry.symbols, charBudgets[idx], byteBudgets[idx]).text;
        }
        if (entry.kind === "skeleton" && exceeds) {
          return packSkeletonToBudget(entry.header, entry.blocks, charBudgets[idx], byteBudgets[idx]).text;
        }
        return entry.fullText;
      });
      rendered = fitSectionsToByteBudget(packedSections, maxChars, maxBytes, separator);
    }
    const data = { mode, files: jsonEntries };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(data, null, 2) + "\n",
        data
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: rendered + "\n",
      data
    };
  } catch (err) {
    return handleSearchError(err);
  }
}
async function handleBatch(args, ctx) {
  try {
    if (!registeredBatchDispatcher) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Error: Batch dispatcher is not initialized.\n"
      };
    }
    const raw = loadJsonPayload(
      args,
      ctx,
      { fallbackToPipedStdin: true }
    );
    const ops = Array.isArray(raw) ? raw : raw.ops ?? raw.operations;
    if (!Array.isArray(ops) || ops.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Error: `gwh batch` expects a non-empty JSON array of `{ "cmd": "...", "args": [...] }`.\n'
      };
    }
    const results = [];
    let anyFailed = false;
    let anyMutated = false;
    for (let i = 0; i < ops.length; i += 1) {
      const item = ops[i];
      const cmd = (item.cmd ?? item.op ?? item.command ?? "").trim();
      const opArgs = Array.isArray(item.args) ? item.args.map(String) : [];
      if (!ALLOWED_BATCH_COMMANDS.has(cmd)) {
        anyFailed = true;
        results.push({
          index: i + 1,
          cmd,
          args: opArgs,
          exitCode: EXIT_CODES.ERROR,
          stdout: "",
          stderr: `Unsupported batch command "${cmd}". Allowed: ${[...ALLOWED_BATCH_COMMANDS].join(", ")}`
        });
        continue;
      }
      let stdinText = item.stdin;
      const finalArgs = [...opArgs];
      if (item.payload !== void 0) {
        stdinText = typeof item.payload === "string" ? item.payload : JSON.stringify(item.payload);
        if (!finalArgs.includes("--stdin") && !finalArgs.includes("--args-file")) {
          finalArgs.push("--stdin");
        }
      }
      const subCtx = {
        ...ctx,
        stdinText
      };
      const res = await registeredBatchDispatcher(cmd, finalArgs, subCtx);
      if (res.exitCode !== 0) anyFailed = true;
      if (res.reminderEvent?.mutated) anyMutated = true;
      results.push({
        index: i + 1,
        cmd,
        args: finalArgs,
        exitCode: res.exitCode,
        stdout: (res.stdout ?? "").trimEnd(),
        stderr: (res.stderr ?? "").trimEnd()
      });
    }
    if (ctx.json) {
      return {
        exitCode: anyFailed ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(results, null, 2) + "\n",
        reminderEvent: anyMutated ? { mutated: true } : void 0,
        data: results
      };
    }
    const blocks = results.map((r) => {
      const header = `=== [${r.index}] ${r.cmd} ${r.args.join(" ")} (exit ${r.exitCode}) ===`;
      const body = [r.stdout, r.stderr ? `[stderr] ${r.stderr}` : ""].filter((s) => s.length > 0).join("\n");
      return body ? `${header}
${body}` : header;
    });
    return {
      exitCode: anyFailed ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: blocks.join("\n\n") + "\n",
      reminderEvent: anyMutated ? { mutated: true } : void 0,
      data: results
    };
  } catch (err) {
    return handleSearchError(err);
  }
}
var searchCommands = {
  grep: handleGrep,
  glob: handleGlob,
  outline: handleOutline,
  batch: handleBatch
};

// src/commands/media.ts
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".gif",
  ".tif",
  ".tiff"
]);
var IMAGE_BATCH_COUNT_THRESHOLD = 3;
var IMAGE_BATCH_BYTES_THRESHOLD = 15e5;
function isImageFilePath(filePath) {
  return IMAGE_EXTENSIONS.has(path8.extname(filePath).toLowerCase());
}
function formatBytesCompact(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
function detectImageBatchInText(cwd, text) {
  if (!text || text.length === 0) return void 0;
  const rx = /(?:^|[\s"'`(,=])([^\s"'`()<>;|*?]+\.(?:png|jpe?g|webp|bmp|gif|tiff?))\b/gi;
  const unique = /* @__PURE__ */ new Set();
  const rawList = [];
  let m;
  while ((m = rx.exec(text)) !== null) {
    const raw = m[1].replace(/\\/g, "/");
    const key = process.platform === "win32" ? raw.toLowerCase() : raw;
    if (!unique.has(key)) {
      unique.add(key);
      rawList.push(raw);
    }
    if (unique.size >= 100) break;
  }
  if (unique.size < IMAGE_BATCH_COUNT_THRESHOLD) return void 0;
  let totalBytes = 0;
  let counted = 0;
  let targetHint;
  for (const rel of rawList) {
    try {
      const { absPath, displayPath } = resolveWorkspacePath(cwd, rel);
      if (fs6.existsSync(absPath)) {
        const st = fs6.statSync(absPath);
        if (st.isFile()) {
          totalBytes += st.size;
          counted += 1;
          if (!targetHint) {
            const dir = path8.posix.dirname(displayPath);
            targetHint = dir && dir !== "." ? dir : displayPath;
          }
        }
      }
    } catch {
    }
  }
  if (!targetHint && rawList.length > 0) {
    const dir = path8.posix.dirname(rawList[0]);
    targetHint = dir && dir !== "." ? dir : void 0;
  }
  return {
    count: unique.size,
    totalBytes: counted > 0 ? totalBytes : void 0,
    targetHint
  };
}
function probeImageDimensions(absPath) {
  const ext = path8.extname(absPath).toLowerCase().replace(/^\./, "") || "unknown";
  let fd = null;
  try {
    fd = fs6.openSync(absPath, "r");
    const buf = Buffer.allocUnsafe(65536);
    const bytesRead = fs6.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead);
    if (slice.length >= 24 && slice[0] === 137 && slice[1] === 80 && slice[2] === 78 && slice[3] === 71) {
      return {
        width: slice.readUInt32BE(16),
        height: slice.readUInt32BE(20),
        format: "png"
      };
    }
    if (slice.length >= 10 && slice[0] === 71 && slice[1] === 73 && slice[2] === 70 && slice[3] === 56) {
      return {
        width: slice.readUInt16LE(6),
        height: slice.readUInt16LE(8),
        format: "gif"
      };
    }
    if (slice.length >= 26 && slice[0] === 66 && slice[1] === 77) {
      return {
        width: Math.abs(slice.readInt32LE(18)),
        height: Math.abs(slice.readInt32LE(22)),
        format: "bmp"
      };
    }
    if (slice.length >= 30 && slice.toString("ascii", 0, 4) === "RIFF" && slice.toString("ascii", 8, 12) === "WEBP") {
      const chunk = slice.toString("ascii", 12, 16);
      if (chunk === "VP8X" && slice.length >= 30) {
        const w = 1 + (slice[24] | slice[25] << 8 | slice[26] << 16);
        const h = 1 + (slice[27] | slice[28] << 8 | slice[29] << 16);
        return { width: w, height: h, format: "webp" };
      }
      if (chunk === "VP8 " && slice.length >= 30) {
        const w = slice.readUInt16LE(26) & 16383;
        const h = slice.readUInt16LE(28) & 16383;
        return { width: w, height: h, format: "webp" };
      }
      if (chunk === "VP8L" && slice.length >= 25) {
        const bits = slice.readUInt32LE(21);
        const w = (bits & 16383) + 1;
        const h = (bits >> 14 & 16383) + 1;
        return { width: w, height: h, format: "webp" };
      }
      return { width: null, height: null, format: "webp" };
    }
    if (slice.length >= 4 && slice[0] === 255 && slice[1] === 216) {
      let offset = 2;
      while (offset + 4 <= slice.length) {
        if (slice[offset] !== 255) {
          offset++;
          continue;
        }
        while (offset < slice.length && slice[offset] === 255) offset++;
        if (offset >= slice.length) break;
        const marker = slice[offset++];
        if (marker === 216 || marker === 217 || marker === 1 || marker >= 208 && marker <= 215) {
          continue;
        }
        if (offset + 2 > slice.length) break;
        const segLen = slice.readUInt16BE(offset);
        if (segLen < 2) break;
        const isSof = marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207;
        if (isSof && offset + 7 <= slice.length) {
          const height = slice.readUInt16BE(offset + 3);
          const width = slice.readUInt16BE(offset + 5);
          return { width, height, format: "jpeg" };
        }
        offset += segLen;
      }
      return { width: null, height: null, format: "jpeg" };
    }
    return { width: null, height: null, format: ext };
  } catch {
    return { width: null, height: null, format: ext };
  } finally {
    if (fd !== null) {
      try {
        fs6.closeSync(fd);
      } catch {
      }
    }
  }
}
function naturalCompare(a, b) {
  return a.localeCompare(b, void 0, { numeric: true, sensitivity: "base" });
}
function collectTargetImages(cwd, targets, recursive) {
  const seen = /* @__PURE__ */ new Map();
  const addFile = (absPath) => {
    if (!isImageFilePath(absPath)) return;
    const key = process.platform === "win32" ? absPath.toLowerCase() : absPath;
    if (!seen.has(key)) seen.set(key, absPath);
  };
  for (const rawTarget of targets) {
    const hasWildcard = /[*?[\]{}]/.test(rawTarget);
    if (hasWildcard) {
      const walked = walkWorkspaceFiles(cwd, cwd, { skipReference: true });
      for (const f of walked) {
        if (matchesGlob(f.relPosix, rawTarget) || matchesGlob(path8.basename(f.relPosix), rawTarget)) {
          addFile(f.absPath);
        }
      }
      continue;
    }
    const { absPath } = resolveWorkspacePath(cwd, rawTarget);
    if (!fs6.existsSync(absPath)) {
      throw new Error(`Path not found: ${rawTarget}`);
    }
    const stat2 = fs6.statSync(absPath);
    if (stat2.isFile()) {
      addFile(absPath);
    } else if (stat2.isDirectory()) {
      if (recursive) {
        const walked = walkWorkspaceFiles(cwd, absPath, { skipReference: true });
        for (const f of walked) {
          addFile(f.absPath);
        }
      } else {
        const entries = fs6.readdirSync(absPath, { withFileTypes: true });
        for (const e of entries) {
          if (e.isSymbolicLink() || !e.isFile()) continue;
          addFile(path8.join(absPath, e.name));
        }
      }
    }
  }
  const absList = [...seen.values()].sort(
    (a, b) => naturalCompare(toDisplayPath(cwd, a), toDisplayPath(cwd, b))
  );
  return absList.map((absPath, idx) => {
    const stat2 = fs6.statSync(absPath);
    const dims = probeImageDimensions(absPath);
    return {
      index: idx + 1,
      absPath,
      relPosix: toDisplayPath(cwd, absPath),
      sizeBytes: stat2.size,
      width: dims.width,
      height: dims.height,
      format: dims.format
    };
  });
}
var PILLOW_MEDIA_SCRIPT = String.raw`
import json, math, os, sys
from collections import Counter
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps, ImageStat

cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
mode = cfg["mode"]

def load_font(size):
    candidates = [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for p in candidates:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()

def flatten_rgb(im):
    im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA", "P"):
        rgba = im.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (18, 20, 24, 255))
        return Image.alpha_composite(bg, rgba).convert("RGB")
    return im.convert("RGB")

def save_budgeted_jpeg(img, out_path, start_quality, max_bytes):
    rgb = img.convert("RGB")
    q = start_quality
    cur = rgb
    for _ in range(4):
        for quality in [q, max(50, q - 10), max(45, q - 20), 42]:
            cur.save(out_path, format="JPEG", quality=quality, optimize=True, progressive=True)
            size = out_path.stat().st_size
            if size <= max_bytes:
                return {"width": cur.width, "height": cur.height, "bytes": size, "quality": quality}
        nw = max(320, int(cur.width * 0.85))
        nh = max(240, int(cur.height * 0.85))
        cur = cur.resize((nw, nh), Image.Resampling.LANCZOS)
    cur.save(out_path, format="JPEG", quality=42, optimize=True, progressive=True)
    return {"width": cur.width, "height": cur.height, "bytes": out_path.stat().st_size, "quality": 42}

if mode == "check":
    items = cfg["items"]
    records = []
    dims_counter = Counter()
    prev_small = None
    prev_name = None

    for it in items:
        rec = {
            "index": it["index"],
            "path": it["relPosix"],
            "bytes": it["sizeBytes"],
            "width": it.get("width"),
            "height": it.get("height"),
            "meanLuma": None,
            "stddevLuma": None,
            "diffFromPrev": None,
            "flags": [],
        }
        try:
            with Image.open(it["absPath"]) as raw_im:
                rec["width"], rec["height"] = raw_im.size
                dims_counter[f"{raw_im.width}x{raw_im.height}"] += 1
                rgb = flatten_rgb(raw_im)
                gray = rgb.convert("L")
                stat = ImageStat.Stat(gray)
                mean_l = round(stat.mean[0], 1)
                std_l = round(stat.stddev[0], 1)
                rec["meanLuma"] = mean_l
                rec["stddevLuma"] = std_l
                if mean_l < 6.0:
                    rec["flags"].append("near_black")
                elif mean_l > 248.0:
                    rec["flags"].append("overexposed_white")
                if std_l < 2.0:
                    rec["flags"].append("flat_or_solid")
                if it["sizeBytes"] > 1_500_000:
                    rec["flags"].append("large_file_gt_1.5MB")

                small = gray.resize((64, 64), Image.Resampling.BILINEAR)
                if prev_small is not None:
                    diff_img = ImageChops.difference(prev_small, small)
                    mad = round(ImageStat.Stat(diff_img).mean[0], 2)
                    rec["diffFromPrev"] = mad
                    if mad < 1.0:
                        rec["flags"].append(f"near_duplicate_of_{prev_name}")
                prev_small = small
                prev_name = Path(it["relPosix"]).name
        except Exception as exc:
            rec["flags"].append(f"corrupt_or_unreadable:{str(exc)[:60]}")
        records.append(rec)

    majority_dim = dims_counter.most_common(1)[0][0] if dims_counter else None
    if majority_dim and len(dims_counter) > 1:
        for rec in records:
            if rec["width"] and rec["height"]:
                d = f"{rec['width']}x{rec['height']}"
                if d != majority_dim:
                    rec["flags"].append(f"resolution_mismatch({d}!=majority:{majority_dim})")

    print(json.dumps({"ok": True, "majorityDim": majority_dim, "outputs": records}, ensure_ascii=False))

elif mode == "sheet":
    out_dir = Path(cfg["outDir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    items = cfg["items"]
    cols = max(1, int(cfg["cols"]))
    rows = max(1, int(cfg["rows"]))
    per_sheet = cols * rows
    tile_w = max(160, int(cfg["tileWidth"]))
    max_bytes = max(32 * 1024, int(cfg["maxKb"]) * 1024)
    start_q = int(cfg["quality"])
    pad = 12
    header_h = 28
    font = load_font(14)

    ratios = []
    for it in items:
        w, h = it.get("width") or 0, it.get("height") or 0
        if w > 0 and h > 0:
            ratios.append(min(1.4, max(0.45, h / w)))
    median_ratio = sorted(ratios)[len(ratios) // 2] if ratios else (9 / 16)
    tile_h = max(120, int(round(tile_w * median_ratio)))
    cell_h = tile_h + header_h

    results = []
    total_sheets = math.ceil(len(items) / per_sheet)
    for s_idx in range(total_sheets):
        batch = items[s_idx * per_sheet : (s_idx + 1) * per_sheet]
        actual_cols = min(cols, len(batch))
        actual_rows = math.ceil(len(batch) / actual_cols)
        canvas_w = pad + actual_cols * (tile_w + pad)
        canvas_h = pad + actual_rows * (cell_h + pad)
        canvas = Image.new("RGB", (canvas_w, canvas_h), (20, 22, 26))
        draw = ImageDraw.Draw(canvas)

        included = []
        for pos, it in enumerate(batch):
            r = pos // actual_cols
            c = pos % actual_cols
            x0 = pad + c * (tile_w + pad)
            y0 = pad + r * (cell_h + pad)

            draw.rectangle([x0, y0, x0 + tile_w, y0 + header_h], fill=(32, 37, 46))
            name = Path(it["relPosix"]).name
            dims = f"{it['width']}x{it['height']}" if it.get("width") and it.get("height") else "?"
            label = f"[#{it['index']:02d}] {name} ({dims})"
            if len(label) > 52:
                label = label[:49] + "..."
            draw.text((x0 + 8, y0 + 6), label, fill=(235, 240, 248), font=font)

            draw.rectangle([x0, y0 + header_h, x0 + tile_w, y0 + cell_h], fill=(12, 14, 18))
            try:
                with Image.open(it["absPath"]) as im:
                    rgb = flatten_rgb(im)
                    contained = ImageOps.contain(rgb, (tile_w - 4, tile_h - 4), Image.Resampling.LANCZOS)
                    px = x0 + (tile_w - contained.width) // 2
                    py = y0 + header_h + (tile_h - contained.height) // 2
                    canvas.paste(contained, (px, py))
            except Exception as exc:
                draw.text((x0 + 10, y0 + header_h + 10), f"ERR: {str(exc)[:40]}", fill=(255, 110, 110), font=font)

            draw.rectangle([x0, y0, x0 + tile_w, y0 + cell_h], outline=(58, 66, 80), width=1)
            included.append({"index": it["index"], "source": it["relPosix"]})

        out_name = f"sheet-{s_idx + 1:02d}.jpg"
        out_path = out_dir / out_name
        meta = save_budgeted_jpeg(canvas, out_path, start_q, max_bytes)
        results.append({
            "file": out_name,
            "absPath": str(out_path),
            "width": meta["width"],
            "height": meta["height"],
            "bytes": meta["bytes"],
            "quality": meta["quality"],
            "items": included,
        })

    print(json.dumps({"ok": True, "outputs": results}, ensure_ascii=False))

elif mode == "thumb":
    out_dir = Path(cfg["outDir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    items = cfg["items"]
    max_dim = max(160, int(cfg["maxDim"]))
    max_bytes = max(32 * 1024, int(cfg["maxKb"]) * 1024)
    start_q = int(cfg["quality"])
    results = []
    for it in items:
        stem = Path(it["relPosix"]).stem
        safe_stem = "".join(ch if ch.isalnum() or ch in ("-", "_", ".") else "_" for ch in stem)[:48] or "img"
        out_name = f"thumb-{it['index']:02d}-{safe_stem}.jpg"
        out_path = out_dir / out_name
        with Image.open(it["absPath"]) as im:
            rgb = flatten_rgb(im)
            rgb.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            meta = save_budgeted_jpeg(rgb, out_path, start_q, max_bytes)
        results.append({
            "index": it["index"],
            "source": it["relPosix"],
            "file": out_name,
            "absPath": str(out_path),
            "width": meta["width"],
            "height": meta["height"],
            "bytes": meta["bytes"],
            "quality": meta["quality"],
        })
    print(json.dumps({"ok": True, "outputs": results}, ensure_ascii=False))
`;
function runPillowTask(cwd, payload) {
  const tmpDir = path8.join(getStateDir(cwd), "tmp");
  fs6.mkdirSync(tmpDir, { recursive: true });
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const cfgPath = path8.join(tmpDir, `media-cfg-${stamp}.json`);
  const pyPath = path8.join(tmpDir, `media-run-${stamp}.py`);
  fs6.writeFileSync(cfgPath, JSON.stringify(payload, null, 2), "utf8");
  fs6.writeFileSync(pyPath, PILLOW_MEDIA_SCRIPT, "utf8");
  try {
    const env = applyExecutionTextEnv(process.env);
    const pythonCmds = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
    let lastError = "python executable not found";
    for (const pyBin of pythonCmds) {
      const res = spawnSync3(pyBin, [pyPath, cfgPath], {
        cwd,
        env,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 12e4
      });
      if (res.error) {
        lastError = res.error.message;
        continue;
      }
      const stdoutText = decodeExecutionOutputBuffer(
        Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "", "utf8")
      ).trim();
      const stderrText = decodeExecutionOutputBuffer(
        Buffer.isBuffer(res.stderr) ? res.stderr : Buffer.from(res.stderr ?? "", "utf8")
      ).trim();
      if (res.status !== 0) {
        lastError = stderrText || stdoutText || `${pyBin} exited with code ${res.status}`;
        continue;
      }
      const lastLine = stdoutText.split(/\r?\n/).filter(Boolean).pop() ?? "";
      const parsed = JSON.parse(lastLine);
      if (parsed.ok && Array.isArray(parsed.outputs)) {
        return {
          ok: true,
          outputs: parsed.outputs,
          extra: parsed
        };
      }
      lastError = `Unexpected helper output: ${stdoutText.slice(0, 300)}`;
    }
    return { ok: false, error: lastError };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      fs6.unlinkSync(cfgPath);
    } catch {
    }
    try {
      fs6.unlinkSync(pyPath);
    } catch {
    }
  }
}
function handleMediaError(err) {
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}
` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
  };
}
function formatMediaUsage() {
  return [
    "Usage: gwh media <info|check|sheet|thumb> <dir|glob|files...> [options]",
    "  gwh media info  <dir|glob|files...> [--recursive]",
    "  gwh media check <dir|glob|files...> [--recursive]       # Zero-token pixel triage (black/overexposed/flat/duplicate/res mismatch)",
    "  gwh media sheet <dir|glob|files...> [--cols 3] [--rows 2] [--tile-width 600] [--max-kb 480] [--quality 82] [--out-dir .harness/state/previews]",
    "  gwh media thumb <file...> [--max-dim 1280] [--max-kb 320] [--quality 84] [--out-dir .harness/state/previews]",
    "Alias: gwh sheet <dir|glob|files...> [same options as media sheet]",
    ""
  ].join("\n");
}
async function runMediaSubcommand(sub, rest, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set([
      "--cols",
      "--rows",
      "--tile-width",
      "--max-kb",
      "--max-dim",
      "--quality",
      "--out-dir",
      "-o"
    ]);
    const targets = getPositionalArgs(rest, valueFlags);
    const recursive = hasFlag(rest, "--recursive", "-r");
    if (targets.length === 0) {
      return { exitCode: EXIT_CODES.ERROR, stderr: formatMediaUsage() };
    }
    const images = collectTargetImages(ctx.cwd, targets, recursive);
    if (images.length === 0) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No supported image files found for: ${targets.join(", ")}
`
      };
    }
    const totalBytes = images.reduce((acc, i) => acc + i.sizeBytes, 0);
    if (sub === "info") {
      const overBudget = images.length >= IMAGE_BATCH_COUNT_THRESHOLD || totalBytes > IMAGE_BATCH_BYTES_THRESHOLD;
      const payload = {
        count: images.length,
        totalBytes,
        overSafeBatchBudget: overBudget,
        images: images.map((i) => ({
          index: i.index,
          path: i.relPosix,
          width: i.width,
          height: i.height,
          format: i.format,
          bytes: i.sizeBytes
        }))
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload
        };
      }
      const lines = [
        `Found ${images.length} image(s) totaling ${formatBytesCompact(totalBytes)}:`,
        ...images.map((i) => {
          const dims = i.width && i.height ? `${i.width}x${i.height}` : "unknown";
          return `  [#${String(i.index).padStart(2, "0")}] ${i.relPosix} | ${dims} | ${i.format} | ${formatBytesCompact(i.sizeBytes)}`;
        })
      ];
      if (overBudget) {
        lines.push(
          `[BATCH GUARD] ${images.length} images (${formatBytesCompact(totalBytes)}): view at most 2 images per turn sequentially (NEVER batch-read 3+ raw images in one turn). Optional helpers: \`media check ${targets[0]}\`, \`media thumb <files>\`, or \`media sheet ${targets[0]}\`.`
        );
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }
    if (sub === "check") {
      const res = runPillowTask(ctx.cwd, { mode: "check", items: images });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to run media check via Python Pillow: ${res.error}
Hint: Ensure Python + Pillow (PIL) is installed.
`
        };
      }
      const records = res.outputs;
      const anomalies = records.filter(
        (r) => Array.isArray(r.flags) && r.flags.length > 0
      );
      const majorityDim = res.extra.majorityDim ?? null;
      const payload = {
        count: records.length,
        totalBytes,
        majorityDim,
        anomalyCount: anomalies.length,
        records
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload
        };
      }
      const lines = [
        `Objective media check: ${records.length} image(s) (${formatBytesCompact(totalBytes)}), majority=${majorityDim ?? "unknown"}, anomalies=${anomalies.length}:`,
        ...records.map((r) => {
          const flags = r.flags ?? [];
          const flagTag = flags.length > 0 ? ` [FLAGS: ${flags.join(", ")}]` : " [OK]";
          const diffStr = r.diffFromPrev !== null && r.diffFromPrev !== void 0 ? ` diff=${r.diffFromPrev}` : "";
          return `  [#${String(r.index).padStart(2, "0")}] ${r.path} | ${r.width ?? "?"}x${r.height ?? "?"} | ${formatBytesCompact(Number(r.bytes))} | luma=${r.meanLuma ?? "?"}\xB1${r.stddevLuma ?? "?"}${diffStr}${flagTag}`;
        })
      ];
      if (records.length >= IMAGE_BATCH_COUNT_THRESHOLD) {
        lines.push(
          `Visual inspection note: inspect at most 2 images per turn sequentially (or optionally pack with \`media sheet ${targets[0]}\` / downscale via \`media thumb\`).`
        );
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }
    const defaultOutDir = path8.join(getStateDir(ctx.cwd), "previews");
    const outDirFlag = extractFlagValue(rest, "--out-dir", "-o");
    const outDirAbs = outDirFlag ? resolveWorkspacePath(ctx.cwd, outDirFlag).absPath : defaultOutDir;
    const outDirDisplay = toDisplayPath(ctx.cwd, outDirAbs);
    if (sub === "sheet") {
      const cols = Math.max(
        1,
        Math.min(6, Number.parseInt(extractFlagValue(rest, "--cols") ?? "3", 10) || 3)
      );
      const rows = Math.max(
        1,
        Math.min(6, Number.parseInt(extractFlagValue(rest, "--rows") ?? "2", 10) || 2)
      );
      const tileWidth = Math.max(
        160,
        Math.min(1200, Number.parseInt(extractFlagValue(rest, "--tile-width") ?? "600", 10) || 600)
      );
      const maxKb = Math.max(
        64,
        Math.min(2048, Number.parseInt(extractFlagValue(rest, "--max-kb") ?? "480", 10) || 480)
      );
      const quality = Math.max(
        45,
        Math.min(95, Number.parseInt(extractFlagValue(rest, "--quality") ?? "82", 10) || 82)
      );
      const res = runPillowTask(ctx.cwd, {
        mode: "sheet",
        outDir: outDirAbs,
        cols,
        rows,
        tileWidth,
        maxKb,
        quality,
        items: images
      });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to build contact sheet via Python Pillow: ${res.error}
Hint: Ensure Python + Pillow (PIL) is installed.
`
        };
      }
      const sheets = res.outputs.map((o) => ({
        path: toDisplayPath(ctx.cwd, String(o.absPath)),
        width: Number(o.width),
        height: Number(o.height),
        bytes: Number(o.bytes),
        quality: Number(o.quality),
        items: o.items ?? []
      }));
      const outBytes = sheets.reduce((acc, s) => acc + s.bytes, 0);
      const savedPct = totalBytes > 0 ? Math.max(0, (1 - outBytes / totalBytes) * 100) : 0;
      const manifestPath = path8.join(outDirAbs, "sheet-manifest.json");
      fs6.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            createdAt: (/* @__PURE__ */ new Date()).toISOString(),
            sourceCount: images.length,
            sourceBytes: totalBytes,
            sheetBytes: outBytes,
            sheets
          },
          null,
          2
        ) + "\n",
        "utf8"
      );
      const payload = {
        sourceCount: images.length,
        sourceBytes: totalBytes,
        sheetCount: sheets.length,
        sheetBytes: outBytes,
        savedPercent: Number(savedPct.toFixed(1)),
        manifest: toDisplayPath(ctx.cwd, manifestPath),
        sheets
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload
        };
      }
      const lines = [
        `Packed ${images.length} image(s) (${formatBytesCompact(totalBytes)}) into ${sheets.length} contact sheet(s) (${formatBytesCompact(outBytes)}, -${savedPct.toFixed(1)}%) in ${outDirDisplay}:`,
        ...sheets.map((s) => {
          const first = s.items[0]?.index ?? 0;
          const last = s.items[s.items.length - 1]?.index ?? 0;
          const range = first === last ? `#${String(first).padStart(2, "0")}` : `#${String(first).padStart(2, "0")}..#${String(last).padStart(2, "0")}`;
          return `  - ${s.path} | ${s.width}x${s.height} | ${formatBytesCompact(s.bytes)} (q=${s.quality}) | covers ${range}`;
        }),
        `Index map saved: ${toDisplayPath(ctx.cwd, manifestPath)}`,
        `Next: Inspect at most 1-2 images per turn; use \`media thumb <file>\` when a single frame needs detailed zoom.`
      ];
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }
    if (sub === "thumb") {
      const maxDim = Math.max(
        160,
        Math.min(2560, Number.parseInt(extractFlagValue(rest, "--max-dim") ?? "1280", 10) || 1280)
      );
      const maxKb = Math.max(
        32,
        Math.min(1024, Number.parseInt(extractFlagValue(rest, "--max-kb") ?? "320", 10) || 320)
      );
      const quality = Math.max(
        45,
        Math.min(95, Number.parseInt(extractFlagValue(rest, "--quality") ?? "84", 10) || 84)
      );
      const res = runPillowTask(ctx.cwd, {
        mode: "thumb",
        outDir: outDirAbs,
        maxDim,
        maxKb,
        quality,
        items: images
      });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to create thumbnails via Python Pillow: ${res.error}
`
        };
      }
      const thumbs = res.outputs.map((o) => ({
        index: Number(o.index),
        source: String(o.source),
        path: toDisplayPath(ctx.cwd, String(o.absPath)),
        width: Number(o.width),
        height: Number(o.height),
        bytes: Number(o.bytes),
        quality: Number(o.quality)
      }));
      const outBytes = thumbs.reduce((acc, t) => acc + t.bytes, 0);
      const payload = {
        count: thumbs.length,
        sourceBytes: totalBytes,
        thumbBytes: outBytes,
        thumbs
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload
        };
      }
      const lines = [
        `Created ${thumbs.length} thumbnail(s) (${formatBytesCompact(totalBytes)} -> ${formatBytesCompact(outBytes)}) in ${outDirDisplay}:`,
        ...thumbs.map(
          (t) => `  - ${t.path} | ${t.width}x${t.height} | ${formatBytesCompact(t.bytes)} (from ${t.source})`
        ),
        `Next: Inspect at most 2 thumbnails per turn sequentially.`
      ];
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }
    return { exitCode: EXIT_CODES.ERROR, stderr: formatMediaUsage() };
  } catch (err) {
    return handleMediaError(err);
  }
}
async function handleMedia(args, ctx) {
  const sub = (args[0] ?? "").toLowerCase();
  if (!sub || sub === "--help" || sub === "-h") {
    return { exitCode: EXIT_CODES.OK, stdout: formatMediaUsage() };
  }
  return runMediaSubcommand(sub, args.slice(1), ctx);
}
async function handleSheetAlias(args, ctx) {
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    return { exitCode: EXIT_CODES.OK, stdout: formatMediaUsage() };
  }
  return runMediaSubcommand("sheet", args, ctx);
}
var mediaCommands = {
  media: handleMedia,
  sheet: handleSheetAlias
};

// src/utils/state-store.ts
import crypto4 from "node:crypto";
import fs7 from "node:fs";
import path9 from "node:path";
var DEFAULT_META = {
  callCount: 0,
  opsSinceTodoUpdate: 0,
  lastHandoffReminderAtCall: 0
};
function stateFilePath(cwd, filename) {
  return path9.join(getStateDir(cwd), filename);
}
function readJsonState(cwd, filename, fallback) {
  const filePath = stateFilePath(cwd, filename);
  if (!fs7.existsSync(filePath)) return structuredClone(fallback);
  try {
    const raw = fs7.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return structuredClone(fallback);
  }
}
function writeJsonState(cwd, filename, value) {
  const filePath = stateFilePath(cwd, filename);
  const data = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  atomicWriteBufferSync(filePath, data);
}
function loadReadState(cwd) {
  return readJsonState(cwd, "read_state.json", {});
}
function saveReadState(cwd, state) {
  writeJsonState(cwd, "read_state.json", state);
}
function getReadStateEntry(cwd, absPath) {
  const state = loadReadState(cwd);
  return state[normalizePathKey(absPath)];
}
function recordReadState(cwd, absPath, entry) {
  const state = loadReadState(cwd);
  const key = normalizePathKey(absPath);
  delete state[key];
  state[key] = entry;
  const keys = Object.keys(state);
  if (keys.length > 500) {
    for (const oldKey of keys.slice(0, keys.length - 500)) {
      delete state[oldKey];
    }
  }
  saveReadState(cwd, state);
}
function loadTodos(cwd) {
  return readJsonState(cwd, "todos.json", []);
}
function saveTodos(cwd, todos) {
  writeJsonState(cwd, "todos.json", todos);
  const meta = loadMeta(cwd);
  meta.opsSinceTodoUpdate = 0;
  saveMeta(cwd, meta);
}
function loadDirtyFiles(cwd) {
  return readJsonState(cwd, "dirty_files.json", []);
}
function markDirtyFile(cwd, displayPath) {
  const normalized = displayPath.replace(/\\/g, "/");
  const dirty = loadDirtyFiles(cwd);
  if (!dirty.includes(normalized)) {
    dirty.push(normalized);
    writeJsonState(cwd, "dirty_files.json", dirty);
  }
}
function clearDirtyFiles(cwd) {
  writeJsonState(cwd, "dirty_files.json", []);
}
function loadVerifyLast(cwd) {
  const filePath = stateFilePath(cwd, "verify_last.json");
  if (!fs7.existsSync(filePath)) return void 0;
  try {
    return JSON.parse(fs7.readFileSync(filePath, "utf8"));
  } catch {
    return void 0;
  }
}
function saveVerifyLast(cwd, record) {
  writeJsonState(cwd, "verify_last.json", record);
}
function loadRunHistory(cwd) {
  return readJsonState(cwd, "run_history.json", []);
}
function appendRunHistory(cwd, entry) {
  const history = loadRunHistory(cwd);
  history.push(entry);
  const trimmed = history.slice(-20);
  writeJsonState(cwd, "run_history.json", trimmed);
  return trimmed;
}
function normalizeCommandForHistory(command) {
  return command.trim().replace(/\s+/g, " ");
}
function detectRunaway(history) {
  const len = history.length;
  if (len < 2) return void 0;
  const last = history[len - 1];
  const prev = history[len - 2];
  if (last.normalizedCommand === prev.normalizedCommand && last.outputSha256 === prev.outputSha256) {
    return "identical command produced identical output twice in a row";
  }
  if (len >= 4) {
    const a1 = history[len - 4];
    const b1 = history[len - 3];
    const a2 = history[len - 2];
    const b2 = history[len - 1];
    if (a1.normalizedCommand !== b1.normalizedCommand && a1.normalizedCommand === a2.normalizedCommand && b1.normalizedCommand === b2.normalizedCommand) {
      return "alternating A->B->A->B command cycle detected";
    }
  }
  const recent5 = history.slice(-5);
  if (last.isError) {
    const sameCmdErrors = recent5.filter(
      (h) => h.isError && h.normalizedCommand === last.normalizedCommand
    ).length;
    if (sameCmdErrors >= 3) {
      return `same command failed ${sameCmdErrors} times in the last ${recent5.length} runs`;
    }
  }
  if (last.isError) {
    const sameErrHash = recent5.filter(
      (h) => h.isError && h.outputSha256 === last.outputSha256
    ).length;
    if (sameErrHash >= 3) {
      return `identical error signature repeated ${sameErrHash} times in recent runs`;
    }
  }
  if (len >= 5 && recent5.every((h) => h.isError)) {
    return "5 consecutive failing commands detected";
  }
  const recent6 = history.slice(-6);
  const sameCmdCount = recent6.filter(
    (h) => h.normalizedCommand === last.normalizedCommand
  ).length;
  if (sameCmdCount >= 4) {
    return `command repeated ${sameCmdCount} times in the last ${recent6.length} runs`;
  }
  return void 0;
}
function loadBackups(cwd) {
  return readJsonState(cwd, "backups.json", []);
}
function saveBackups(cwd, backups) {
  writeJsonState(cwd, "backups.json", backups);
}
function backupBeforeMutate(cwd, op, targets, maxSteps = 50) {
  const backupsDir = getBackupsDir(cwd);
  fs7.mkdirSync(backupsDir, { recursive: true });
  const id = `${Date.now().toString(36)}-${crypto4.randomBytes(3).toString("hex")}`;
  const files = [];
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const existed = fs7.existsSync(target.absPath);
    if (existed) {
      const backupFileName = `${id}-${i}.bak`;
      const backupFullPath = path9.join(backupsDir, backupFileName);
      fs7.copyFileSync(target.absPath, backupFullPath);
      files.push({
        path: target.displayPath.replace(/\\/g, "/"),
        existed: true,
        backupFile: backupFileName,
        ...target.movedFrom ? { movedFrom: target.movedFrom.replace(/\\/g, "/") } : {}
      });
    } else {
      files.push({
        path: target.displayPath.replace(/\\/g, "/"),
        existed: false,
        ...target.movedFrom ? { movedFrom: target.movedFrom.replace(/\\/g, "/") } : {}
      });
    }
  }
  const entry = {
    id,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    op,
    files
  };
  const backups = loadBackups(cwd);
  backups.push(entry);
  while (backups.length > maxSteps) {
    const removed = backups.shift();
    if (removed) {
      for (const f of removed.files) {
        if (f.backupFile) {
          const p = path9.join(backupsDir, f.backupFile);
          try {
            if (fs7.existsSync(p)) fs7.unlinkSync(p);
          } catch {
          }
        }
      }
    }
  }
  saveBackups(cwd, backups);
  return entry;
}
function listUndo(cwd) {
  return loadBackups(cwd);
}
function restoreUndo(cwd, options) {
  const backups = loadBackups(cwd);
  if (backups.length === 0) {
    throw new Error("No undo snapshots available.");
  }
  let toRestore;
  let remaining;
  if (options.id) {
    const idx = backups.findIndex((b) => b.id === options.id);
    if (idx === -1) {
      throw new Error(`Undo snapshot not found: ${options.id}`);
    }
    toRestore = backups.slice(idx).reverse();
    remaining = backups.slice(0, idx);
  } else {
    const steps = Math.max(1, options.steps ?? 1);
    if (steps > backups.length) {
      throw new Error(`Requested ${steps} undo steps, but only ${backups.length} snapshots exist.`);
    }
    toRestore = backups.slice(backups.length - steps).reverse();
    remaining = backups.slice(0, backups.length - steps);
  }
  const backupsDir = getBackupsDir(cwd);
  const restoredFiles = [];
  const deletedCreatedFiles = [];
  for (const entry of toRestore) {
    for (const fileRec of [...entry.files].reverse()) {
      const { absPath } = resolveWorkspacePath(cwd, fileRec.path);
      if (fileRec.existed && fileRec.backupFile) {
        const bakPath = path9.join(backupsDir, fileRec.backupFile);
        if (!fs7.existsSync(bakPath)) {
          throw new Error(`Backup blob missing for ${fileRec.path}: ${fileRec.backupFile}`);
        }
        const data = fs7.readFileSync(bakPath);
        atomicWriteBufferSync(absPath, data);
        restoredFiles.push(fileRec.path);
      } else if (!fileRec.existed) {
        if (fs7.existsSync(absPath)) {
          fs7.unlinkSync(absPath);
          deletedCreatedFiles.push(fileRec.path);
        }
      }
      if (fileRec.backupFile) {
        const bakPath = path9.join(backupsDir, fileRec.backupFile);
        try {
          if (fs7.existsSync(bakPath)) fs7.unlinkSync(bakPath);
        } catch {
        }
      }
    }
  }
  saveBackups(cwd, remaining);
  return { restoredEntries: toRestore, restoredFiles, deletedCreatedFiles };
}
function loadMeta(cwd) {
  return {
    ...DEFAULT_META,
    ...readJsonState(cwd, "meta.json", DEFAULT_META)
  };
}
function saveMeta(cwd, meta) {
  writeJsonState(cwd, "meta.json", meta);
}
function bumpCallCount(cwd, options) {
  const meta = loadMeta(cwd);
  meta.callCount += 1;
  if (options?.command) meta.lastCommand = options.command;
  if (options?.todoUpdated) {
    meta.opsSinceTodoUpdate = 0;
  } else if (options?.mutatingOrRun) {
    meta.opsSinceTodoUpdate += 1;
  }
  saveMeta(cwd, meta);
  return meta;
}
function getReminders(cwd, event, config) {
  if (!config.reminders.enabled) return [];
  const reminders = [];
  if (event.runawayReason) {
    reminders.push(
      `<harness-reminder event="runaway">Loop signal (${event.runawayReason}): pause and change approach calmly (no catastrophizing); do not save transient errors to .harness/memory/.</harness-reminder>`
    );
  }
  if (event.staleFilesAfterRun && event.staleFilesAfterRun.length > 0) {
    const shown = event.staleFilesAfterRun.slice(0, 5).join(", ");
    const extra = event.staleFilesAfterRun.length > 5 ? ` (+${event.staleFilesAfterRun.length - 5} more)` : "";
    reminders.push(
      `<harness-reminder event="stale-read">Previously read files changed externally after run: ${shown}${extra}. Re-run gwh read before editing them.</harness-reminder>`
    );
  }
  if (event.jobAntiPoll) {
    reminders.push(
      `<harness-reminder event="job-anti-poll">No new output since last check while job is still running; do other work or increase --wait (max 30000ms) instead of tight polling.</harness-reminder>`
    );
  }
  if (event.imageBatchGuard && event.imageBatchGuard.count >= 3) {
    const { count, totalBytes, targetHint } = event.imageBatchGuard;
    const sizeNote = totalBytes !== void 0 ? ` (${totalBytes >= 1024 * 1024 ? `${(totalBytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.round(totalBytes / 1024)} KB`})` : "";
    const targetArg = targetHint ? ` ${targetHint}` : " <dir>";
    reminders.push(
      `<harness-reminder event="image-batch-guard">Detected ${count} image files${sizeNote}. To prevent single-turn request payload crashes in Gemini Web, inspect at most 2 images per turn sequentially (do NOT read 3+ raw images in parallel in one turn). Optional helpers: \`media check${targetArg}\`, \`media thumb <files>\`, or \`media sheet${targetArg}\`. This is a temporary runtime reminder for this turn only; do not save it to Memory or Skills.</harness-reminder>`
    );
  }
  const dirty = loadDirtyFiles(cwd);
  if (dirty.length > 0 && !event.verified && (event.mutated || event.command === "todo" || event.command === "verify")) {
    reminders.push(
      `<harness-reminder event="unverified-dirty">${dirty.length} modified file(s) not yet verified; run \`gwh verify\` (or fresh test evidence) before claiming completion.</harness-reminder>`
    );
  }
  const todos = loadTodos(cwd);
  const meta = loadMeta(cwd);
  const hasOpenTodos = todos.some((t) => t.status !== "completed");
  if (hasOpenTodos && !event.todoUpdated && meta.opsSinceTodoUpdate >= config.reminders.todoDriftThreshold) {
    reminders.push(
      `<harness-reminder event="todo-drift">${meta.opsSinceTodoUpdate} edit/run ops since last todo update; refresh \`gwh todo write\` to keep progress accurate.</harness-reminder>`
    );
  }
  const interval = config.reminders.handoffIntervalCalls;
  if (interval > 0 && meta.callCount > 0 && meta.callCount % interval === 0 && meta.lastHandoffReminderAtCall !== meta.callCount) {
    meta.lastHandoffReminderAtCall = meta.callCount;
    saveMeta(cwd, meta);
    reminders.push(
      `<harness-reminder event="handoff">Session reached ${meta.callCount} gwh calls; consider \`gwh handoff\` if context is heavy. Keep .harness/memory/ strictly for durable facts, never transient failures.</harness-reminder>`
    );
  }
  return reminders;
}

// src/commands/exec.ts
var DESTRUCTIVE_RULES = [
  {
    name: "git force push",
    regex: /\bgit\s+push\b[^\n;|&]*(?:\s--force(?:-with-lease|-if-includes)?\b|\s-f\b)/i
  },
  {
    name: "git reset --hard",
    regex: /\bgit\s+reset\b[^\n;|&]*\s--hard\b/i
  },
  {
    name: "git clean -f",
    regex: /\bgit\s+clean\b[^\n;|&]*\s-[a-zA-Z]*f/i
  },
  {
    name: "deleting .git directory",
    regex: /\b(?:remove-item|ri|rm|del|erase|rd|rmdir)\b[^\n;|&]*(?:^|[\s"'\\/])\.git(?:[\s"'\\/]|$)/i
  },
  {
    name: "disk formatting or partitioning",
    regex: /\b(?:format-volume|clear-disk|diskpart|format\s+[a-z]:)\b/i
  },
  {
    name: "system shutdown or reboot",
    regex: /\b(?:stop-computer|restart-computer|shutdown\s+\/[sr]|shutdown\s+-[hr])\b/i
  },
  {
    name: "registry deletion",
    regex: /\breg\s+delete\b/i
  },
  {
    name: "root/home/wildcard recursive delete",
    regex: /\brm\b[^\n;|&]*(?:-[a-zA-Z]*(?:r[a-zA-Z]*f|f[a-zA-Z]*r)[a-zA-Z]*|(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive)\s+(?:[^\n;|&]*\s)?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)|(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\s+(?:[^\n;|&]*\s)?(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive))(?:\s+(?:--no-preserve-root|--preserve-root=\S+|--))*\s+["']?(?:\/+(?=\s|$|[;|&"'])|~(?=[/\s;|&"']|$)|\$HOME(?=[/\s;|&"']|$)|\*(?=\s|$|[;|&"']))/i
  }
];
function checkRemoveOutsideWorkspace(command, cwd) {
  const removeRegex = /\b(remove-item|ri|rm|del|erase|rd|rmdir)\b([^\n;|&]+)/gi;
  let match;
  while ((match = removeRegex.exec(command)) !== null) {
    const cmdName = (match[1] ?? "").toLowerCase();
    const isCmdStyleDelete = cmdName === "del" || cmdName === "erase" || cmdName === "rd" || cmdName === "rmdir";
    const rest = match[2] ?? "";
    const tokens = rest.match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
    for (const rawTok of tokens) {
      const tok = rawTok.replace(/^["']|["']$/g, "");
      if (!tok || tok.startsWith("-")) continue;
      if (isCmdStyleDelete && /^\/[a-zA-Z](?::.*)?$/.test(tok)) continue;
      if (tok === "/" || tok.startsWith("/") || tok.includes("..") || /^[a-zA-Z]:[\\/]/.test(tok) || tok.startsWith("\\\\") || tok.startsWith("~") || /^\$(?:HOME|env:USERPROFILE|env:SystemRoot|env:ProgramFiles)/i.test(tok)) {
        if (/^[a-zA-Z]:[\\/]/.test(tok) && isPathInside(cwd, tok)) {
          continue;
        }
        return `delete operation targets path outside connected workspace ("${tok}")`;
      }
    }
  }
  return void 0;
}
function checkForegroundSleep(command, minSeconds) {
  const segments = command.split(/[;\n|&]+/);
  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const msMatch = /\bstart-sleep\b[^\n;|&]*?(?:-milliseconds|-ms|-m)\s+(\d+(?:\.\d+)?)\b/i.exec(trimmed);
    if (msMatch) {
      const secs = Number.parseFloat(msMatch[1]) / 1e3;
      if (Number.isFinite(secs) && secs >= minSeconds) {
        return `foreground sleep of ${secs}s (${msMatch[1]}ms) blocked (threshold >= ${minSeconds}s)`;
      }
      continue;
    }
    const patterns = [
      /\bstart-sleep\b[^\n;|&]*?(?:-seconds|-s)?\s+(\d+(?:\.\d+)?)\b/i,
      /^sleep\s+(\d+(?:\.\d+)?)\b/i,
      /\btimeout(?:\.exe)?\s+\/t\s+(\d+)\b/i
    ];
    for (const re of patterns) {
      const m = re.exec(trimmed);
      if (m) {
        const secs = Number.parseFloat(m[1]);
        if (Number.isFinite(secs) && secs >= minSeconds) {
          return `foreground sleep of ${secs}s blocked (threshold >= ${minSeconds}s)`;
        }
      }
    }
  }
  return void 0;
}
function evaluateCommandSafety(command, cwd, allowDestructive, allowPatterns, sleepThreshold, isBackground = false) {
  if (!isBackground) {
    const sleepReason = checkForegroundSleep(command, sleepThreshold);
    if (sleepReason) {
      return { blocked: true, reason: sleepReason };
    }
  }
  if (allowDestructive) return { blocked: false };
  for (const pat of allowPatterns) {
    try {
      if (new RegExp(pat, "i").test(command)) return { blocked: false };
    } catch {
    }
  }
  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.regex.test(command)) {
      return {
        blocked: true,
        reason: `destructive command blocked (${rule.name}). Pass --allow-destructive only with explicit user confirmation.`
      };
    }
  }
  const outsideDelete = checkRemoveOutsideWorkspace(command, cwd);
  if (outsideDelete) {
    return {
      blocked: true,
      reason: `destructive command blocked (${outsideDelete}). Pass --allow-destructive only with explicit user confirmation.`
    };
  }
  return { blocked: false };
}
function semanticExitOneInterpretation(command) {
  const segments = command.split(/[;\n|]/).map((s) => s.trim()).filter((s) => s.length > 0);
  const last = segments[segments.length - 1] ?? "";
  const tokens = last.split(/\s+/);
  const cmdName = (tokens[0] ?? "").toLowerCase().replace(/\.exe$/, "");
  if (cmdName === "rg" || cmdName === "grep" || cmdName === "egrep" || cmdName === "fgrep") {
    return "No matches found";
  }
  if (cmdName === "diff") return "Files differ";
  if (cmdName === "test" || cmdName === "[") return "Condition is false";
  if (cmdName === "git") {
    const sub = tokens.slice(1).find((t) => !t.startsWith("-"))?.toLowerCase();
    if (sub === "grep") return "No matches found";
    if (sub === "diff") return "Files differ";
  }
  return void 0;
}
function buildWrappedShellSpawn(command) {
  if (process.platform === "win32") {
    const wrapped = [
      "$global:LASTEXITCODE = 0",
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "$OutputEncoding = [System.Text.Encoding]::UTF8",
      command,
      "$__gwh_ok = $?",
      "if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
      "if (-not $__gwh_ok) { exit 1 }",
      "exit 0"
    ].join("\n");
    return {
      file: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", wrapped]
    };
  }
  return { file: "/bin/sh", args: ["-c", command] };
}
function executeShellCommand(command, cwd, timeoutMs = 12e4, abortSignal) {
  return new Promise((resolve) => {
    const started = Date.now();
    const spec = buildWrappedShellSpawn(command);
    const env = applyExecutionTextEnv({ ...process.env }, process.platform);
    const child = spawn3(spec.file, spec.args, {
      cwd,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let settled = false;
    const killTree = () => {
      void terminateProcessTree(child, true, process.platform);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    const onAbort = () => {
      timedOut = true;
      killTree();
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));
    const finish = (code, extraErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      const stdoutText = decodeExecutionOutputBuffer(Buffer.concat(stdoutChunks));
      const stderrText = extraErr ? extraErr : decodeExecutionOutputBuffer(Buffer.concat(stderrChunks));
      resolve({
        exitCode: timedOut ? 124 : code,
        stdout: stdoutText,
        stderr: stderrText,
        timedOut,
        durationMs: Date.now() - started
      });
    };
    child.on("error", (err) => finish(1, `Failed to start shell: ${err.message}`));
    child.on("close", (code) => finish(code ?? 1));
  });
}
function combineOutput(stdout, stderr) {
  const out = stdout.replace(/\r\n/g, "\n").trimEnd();
  const err = stderr.replace(/\r\n/g, "\n").trimEnd();
  if (out && err) return `${out}
[stderr]
${err}`;
  return out || err;
}
var WRITE_COMMAND_MARKERS = new RegExp(
  [
    "--write",
    "--fix",
    "--in-place",
    "--auto-correct",
    "\\brun\\s+format\\b",
    "\\brun\\s+fix\\b",
    "\\b(yarn|pnpm)\\s+format\\b",
    "\\blint:file\\b",
    "\\blint:fix\\b",
    "\\bblack\\b",
    "\\bisort\\b",
    "\\bruff\\s+format\\b",
    "\\bcargo\\s+(fmt|fix)\\b",
    "\\brustfmt\\b",
    "\\bgo\\s+fmt\\b",
    "\\bterraform\\s+fmt\\b",
    "\\bdprint\\s+fmt\\b",
    "\\bswiftformat\\b",
    "\\bphpcbf\\b",
    // PowerShell / shell file mutators
    "\\bset-content\\b",
    "\\badd-content\\b",
    "\\bout-file\\b",
    "\\bsc\\s+",
    "\\bwriteAllText\\b",
    "\\bwriteFileSync\\b",
    "\\bsed\\s+-i\\b",
    "(?:^|[^2])>>?\\s*[^&\\s]",
    "\\bgit\\s+(?:checkout|restore|apply|merge|rebase|pull|stash)\\b",
    "\\b(?:mv|cp|move-item|copy-item|rename-item)\\b"
  ].join("|"),
  "i"
);
var MAX_BACKFILL_BYTES = 2 * 1024 * 1024;
function detectExternallyModifiedReadFiles(cwd, command, startedAtMs) {
  const readState = loadReadState(cwd);
  const entries = Object.values(readState);
  if (entries.length === 0) return [];
  const isLikelyMutating = WRITE_COMMAND_MARKERS.test(command);
  if (!isLikelyMutating && entries.length > 20) {
    return [];
  }
  const stale = [];
  for (const entry of entries) {
    const absPath = path10.resolve(cwd, entry.path);
    if (!fs8.existsSync(absPath)) continue;
    try {
      const st = fs8.statSync(absPath);
      const currentMtime = Math.floor(st.mtimeMs);
      if (isLikelyMutating) {
        if (currentMtime >= startedAtMs - 1e3 && (currentMtime !== entry.mtimeMs || st.size !== entry.size)) {
          const hash = sha256Buffer(fs8.readFileSync(absPath));
          if (hash !== entry.sha256) stale.push(entry.path);
        }
      } else if (currentMtime !== entry.mtimeMs || st.size !== entry.size) {
        const hash = sha256Buffer(fs8.readFileSync(absPath));
        if (hash !== entry.sha256) stale.push(entry.path);
      }
    } catch {
    }
  }
  return stale;
}
function backfillReadStateFromShell(cwd, command, wasTruncated) {
  if (wasTruncated) return;
  if (/[|>]/.test(command)) return;
  const segments = command.split(/[;\n]+/).map((s) => s.trim()).filter((s) => s.length > 0);
  for (const seg of segments) {
    const m = /^(?:get-content|gc|type|cat)\s+(.+)$/i.exec(seg);
    if (!m) continue;
    const rawArgs = m[1].match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
    const fileTokens = [];
    for (let i = 0; i < rawArgs.length; i += 1) {
      const tok = rawArgs[i];
      if (tok.startsWith("-")) {
        if (/^-(?:encoding|delimiter)$/i.test(tok)) i += 1;
        if (/^-(?:totalcount|head|tail|first|last)$/i.test(tok)) {
          fileTokens.length = 0;
          break;
        }
        continue;
      }
      fileTokens.push(tok.replace(/^["']|["']$/g, ""));
    }
    for (const candidate of fileTokens) {
      try {
        const { absPath, displayPath } = resolveWorkspacePath(cwd, candidate);
        if (getReadStateEntry(cwd, absPath)) continue;
        if (!fs8.existsSync(absPath)) continue;
        const st = fs8.statSync(absPath);
        if (!st.isFile() || st.size > MAX_BACKFILL_BYTES) continue;
        const buf = fs8.readFileSync(absPath);
        if (isBinaryBuffer(buf)) continue;
        const decoded = decodeTextBuffer(buf, displayPath);
        recordReadState(cwd, absPath, {
          path: displayPath,
          mtimeMs: Math.floor(st.mtimeMs),
          size: st.size,
          sha256: decoded.sha256,
          isPartialView: false,
          sourceTool: "Bash",
          readAt: (/* @__PURE__ */ new Date()).toISOString()
        });
      } catch {
      }
    }
  }
}
function resolveCurrentScriptPath() {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return path10.resolve(process.argv[1] ?? "dist/gwh.mjs");
  }
}
function waitMs(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
function waitForExitFile(cwd, jobId, timeoutMs, signal) {
  const exitPath = getJobExitPath(cwd, jobId);
  if (fs8.existsSync(exitPath)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      signal?.removeEventListener("abort", onAbort);
      resolve(val);
    };
    const onAbort = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    const poll = setInterval(() => {
      if (fs8.existsSync(exitPath)) {
        finish(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        finish(false);
      }
    }, 100);
  });
}
function spawnDetachedJobWorker(cwd, jobId) {
  const scriptPath = resolveCurrentScriptPath();
  const worker = spawn3(
    process.execPath,
    ["--no-warnings=ExperimentalWarning", scriptPath, "--cwd", cwd, "__job-worker", jobId],
    {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: applyExecutionTextEnv({ ...process.env }, process.platform)
    }
  );
  worker.unref();
  return worker.pid;
}
async function runJobWorkerEntry(cwd, jobId) {
  const meta = loadJobMeta(cwd, jobId);
  if (!meta) return 1;
  const logAbs = getJobLogPath(cwd, jobId);
  const exitAbs = getJobExitPath(cwd, jobId);
  const startedMs = Date.now();
  const spec = buildWrappedShellSpawn(meta.command);
  const env = applyExecutionTextEnv({ ...process.env }, process.platform);
  const logFd = fs8.openSync(logAbs, "w");
  const child = spawn3(spec.file, spec.args, {
    cwd,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", logFd, logFd],
    env
  });
  fs8.closeSync(logFd);
  meta.workerPid = process.pid;
  meta.childPid = child.pid;
  meta.status = "running";
  saveJobMeta(cwd, meta);
  let timedOut = false;
  const maxRunMs = Math.max(1e3, meta.maxRunMs);
  const watchdog = setTimeout(() => {
    timedOut = true;
    void terminateProcessTree(child, true, process.platform);
  }, maxRunMs);
  const exitCode = await new Promise((resolve) => {
    child.once("error", (err) => {
      try {
        fs8.appendFileSync(logAbs, `
Failed to start shell: ${err.message}
`, "utf8");
      } catch {
      }
      resolve(1);
    });
    child.once("close", (code) => resolve(code));
  });
  clearTimeout(watchdog);
  const endedAt = (/* @__PURE__ */ new Date()).toISOString();
  const durationMs = Date.now() - startedMs;
  const outputBytes = fs8.existsSync(logAbs) ? fs8.statSync(logAbs).size : 0;
  const latest = loadJobMeta(cwd, jobId) ?? meta;
  const wasCanceled = latest.status === "canceled";
  const finalStatus = wasCanceled ? "canceled" : timedOut ? "timed_out" : exitCode === 0 ? "succeeded" : "failed";
  const exitRecord = {
    status: finalStatus,
    exitCode: timedOut ? 124 : exitCode,
    endedAt,
    durationMs,
    outputBytes
  };
  fs8.writeFileSync(exitAbs, JSON.stringify(exitRecord, null, 2) + "\n", "utf8");
  latest.status = finalStatus;
  latest.exitCode = exitRecord.exitCode;
  latest.endedAt = endedAt;
  latest.durationMs = durationMs;
  latest.outputBytes = outputBytes;
  if (latest.completionOrigin !== "foreground") {
    latest.unreadCompleted = true;
  }
  saveJobMeta(cwd, latest);
  return 0;
}
async function handleRun(args, ctx) {
  let allowDestructive = false;
  let timeoutSecRaw;
  let useStdin = false;
  let argsFile;
  let runBg = false;
  let softYieldSec;
  let commandTokens = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      commandTokens = args.slice(i + 1);
      break;
    }
    if (arg === "--allow-destructive") {
      allowDestructive = true;
      continue;
    }
    if (arg === "--bg" || arg === "--background") {
      runBg = true;
      continue;
    }
    if (arg === "--soft-yield") {
      const next = args[i + 1];
      if (next !== void 0 && /^\d+(?:\.\d+)?$/.test(next)) {
        softYieldSec = Number.parseFloat(next);
        i += 1;
      } else {
        softYieldSec = DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS / 1e3;
      }
      continue;
    }
    if (arg.startsWith("--soft-yield=")) {
      const val = Number.parseFloat(arg.slice("--soft-yield=".length));
      softYieldSec = Number.isFinite(val) && val > 0 ? val : DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS / 1e3;
      continue;
    }
    if (arg === "--stdin") {
      useStdin = true;
      continue;
    }
    if (arg === "--timeout" && i + 1 < args.length) {
      timeoutSecRaw = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--timeout=")) {
      timeoutSecRaw = arg.slice("--timeout=".length);
      continue;
    }
    if (arg === "--args-file" && i + 1 < args.length) {
      argsFile = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--args-file=")) {
      argsFile = arg.slice("--args-file=".length);
      continue;
    }
    commandTokens = args.slice(i);
    break;
  }
  let requestedTimeoutSec = timeoutSecRaw !== void 0 ? Number.parseFloat(timeoutSecRaw) : void 0;
  if (requestedTimeoutSec !== void 0 && (!Number.isFinite(requestedTimeoutSec) || requestedTimeoutSec <= 0)) {
    requestedTimeoutSec = void 0;
  }
  let command = "";
  const hasPayloadFlags = useStdin || argsFile !== void 0;
  if (hasPayloadFlags) {
    try {
      const payloadArgs = [];
      if (useStdin) payloadArgs.push("--stdin");
      if (argsFile !== void 0) payloadArgs.push("--args-file", argsFile);
      const payload = loadPayloadInput(payloadArgs, ctx);
      const trimmed = payload.raw.trim();
      if (trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed);
          if (typeof parsed.command === "string") {
            command = parsed.command;
            if (parsed.allow_destructive === true) allowDestructive = true;
            if (typeof parsed.timeout === "number" && parsed.timeout > 0) {
              requestedTimeoutSec = parsed.timeout;
            }
            if (parsed.bg === true || parsed.background === true) runBg = true;
            if (typeof parsed.soft_yield === "number" && parsed.soft_yield > 0) {
              softYieldSec = parsed.soft_yield;
            }
          } else {
            command = payload.raw;
          }
        } catch {
          command = payload.raw;
        }
      } else {
        command = payload.raw;
      }
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
      };
    }
  } else {
    command = commandTokens.join(" ").trim();
  }
  if (!command) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: "Usage: gwh run [--bg] [--soft-yield [sec]] [--timeout <sec>] [--allow-destructive] [--stdin | --args-file <path|->] [--] <command>\n"
    };
  }
  if (ctx.ptcInternal) {
    runBg = false;
    softYieldSec = void 0;
  } else if (softYieldSec === void 0 && !runBg && ctx.config.exec.softYieldSeconds > 0) {
    softYieldSec = ctx.config.exec.softYieldSeconds;
  }
  const safety = evaluateCommandSafety(
    command,
    ctx.cwd,
    allowDestructive,
    ctx.config.safety.allowDestructivePatterns,
    ctx.config.safety.blockForegroundSleepSeconds,
    runBg
  );
  if (safety.blocked) {
    return {
      exitCode: EXIT_CODES.BLOCKED_DESTRUCTIVE,
      stderr: `Blocked: ${safety.reason}
`
    };
  }
  if (runBg || softYieldSec !== void 0 && softYieldSec > 0) {
    const mode = runBg ? "explicit_background" : "managed_foreground";
    const timing2 = resolveLocalBashTiming(
      requestedTimeoutSec,
      mode,
      void 0,
      void 0
    );
    const maxRunSec = Math.min(
      timing2.commandTimeoutSeconds ?? ctx.config.exec.maxBgSeconds,
      ctx.config.exec.maxBgSeconds
    );
    const maxRunMs = Math.max(1e3, Math.round(maxRunSec * 1e3));
    const meta = allocateJob(
      ctx.cwd,
      command,
      runBg ? "explicit_bg" : "foreground",
      maxRunMs
    );
    const workerPid = spawnDetachedJobWorker(ctx.cwd, meta.id);
    if (workerPid && !meta.workerPid) {
      meta.workerPid = workerPid;
      saveJobMeta(ctx.cwd, meta);
    }
    for (let i = 0; i < 8; i += 1) {
      const cur = loadJobMeta(ctx.cwd, meta.id);
      if (cur && (cur.childPid !== void 0 || isTerminalJobStatus(cur.status))) break;
      await waitMs(50);
    }
    if (runBg) {
      const latest2 = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
      const data = {
        jobId: latest2.id,
        status: latest2.status,
        pid: latest2.childPid ?? latest2.workerPid,
        logPath: latest2.logPath,
        deadlineAt: latest2.deadlineAt
      };
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
      }
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `Started background job ${latest2.id} (status: ${latest2.status}, pid: ${data.pid ?? "pending"}, log: ${latest2.logPath}).
Inspect with: gwh job log ${latest2.id} | gwh job status ${latest2.id} | gwh job stop ${latest2.id}
`,
        data
      };
    }
    const startedAtMs2 = Date.now();
    const yieldMs = Math.max(100, Math.round((softYieldSec ?? 60) * 1e3));
    const waitAbort = new AbortController();
    let race;
    try {
      race = await raceCompletionWithSoftYield(
        waitForExitFile(ctx.cwd, meta.id, maxRunMs + 2e3, waitAbort.signal),
        yieldMs
      );
    } finally {
      waitAbort.abort();
    }
    if (race.status === "yielded") {
      const latest2 = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
      if (!isTerminalJobStatus(latest2.status)) {
        latest2.executionMode = "auto_promoted";
        saveJobMeta(ctx.cwd, latest2);
        const logAbs2 = getJobLogPath(ctx.cwd, meta.id);
        const rawLog = fs8.existsSync(logAbs2) ? decodeExecutionOutputBuffer(fs8.readFileSync(logAbs2)) : "";
        const tail = rawLog.trim() ? truncateUtf8Tail(rawLog.trimEnd(), 2048) : "(no output yet)";
        const data = {
          jobId: latest2.id,
          status: latest2.status,
          executionMode: "auto_promoted",
          pid: latest2.childPid ?? latest2.workerPid,
          logPath: latest2.logPath,
          preview: tail
        };
        if (ctx.json) {
          return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
        }
        return {
          exitCode: EXIT_CODES.OK,
          stdout: `${tail}

[Auto-promoted to background job ${latest2.id} after ${softYieldSec}s (pid: ${data.pid ?? "unknown"}). Same process continues running; inspect with \`gwh job log ${latest2.id}\` or \`gwh job status ${latest2.id}\`, stop with \`gwh job stop ${latest2.id}\`.]
`,
          data
        };
      }
    }
    const latest = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
    latest.completionOrigin = "foreground";
    latest.unreadCompleted = false;
    saveJobMeta(ctx.cwd, latest);
    const logAbs = getJobLogPath(ctx.cwd, meta.id);
    const combined2 = fs8.existsSync(logAbs) ? decodeExecutionOutputBuffer(fs8.readFileSync(logAbs)).replace(/\r\n/g, "\n").trimEnd() : "";
    const exitCode = latest.exitCode ?? 0;
    const timedOut = latest.status === "timed_out";
    return finalizeRunOutput({
      cwd: ctx.cwd,
      ctx,
      command,
      combined: combined2,
      exitCode,
      timedOut,
      timeoutMs: maxRunMs,
      startedAtMs: startedAtMs2
    });
  }
  const timing = resolveLocalBashTiming(requestedTimeoutSec, "direct_foreground");
  const timeoutMs = Math.max(1e3, Math.round((timing.commandTimeoutSeconds ?? 120) * 1e3));
  const startedAtMs = Date.now();
  const execRes = await executeShellCommand(command, ctx.cwd, timeoutMs, ctx.abortSignal);
  const combined = combineOutput(execRes.stdout, execRes.stderr);
  return finalizeRunOutput({
    cwd: ctx.cwd,
    ctx,
    command,
    combined,
    exitCode: execRes.exitCode,
    timedOut: execRes.timedOut,
    timeoutMs,
    startedAtMs
  });
}
function finalizeRunOutput(input) {
  const { cwd, ctx, command, combined, exitCode, timedOut, timeoutMs, startedAtMs } = input;
  const semanticNonErr = exitCode === 1 && !timedOut ? semanticExitOneInterpretation(command) : void 0;
  const isError = timedOut || exitCode !== 0 && semanticNonErr === void 0;
  const history = appendRunHistory(cwd, {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    command,
    normalizedCommand: normalizeCommandForHistory(command),
    exitCode,
    outputSha256: sha256String(combined),
    isError
  });
  const runawayReason = detectRunaway(history);
  let wasTruncated = false;
  let renderedBody;
  if (combined.length === 0) {
    renderedBody = semanticNonErr ? `(completed with no output; ${semanticNonErr})` : "(completed with no output)";
  } else if (!isError) {
    if (!ctx.ptcInternal && utf8Bytes(combined) > ctx.config.budgets.runSuccessSpillBytes) {
      const spilled = spillOutputToArtifact(cwd, "run", combined, 2048);
      renderedBody = spilled.output;
      wasTruncated = true;
    } else {
      renderedBody = combined;
    }
  } else if (ctx.ptcInternal) {
    renderedBody = combined;
  } else {
    renderedBody = formatErrorWithHeadTail(
      combined,
      ctx.config.budgets.runErrorHeadBytes,
      ctx.config.budgets.runErrorTailBytes
    );
    wasTruncated = renderedBody.length !== combined.length;
  }
  const staleFilesAfterRun = isError ? [] : detectExternallyModifiedReadFiles(cwd, command, startedAtMs);
  if (!isError) {
    backfillReadStateFromShell(cwd, command, wasTruncated);
  }
  if (timedOut) {
    renderedBody += `
[Command timed out after ${Math.round(timeoutMs / 1e3)}s]`;
  } else if (isError) {
    renderedBody += `
[Command exited with code ${exitCode}]`;
  }
  const imageBatchGuard = !isError ? detectImageBatchInText(cwd, combined) : void 0;
  return {
    exitCode: isError ? exitCode || 1 : EXIT_CODES.OK,
    stdout: renderedBody + "\n",
    reminderEvent: {
      staleFilesAfterRun,
      runawayReason,
      ...imageBatchGuard ? { imageBatchGuard } : {}
    },
    data: {
      exitCode: isError ? exitCode || 1 : 0,
      timedOut,
      output: renderedBody,
      staleFiles: staleFilesAfterRun
    }
  };
}
async function handleChecks(args, ctx) {
  const allowDestructive = hasFlag(args, "--allow-destructive");
  const timeoutSecRaw = extractFlagValue(args, "--timeout");
  const timeoutMs = timeoutSecRaw !== void 0 ? Math.max(1e3, (Number.parseInt(timeoutSecRaw, 10) || 120) * 1e3) : 12e4;
  const specs = [];
  const cmdFlags = extractAllFlagValues(args, "--cmd");
  for (let i = 0; i < cmdFlags.length; i += 1) {
    const raw = cmdFlags[i];
    const eq = raw.indexOf("=");
    if (eq > 0) {
      specs.push({ name: raw.slice(0, eq).trim(), command: raw.slice(eq + 1).trim() });
    } else {
      specs.push({ name: `check-${i + 1}`, command: raw.trim() });
    }
  }
  if (specs.length === 0) {
    try {
      const payload = loadJsonPayload(
        args,
        ctx,
        { fallbackToPipedStdin: true }
      );
      if (Array.isArray(payload)) {
        for (let i = 0; i < payload.length; i += 1) {
          const item = payload[i];
          if (typeof item === "string") {
            specs.push({ name: `check-${i + 1}`, command: item });
          } else if (item && typeof item.command === "string") {
            specs.push({ name: item.name ?? `check-${i + 1}`, command: item.command });
          }
        }
      }
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
      };
    }
  }
  if (specs.length === 0) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: 'Usage: gwh checks --cmd "name=command" [--cmd ...] | --stdin | --args-file <path>\n'
    };
  }
  for (const spec of specs) {
    const safety = evaluateCommandSafety(
      spec.command,
      ctx.cwd,
      allowDestructive,
      ctx.config.safety.allowDestructivePatterns,
      ctx.config.safety.blockForegroundSleepSeconds
    );
    if (safety.blocked) {
      return {
        exitCode: EXIT_CODES.BLOCKED_DESTRUCTIVE,
        stderr: `Blocked check "${spec.name}": ${safety.reason}
`
      };
    }
  }
  const results = await Promise.all(
    specs.map(async (spec) => {
      const res = await executeShellCommand(spec.command, ctx.cwd, timeoutMs, ctx.abortSignal);
      const combined = combineOutput(res.stdout, res.stderr);
      const ok = !res.timedOut && res.exitCode === 0;
      return { spec, res, combined, ok };
    })
  );
  const failed = results.filter((r) => !r.ok);
  const summaryLines = results.map(
    (r) => `[${r.ok ? "PASS" : "FAIL"}] ${r.spec.name} (${r.res.durationMs}ms, exit ${r.res.exitCode})`
  );
  const errorDetails = [];
  for (const f of failed) {
    const truncated = formatErrorWithHeadTail(
      f.combined || "(no output)",
      ctx.config.budgets.runErrorHeadBytes,
      ctx.config.budgets.runErrorTailBytes
    );
    errorDetails.push(`--- FAIL: ${f.spec.name} (${f.spec.command}) ---
${truncated}`);
  }
  const out = [
    ...summaryLines,
    `Summary: ${results.length - failed.length}/${results.length} passed`,
    ...errorDetails.length > 0 ? ["", ...errorDetails] : []
  ].join("\n");
  return {
    exitCode: failed.length === 0 ? EXIT_CODES.OK : EXIT_CODES.ERROR,
    stdout: out + "\n",
    data: results.map((r) => ({
      name: r.spec.name,
      command: r.spec.command,
      passed: r.ok,
      exitCode: r.res.exitCode,
      durationMs: r.res.durationMs
    }))
  };
}
async function handleArtifact(args, ctx) {
  const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set(["--offset", "--limit", "-o", "-l"]));
  const sub = positionals[0] ?? "list";
  const artifactsDir = getArtifactsDir(ctx.cwd);
  if (sub === "list") {
    if (!fs8.existsSync(artifactsDir)) {
      return { exitCode: EXIT_CODES.OK, stdout: "No persisted artifacts.\n" };
    }
    const entries = fs8.readdirSync(artifactsDir).map((name) => {
      const full = path10.join(artifactsDir, name);
      const st = fs8.statSync(full);
      const id = name.replace(/\.(?:txt|json)$/, "");
      return { id, name, size: st.size, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs };
    }).sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (entries.length === 0) {
      return { exitCode: EXIT_CODES.OK, stdout: "No persisted artifacts.\n" };
    }
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(entries, null, 2) + "\n" };
    }
    const lines = entries.map((e) => `${e.id} | ${e.size} bytes | ${e.mtime}`);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Persisted artifacts (${entries.length}):
${lines.join("\n")}
`
    };
  }
  if (sub === "read") {
    const id = positionals[1];
    if (!id) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh artifact read <id> [--offset N] [--limit N]\n"
      };
    }
    if (id.includes("..") || id.includes("/") || id.includes("\\")) {
      return { exitCode: EXIT_CODES.ERROR, stderr: `Error: Invalid artifact id: "${id}".
` };
    }
    const candidates = [
      path10.join(artifactsDir, id),
      path10.join(artifactsDir, `${id}.txt`),
      path10.join(artifactsDir, `${id}.json`)
    ];
    const found = candidates.find((p) => fs8.existsSync(p));
    if (!found) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Artifact not found: ${id}
`
      };
    }
    const offsetRaw = Number.parseInt(extractFlagValue(args, "--offset", "-o") ?? "1", 10);
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 1;
    const limitRaw = Number.parseInt(extractFlagValue(args, "--limit", "-l") ?? "200", 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 200;
    const text = fs8.readFileSync(found, "utf8").replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    const total = lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    const startIdx = Math.min(offset - 1, total);
    const slice = lines.slice(startIdx, startIdx + limit);
    const numbered = slice.map((l, idx) => `${startIdx + idx + 1}	${l}`);
    const header = `[Artifact ${id}: lines ${startIdx + 1}-${startIdx + slice.length} of ${total}]`;
    return { exitCode: EXIT_CODES.OK, stdout: `${header}
${numbered.join("\n")}
` };
  }
  if (sub === "clean") {
    if (!fs8.existsSync(artifactsDir)) {
      return { exitCode: EXIT_CODES.OK, stdout: "Artifacts directory already clean.\n" };
    }
    const files = fs8.readdirSync(artifactsDir);
    let removed = 0;
    for (const f of files) {
      try {
        fs8.unlinkSync(path10.join(artifactsDir, f));
        removed += 1;
      } catch {
      }
    }
    return { exitCode: EXIT_CODES.OK, stdout: `Cleaned ${removed} artifact(s).
` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: "Usage: gwh artifact <list | read <id> [--offset N] [--limit N] | clean>\n"
  };
}
var execCommands = {
  run: handleRun,
  checks: handleChecks,
  artifact: handleArtifact
};

// src/commands/fs.ts
import fs9 from "node:fs";
import path11 from "node:path";
var UNSUPPORTED_BINARY_EXTENSIONS = /* @__PURE__ */ new Set([
  ".7z",
  ".a",
  ".bin",
  ".bz2",
  ".class",
  ".dll",
  ".dmg",
  ".dylib",
  ".exe",
  ".gz",
  ".jar",
  ".o",
  ".pyc",
  ".rar",
  ".so",
  ".tar",
  ".tgz",
  ".wasm",
  ".zip"
]);
var POSIX_BLOCKING_DEVICE_PATHS = /* @__PURE__ */ new Set([
  "/dev/console",
  "/dev/fd/0",
  "/dev/fd/1",
  "/dev/fd/2",
  "/dev/full",
  "/dev/random",
  "/dev/stderr",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/tty",
  "/dev/urandom",
  "/dev/zero"
]);
var WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
var EDIT_FRESHNESS_SUFFIX = " (file state is current in your context \u2014 no need to Read it back)";
var EDIT_NOTEBOOK_MESSAGE = "File is a Jupyter Notebook. Edit does not change .ipynb files; change the notebook JSON with a shell command or script instead.";
var EDIT_UNSUPPORTED_ENCODING_MESSAGE = "File is not valid UTF-8 or a supported legacy encoding (UTF-16LE, GB2312, GBK, GB18030), or it is binary. Edit and Write never convert a file's encoding on their own, so nothing was written. If the file is text, make the change with a shell command that reads and writes it in its own encoding, or ask the user whether to convert it to UTF-8 first.";
var EDIT_ESCAPE_NOTE = "\n(note: Edit also tried swapping \\uXXXX escapes and their characters; neither form matched, so the mismatch is likely elsewhere in old_string. Re-read the file and copy the exact surrounding text.)";
var UNICODE_ESCAPE_PATTERN = /\\u[0-9a-fA-F]{4}/u;
function preflightReadPathCheck(targetPath) {
  const normalized = targetPath.replace(/\\/g, "/").trim();
  const lower = normalized.toLowerCase();
  if (POSIX_BLOCKING_DEVICE_PATHS.has(lower)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: Cannot read '${targetPath}': this path names a device or process file that this tool does not read.
`
    };
  }
  const baseName = path11.posix.basename(normalized);
  if (WINDOWS_RESERVED_DEVICE_RE.test(baseName)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: Cannot read '${targetPath}': '${baseName}' is a reserved Windows device name.
`
    };
  }
  const ext = path11.posix.extname(baseName).toLowerCase();
  if (ext && UNSUPPORTED_BINARY_EXTENSIONS.has(ext)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: This tool cannot read binary files. The file appears to be a binary ${ext} file. Use a skill for this file type if one is available, or a shell command or script that can read the format.
`
    };
  }
  return void 0;
}
function estimateTokens(text) {
  if (text.length === 0) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) <= 127) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}
var READ_PARTIAL_VIEW_FIT_RATIO = 0.85;
var READ_PARTIAL_VIEW_SHRINK_RATIO = 0.7;
var READ_PARTIAL_VIEW_SHRINK_STEPS = 6;
function createTokenCapPartialView(input) {
  const { content, startLine, totalLines, tokenCount, maxTokens, displayPath } = input;
  const lines = content.split("\n");
  const charsPerToken = Math.max(0.5, content.length / Math.max(1, tokenCount));
  const fits = (text) => estimateTokens(text) <= maxTokens;
  let lineCount = Math.max(
    1,
    Math.min(
      lines.length,
      Math.floor(lines.length * maxTokens / tokenCount * READ_PARTIAL_VIEW_FIT_RATIO)
    )
  );
  let view = lines.slice(0, lineCount).join("\n");
  for (let step = 0; step < READ_PARTIAL_VIEW_SHRINK_STEPS; step += 1) {
    if (fits(view) || lineCount <= 1) break;
    lineCount = Math.max(1, Math.floor(lineCount * READ_PARTIAL_VIEW_SHRINK_RATIO));
    view = lines.slice(0, lineCount).join("\n");
  }
  let byCharacters = false;
  if (!fits(view) || view.trim() === "") {
    let charCount = Math.max(1, Math.floor(maxTokens * charsPerToken * READ_PARTIAL_VIEW_FIT_RATIO));
    for (let step = 0; step < READ_PARTIAL_VIEW_SHRINK_STEPS; step += 1) {
      view = content.slice(0, charCount);
      if (fits(view)) break;
      charCount = Math.max(1, Math.floor(charCount * READ_PARTIAL_VIEW_SHRINK_RATIO));
    }
    view = dropTrailingHighSurrogate(view);
    byCharacters = true;
  }
  const shownLines = byCharacters ? Math.max(1, countLogicalLines(view)) : lineCount;
  const lastShownLine = startLine + shownLines - 1;
  const tokensDesc = `~${tokenCount} tokens, cap ${maxTokens}`;
  const notice = !byCharacters && lastShownLine < totalLines ? `[Truncated: PARTIAL view \u2014 ${displayPath}: showing lines ${startLine}-${lastShownLine} of ${totalLines} total (${tokensDesc}). Continue with: gwh read ${displayPath} --offset ${lastShownLine + 1} --limit ${shownLines}, or use \`gwh grep\` / \`gwh slices\` to inspect a specific section.]` : `[Truncated: PARTIAL view \u2014 ${displayPath}: showing the first ${view.length} of ${content.length} characters (${tokensDesc}); this file has very long lines and cannot be paginated by line. Use \`gwh grep\` or \`gwh slices\` to inspect a specific section.]`;
  return { content: view, shownLines, byCharacters, notice };
}
var BROAD_MATCHERS = /* @__PURE__ */ new Set([
  "line_trimmed",
  "indentation_flexible",
  "block_anchor"
]);
var BLOCK_ANCHOR_MIN_SIMILARITY = 0.8;
var LEFT_SINGLE_CURLY_QUOTE = "\u2018";
var RIGHT_SINGLE_CURLY_QUOTE = "\u2019";
var LEFT_DOUBLE_CURLY_QUOTE = "\u201C";
var RIGHT_DOUBLE_CURLY_QUOTE = "\u201D";
function normalizeLineEndings(content) {
  return content.replaceAll("\r\n", "\n");
}
function findEditMatch(input) {
  const exact = collectSubstringCandidates(input.content, input.search);
  if (exact.length > 0) {
    return toMatchResult("exact", exact);
  }
  const strategies = [
    "quote_normalized",
    "line_number_prefix_stripped",
    "escape_normalized",
    "unicode_escape_normalized",
    "indentation_flexible",
    "line_trimmed",
    "block_anchor"
  ];
  for (const strategy of strategies) {
    if (input.replaceAll && BROAD_MATCHERS.has(strategy)) continue;
    const candidates = collectCandidates(strategy, input.content, input.search);
    if (candidates.length === 0) continue;
    return toMatchResult(strategy, candidates);
  }
  return { status: "not_found" };
}
function collectCandidates(strategy, content, search) {
  switch (strategy) {
    case "exact":
      return collectSubstringCandidates(content, search);
    case "quote_normalized":
      return collectNormalizedCandidates(content, search, normalizeQuotes);
    case "line_number_prefix_stripped": {
      const stripped = stripReadLineNumberPrefixes(search);
      if (stripped === null || stripped === search) return [];
      return collectSubstringCandidates(content, stripped);
    }
    case "escape_normalized": {
      const unescaped = unescapeVisibleCharacters(search);
      if (unescaped === search) return [];
      return collectSubstringCandidates(content, unescaped);
    }
    case "unicode_escape_normalized": {
      const unescaped = unescapeUnicodeCharacters(search);
      if (unescaped === search) return [];
      return collectSubstringCandidates(content, unescaped);
    }
    case "line_trimmed":
      return collectLineTrimmedCandidates(content, search);
    case "indentation_flexible":
      return collectIndentationFlexibleCandidates(content, search);
    case "block_anchor":
      return collectBlockAnchorCandidates(content, search);
  }
}
function toMatchResult(strategy, candidates) {
  const uniqueValues = [...new Set(candidates.map((c) => c.value))];
  if (uniqueValues.length !== 1) {
    return { status: "ambiguous", strategy, candidateCount: candidates.length };
  }
  return {
    status: "matched",
    actualString: uniqueValues[0] ?? "",
    strategy,
    candidateCount: candidates.length
  };
}
function collectSubstringCandidates(content, search) {
  if (search.length === 0) return [];
  const candidates = [];
  let pos = 0;
  while (pos <= content.length) {
    const idx = content.indexOf(search, pos);
    if (idx === -1) break;
    candidates.push({ value: search, index: idx });
    pos = idx + Math.max(search.length, 1);
  }
  return candidates;
}
function collectNormalizedCandidates(content, search, normalize) {
  const normalizedContent = normalize(content);
  const normalizedSearch = normalize(search);
  if (normalizedSearch.length === 0) return [];
  const candidates = [];
  let pos = 0;
  while (pos <= normalizedContent.length) {
    const idx = normalizedContent.indexOf(normalizedSearch, pos);
    if (idx === -1) break;
    candidates.push({ value: content.slice(idx, idx + search.length), index: idx });
    pos = idx + Math.max(normalizedSearch.length, 1);
  }
  return candidates;
}
function stripReadLineNumberPrefixes(search) {
  const lines = search.split("\n");
  const stripped = lines.map((line) => {
    const colonMatch = line.match(/^\d+: (.*)$/);
    if (colonMatch) return colonMatch[1] ?? "";
    const tabMatch = line.match(/^\d+\t(.*)$/);
    if (tabMatch) return tabMatch[1] ?? "";
    return null;
  });
  return stripped.every((line) => line !== null) ? stripped.join("\n") : null;
}
function unescapeVisibleCharacters(search) {
  return search.replace(/\\([ntr"'`\\$])/g, (match, token) => {
    switch (token) {
      case "n":
        return "\n";
      case "t":
        return "	";
      case "r":
        return "\r";
      case '"':
      case "'":
      case "`":
      case "\\":
      case "$":
        return token;
      default:
        return match;
    }
  });
}
function unescapeUnicodeCharacters(search) {
  return search.replace(/(\\\\)|\\u([0-9a-fA-F]{4})/g, (match, escapedBackslash, hex) => {
    if (escapedBackslash !== void 0) return match;
    return String.fromCharCode(Number.parseInt(hex, 16));
  });
}
function trimTrailingEmptyLine(lines) {
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    return lines.slice(0, -1);
  }
  return lines;
}
function offsetForLine(lines, lineIndex) {
  let offset = 0;
  for (let i = 0; i < lineIndex; i += 1) {
    offset += lines[i].length + 1;
  }
  return offset;
}
function blockCandidate(lines, startLine, lineCount) {
  return {
    value: lines.slice(startLine, startLine + lineCount).join("\n"),
    index: offsetForLine(lines, startLine)
  };
}
function collectLineTrimmedCandidates(content, search) {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length === 0) return [];
  const candidates = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (!block.every((line, offset) => line.trim() === searchLines[offset].trim())) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}
function removeCommonIndent(lines) {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return lines.join("\n");
  const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^[\t ]*/)?.[0].length ?? 0));
  return lines.map((l) => l.trim().length === 0 ? l : l.slice(minIndent)).join("\n");
}
function collectIndentationFlexibleCandidates(content, search) {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length < 2) return [];
  const normalizedSearch = removeCommonIndent(searchLines);
  const candidates = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (removeCommonIndent(block) !== normalizedSearch) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}
function lineSimilarity(left, right) {
  if (left === right) return 1;
  const maxLen = Math.max(left.length, right.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(left, right) / maxLen;
}
function averageMiddleSimilarity(actual, expected) {
  if (actual.length <= 2) return 1;
  let total = 0;
  let count = 0;
  for (let i = 1; i < actual.length - 1; i += 1) {
    total += lineSimilarity(actual[i].trim(), expected[i].trim());
    count += 1;
  }
  return count === 0 ? 1 : total / count;
}
function collectBlockAnchorCandidates(content, search) {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length < 3) return [];
  const first = searchLines[0].trim();
  const last = searchLines[searchLines.length - 1].trim();
  const candidates = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (block[0].trim() !== first) continue;
    if (block[block.length - 1].trim() !== last) continue;
    if (averageMiddleSimilarity(block, searchLines) < BLOCK_ANCHOR_MIN_SIMILARITY) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}
function normalizeQuotes(value) {
  return value.replaceAll(LEFT_SINGLE_CURLY_QUOTE, "'").replaceAll(RIGHT_SINGLE_CURLY_QUOTE, "'").replaceAll(LEFT_DOUBLE_CURLY_QUOTE, '"').replaceAll(RIGHT_DOUBLE_CURLY_QUOTE, '"');
}
function isOpeningQuoteContext(chars, index) {
  if (index === 0) return true;
  const prev = chars[index - 1];
  return prev === " " || prev === "	" || prev === "\n" || prev === "\r" || prev === "(" || prev === "[" || prev === "{" || prev === "\u2014" || prev === "\u2013";
}
function isLetter(value) {
  return value !== void 0 && new RegExp("\\p{L}", "u").test(value);
}
function applyCurlyDoubleQuotes(value) {
  return [...value].map(
    (ch, idx, chars) => ch !== '"' ? ch : isOpeningQuoteContext(chars, idx) ? LEFT_DOUBLE_CURLY_QUOTE : RIGHT_DOUBLE_CURLY_QUOTE
  ).join("");
}
function applyCurlySingleQuotes(value) {
  return [...value].map((ch, idx, chars) => {
    if (ch !== "'") return ch;
    if (isLetter(chars[idx - 1]) && isLetter(chars[idx + 1])) return RIGHT_SINGLE_CURLY_QUOTE;
    return isOpeningQuoteContext(chars, idx) ? LEFT_SINGLE_CURLY_QUOTE : RIGHT_SINGLE_CURLY_QUOTE;
  }).join("");
}
function preserveQuoteStyle(oldString, actualOldString, newString) {
  if (oldString === actualOldString) return newString;
  let result = newString;
  if (actualOldString.includes(LEFT_DOUBLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_DOUBLE_CURLY_QUOTE)) {
    result = applyCurlyDoubleQuotes(result);
  }
  if (actualOldString.includes(LEFT_SINGLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_SINGLE_CURLY_QUOTE)) {
    result = applyCurlySingleQuotes(result);
  }
  return result;
}
function detectCommonIndent(lines) {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  let minIndent = nonEmpty[0].match(/^[\t ]*/)?.[0] ?? "";
  for (let i = 1; i < nonEmpty.length; i += 1) {
    const cur = nonEmpty[i].match(/^[\t ]*/)?.[0] ?? "";
    if (cur.length < minIndent.length) minIndent = cur;
  }
  return minIndent;
}
function adjustReplacementIndent(strategy, search, actual, replacement) {
  if (strategy !== "indentation_flexible") return replacement;
  const searchIndent = detectCommonIndent(trimTrailingEmptyLine(search.split("\n")));
  const actualIndent = detectCommonIndent(trimTrailingEmptyLine(actual.split("\n")));
  if (searchIndent === actualIndent) return replacement;
  return replacement.split("\n").map((line) => {
    if (line.trim().length === 0) return line;
    const stripped = searchIndent.length > 0 && line.startsWith(searchIndent) ? line.slice(searchIndent.length) : line;
    return actualIndent + stripped;
  }).join("\n");
}
function normalizeReplacementForMatch(strategy, newString) {
  return strategy === "escape_normalized" ? unescapeVisibleCharacters(newString) : newString;
}
function applyEditToContent(content, oldString, newString, replaceAll) {
  const replaceLiteral = (src, needle, rep, all) => all ? src.replaceAll(needle, () => rep) : src.replace(needle, () => rep);
  if (newString !== "") {
    return replaceLiteral(content, oldString, newString, replaceAll);
  }
  const search = !oldString.endsWith("\n") && content.includes(`${oldString}
`) ? `${oldString}
` : oldString;
  return replaceLiteral(content, search, "", replaceAll);
}
var BEGIN_MARKER = "*** Begin Patch";
var END_MARKER = "*** End Patch";
var ADD_HEADER = "*** Add File:";
var DELETE_HEADER = "*** Delete File:";
var UPDATE_HEADER = "*** Update File:";
var MOVE_HEADER = "*** Move to:";
var END_OF_FILE_MARKER = "*** End of File";
function stripHeredoc(input) {
  const trimmed = input.trim();
  const match = trimmed.match(/^(?:cat\s+)?<<['"]?([A-Za-z0-9_]+)['"]?\s*\n([\s\S]*?)\n\1\s*$/);
  return match ? match[2] ?? "" : input;
}
function isSectionHeader(line) {
  return line.startsWith(ADD_HEADER) || line.startsWith(DELETE_HEADER) || line.startsWith(UPDATE_HEADER) || line.trim() === END_MARKER;
}
function readHeaderPath(line, prefix) {
  const value = line.slice(prefix.length).trim();
  if (value.length === 0) throw new Error(`Missing path for ${prefix}`);
  return value;
}
function parseAddFile(lines, startIndex, endIndex) {
  const contents = [];
  let idx = startIndex;
  while (idx < endIndex && !isSectionHeader(lines[idx] ?? "")) {
    const line = lines[idx] ?? "";
    if (!line.startsWith("+")) {
      throw new Error(`Invalid add file line: ${line}`);
    }
    contents.push(line.slice(1));
    idx += 1;
  }
  return { contents: contents.length > 0 ? `${contents.join("\n")}
` : "", nextIndex: idx };
}
function parseUpdateChunks(lines, startIndex, endIndex) {
  const chunks = [];
  let idx = startIndex;
  while (idx < endIndex && !isSectionHeader(lines[idx] ?? "")) {
    const header = lines[idx] ?? "";
    if (!header.startsWith("@@")) {
      if (header.trim().length === 0) {
        idx += 1;
        continue;
      }
      throw new Error(`Invalid update hunk header: ${header}`);
    }
    const changeContext = header.slice(2).trim() || void 0;
    idx += 1;
    const oldLines = [];
    const newLines = [];
    let endOfFile = false;
    while (idx < endIndex && !(lines[idx] ?? "").startsWith("@@") && !isSectionHeader(lines[idx] ?? "")) {
      const line = lines[idx] ?? "";
      if (line === END_OF_FILE_MARKER) {
        endOfFile = true;
        idx += 1;
        break;
      }
      if (line.startsWith(" ")) {
        oldLines.push(line.slice(1));
        newLines.push(line.slice(1));
      } else if (line.startsWith("-")) {
        oldLines.push(line.slice(1));
      } else if (line.startsWith("+")) {
        newLines.push(line.slice(1));
      } else {
        throw new Error(`Invalid update hunk line: ${line}`);
      }
      idx += 1;
    }
    chunks.push({ oldLines, newLines, changeContext, endOfFile });
  }
  return { chunks, nextIndex: idx };
}
function parseStructuredPatch(patchText) {
  const normalized = stripHeredoc(patchText).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.trim().split("\n");
  const beginIndex = lines.findIndex((l) => l.trim() === BEGIN_MARKER);
  const endIndex = lines.findIndex((l) => l.trim() === END_MARKER);
  if (beginIndex === -1 || endIndex === -1 || beginIndex >= endIndex) {
    throw new Error("Invalid patch format: missing *** Begin Patch / *** End Patch markers.");
  }
  const sections = [];
  let idx = beginIndex + 1;
  while (idx < endIndex) {
    const line = lines[idx] ?? "";
    if (line.startsWith(ADD_HEADER)) {
      const targetPath = readHeaderPath(line, ADD_HEADER);
      const parsed = parseAddFile(lines, idx + 1, endIndex);
      sections.push({ type: "add", path: targetPath, contents: parsed.contents });
      idx = parsed.nextIndex;
      continue;
    }
    if (line.startsWith(DELETE_HEADER)) {
      sections.push({ type: "delete", path: readHeaderPath(line, DELETE_HEADER) });
      idx += 1;
      continue;
    }
    if (line.startsWith(UPDATE_HEADER)) {
      const targetPath = readHeaderPath(line, UPDATE_HEADER);
      let movePath;
      idx += 1;
      if (idx < endIndex && (lines[idx] ?? "").startsWith(MOVE_HEADER)) {
        movePath = readHeaderPath(lines[idx] ?? "", MOVE_HEADER);
        idx += 1;
      }
      const parsed = parseUpdateChunks(lines, idx, endIndex);
      sections.push({ type: "update", path: targetPath, movePath, chunks: parsed.chunks });
      idx = parsed.nextIndex;
      continue;
    }
    if (line.trim().length === 0) {
      idx += 1;
      continue;
    }
    throw new Error(`Invalid patch section header: ${line}`);
  }
  return sections;
}
function normalizePatchUnicode(value) {
  return value.replace(/[\u2018\u2019\u201A\u201B]/g, "'").replace(/[\u201C\u201D\u201E\u201F]/g, '"').replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, "-").replace(/\u2026/g, "...").replace(/\u00A0/g, " ");
}
var PATCH_COMPARATORS = [
  (a, e) => a === e,
  (a, e) => a.trimEnd() === e.trimEnd(),
  (a, e) => a.trim() === e.trim(),
  (a, e) => normalizePatchUnicode(a.trim()) === normalizePatchUnicode(e.trim())
];
function linesMatch(lines, pattern, startIndex, compare) {
  for (let offset = 0; offset < pattern.length; offset += 1) {
    if (!compare(lines[startIndex + offset] ?? "", pattern[offset] ?? "")) return false;
  }
  return true;
}
function seekSequence(lines, pattern, startIndex, eof = false) {
  if (pattern.length === 0) return -1;
  for (const compare of PATCH_COMPARATORS) {
    if (eof) {
      const fromEnd = lines.length - pattern.length;
      if (fromEnd >= startIndex && linesMatch(lines, pattern, fromEnd, compare)) return fromEnd;
    }
    for (let i = startIndex; i <= lines.length - pattern.length; i += 1) {
      if (linesMatch(lines, pattern, i, compare)) return i;
    }
  }
  return -1;
}
function splitLogicalLines(content) {
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    return lines.slice(0, -1);
  }
  return lines;
}
function derivePatchedContent(content, chunks) {
  const originalLines = splitLogicalLines(normalizeLineEndings(content));
  const replacements = [];
  let lineIndex = 0;
  for (const chunk of chunks) {
    if (chunk.changeContext) {
      const contextIdx = seekSequence(originalLines, [chunk.changeContext], lineIndex);
      if (contextIdx === -1) {
        throw new Error(`Failed to find context '${chunk.changeContext}'`);
      }
      lineIndex = contextIdx + 1;
    }
    if (chunk.oldLines.length === 0) {
      const insertAt = originalLines.length > 0 && originalLines[originalLines.length - 1] === "" ? originalLines.length - 1 : originalLines.length;
      replacements.push([insertAt, 0, chunk.newLines]);
      continue;
    }
    let pattern = chunk.oldLines;
    let replacement = chunk.newLines;
    let found = seekSequence(originalLines, pattern, lineIndex, chunk.endOfFile === true);
    if (found === -1 && pattern[pattern.length - 1] === "") {
      pattern = pattern.slice(0, -1);
      replacement = replacement[replacement.length - 1] === "" ? replacement.slice(0, -1) : replacement;
      found = seekSequence(originalLines, pattern, lineIndex, chunk.endOfFile === true);
    }
    if (found === -1) {
      throw new Error(`Failed to find expected lines:
${chunk.oldLines.join("\n")}`);
    }
    replacements.push([found, pattern.length, replacement]);
    lineIndex = found + pattern.length;
  }
  replacements.sort((a, b) => a[0] - b[0]);
  const nextLines = [...originalLines];
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const [startIndex, oldCount, newLines] = replacements[i];
    nextLines.splice(startIndex, oldCount, ...newLines);
  }
  if (nextLines.length === 0 || nextLines[nextLines.length - 1] !== "") {
    nextLines.push("");
  }
  return nextLines.join("\n");
}
function formatSimpleDiff(displayPath, before, after) {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  let start = 0;
  while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) {
    start += 1;
  }
  let endBefore = beforeLines.length - 1;
  let endAfter = afterLines.length - 1;
  while (endBefore >= start && endAfter >= start && beforeLines[endBefore] === afterLines[endAfter]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  const ctxStart = Math.max(0, start - 2);
  const ctxEndBefore = Math.min(beforeLines.length - 1, endBefore + 2);
  const ctxEndAfter = Math.min(afterLines.length - 1, endAfter + 2);
  const out = [
    `--- a/${displayPath}`,
    `+++ b/${displayPath}`,
    `@@ -${ctxStart + 1},${Math.max(0, ctxEndBefore - ctxStart + 1)} +${ctxStart + 1},${Math.max(0, ctxEndAfter - ctxStart + 1)} @@`
  ];
  for (let i = ctxStart; i < start; i += 1) out.push(` ${beforeLines[i]}`);
  for (let i = start; i <= endBefore; i += 1) out.push(`-${beforeLines[i]}`);
  for (let i = start; i <= endAfter; i += 1) out.push(`+${afterLines[i]}`);
  for (let i = endAfter + 1; i <= ctxEndAfter; i += 1) out.push(` ${afterLines[i]}`);
  return out.join("\n");
}
function handleFsError(err) {
  if (err instanceof FileEncodingError) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: ${err.message}
`
    };
  }
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}
` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
  };
}
function suggestMissingFile(cwd, absPath, displayPath) {
  const dir = path11.dirname(absPath);
  const base = path11.basename(absPath);
  const stem = path11.basename(base, path11.extname(base)).toLowerCase();
  const cwdNote = `Note: current workspace is ${cwd}.`;
  if (!fs9.existsSync(dir)) {
    return `File not found: ${displayPath}. ${cwdNote}`;
  }
  try {
    const entries = fs9.readdirSync(dir).filter((name) => name !== base).sort();
    const relDir = path11.dirname(displayPath);
    const formatRel = (name) => relDir === "." ? name : `${relDir}/${name}`;
    const sameStem = entries.filter(
      (name) => path11.basename(name, path11.extname(name)).toLowerCase() === stem
    );
    const fuzzy = suggestClosestNames(base, entries, Math.max(3, Math.floor(base.length / 2)), 5);
    const merged = [.../* @__PURE__ */ new Set([...sameStem, ...fuzzy])].slice(0, 5);
    if (merged.length > 0) {
      return `File not found: ${displayPath}. ${cwdNote}
Did you mean: ${merged.map(formatRel).join(", ")}?`;
    }
  } catch {
  }
  return `File not found: ${displayPath}. ${cwdNote}`;
}
function checkFreshness(cwd, absPath, displayPath, currentBuf, st, requireRead) {
  const entry = getReadStateEntry(cwd, absPath);
  if (!entry) {
    if (!requireRead) return void 0;
    return {
      exitCode: EXIT_CODES.STALE_OR_UNREAD,
      stderr: `Error: File "${displayPath}" has not been read yet. Run \`gwh read ${displayPath}\` first (or pass --force).
`
    };
  }
  if (requireRead && entry.isPartialView) {
    return {
      exitCode: EXIT_CODES.STALE_OR_UNREAD,
      stderr: `Error: Only a truncated partial view of "${displayPath}" was read. Read the specific target line range with \`gwh read ${displayPath} --offset <N> --limit <M>\` or \`gwh slices\` before modifying (or pass --force).
`
    };
  }
  const currentMtime = Math.floor(st.mtimeMs);
  if (currentMtime !== entry.mtimeMs || st.size !== entry.size) {
    const currentHash = sha256Buffer(currentBuf);
    if (currentHash !== entry.sha256) {
      return {
        exitCode: EXIT_CODES.STALE_OR_UNREAD,
        stderr: `Error: File "${displayPath}" changed externally since last read (stale read). Run \`gwh read ${displayPath}\` before modifying (or pass --force).
`
      };
    }
  }
  return void 0;
}
async function handleRead(args, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set([
      "--offset",
      "--limit",
      "--length",
      "-o",
      "-l",
      "--args-file",
      "--path",
      "--file-path"
    ]);
    const positionals = getPositionalArgs(args, valueFlags);
    let targetPath = positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let rawOffset = extractFlagValue(args, "--offset", "-o");
    let rawLimit = extractFlagValue(args, "--limit", "-l") ?? extractFlagValue(args, "--length");
    let noDedup = hasFlag(args, "--no-dedup");
    if (!targetPath && (hasFlag(args, "--stdin") || extractFlagValue(args, "--args-file"))) {
      const payload = loadJsonPayload(args, ctx, {
        fallbackToPipedStdin: true
      });
      const coerced = coerceReadInput(payload);
      targetPath = coerced.path;
      if (rawOffset === void 0 && coerced.offset !== void 0) rawOffset = coerced.offset;
      if (rawLimit === void 0 && coerced.limit !== void 0) rawLimit = coerced.limit;
      if (coerced.noDedup !== void 0) noDedup = coerced.noDedup;
    }
    if (!targetPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh read <path> [--offset N] [--limit N] [--no-dedup]\n"
      };
    }
    const preflightFail = preflightReadPathCheck(targetPath);
    if (preflightFail) return preflightFail;
    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);
    if (!fs9.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: ${suggestMissingFile(ctx.cwd, absPath, displayPath)}
`
      };
    }
    const st = fs9.statSync(absPath);
    if (st.isDirectory()) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: "${displayPath}" is a directory. Use \`gwh glob\` to list files.
`
      };
    }
    const coercedFlags = coerceReadInput({ offset: rawOffset, limit: rawLimit });
    const explicitOffset = coercedFlags.offset !== void 0;
    const explicitLimit = coercedFlags.limit !== void 0;
    const offset = coercedFlags.offset && coercedFlags.offset > 0 ? coercedFlags.offset : 1;
    const requestedLimit = coercedFlags.limit;
    const mtimeMs = Math.floor(st.mtimeMs);
    if (!noDedup && !ctx.ptcInternal) {
      const prev = getReadStateEntry(ctx.cwd, absPath);
      if (prev && prev.sourceTool === "Read" && prev.mtimeMs === mtimeMs && prev.size === st.size && (prev.isPartialView === false && offset === 1 && (requestedLimit === void 0 || requestedLimit >= (prev.limit ?? 0)) || prev.offset === offset && (requestedLimit === void 0 ? prev.isPartialView === false : prev.limit === requestedLimit))) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: `[unchanged since last read: ${displayPath} (${st.size} bytes, sha256:${prev.sha256.slice(0, 12)}) \u2014 pass --no-dedup to re-read]
`
        };
      }
    }
    const maxFileGateBytes = ctx.ptcInternal ? 16 * 1024 * 1024 : Math.max(ctx.config.budgets.readDefaultMaxBytes, 256 * 1024);
    if (!explicitOffset && !explicitLimit && st.size > maxFileGateBytes * 16) {
      const fd = fs9.openSync(absPath, "r");
      try {
        const probe = Buffer.alloc(Math.min(8192, st.size));
        fs9.readSync(fd, probe, 0, probe.length, 0);
        if (isBinaryBuffer(probe)) {
          return {
            exitCode: EXIT_CODES.ENCODING_OR_BINARY,
            stderr: `Error: Binary file cannot be read as text: ${displayPath} (${st.size} bytes).
`
          };
        }
      } finally {
        fs9.closeSync(fd);
      }
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: File "${displayPath}" is very large (${st.size} bytes). Use \`gwh read ${displayPath} --offset 1 --limit 200\`, \`gwh grep\`, or \`gwh outline\` instead.
`
      };
    }
    const decoded = readDecodedTextFile(absPath, displayPath);
    const totalLines = countLogicalLines(decoded.text);
    const allLines = totalLines === 0 ? [] : decoded.text.split("\n").slice(0, totalLines);
    const startIdx = Math.min(offset - 1, totalLines);
    const endIdx = requestedLimit !== void 0 ? Math.min(totalLines, startIdx + requestedLimit) : totalLines;
    const rangeLines = allLines.slice(startIdx, endIdx);
    const rangeText = rangeLines.join("\n");
    const maxTokens = ctx.ptcInternal ? 1e6 : ctx.config.budgets.readMaxTokens;
    const maxBytes = ctx.ptcInternal ? 16 * 1024 * 1024 : ctx.config.budgets.readDefaultMaxBytes;
    const tokenCount = estimateTokens(rangeText);
    const byteCount = utf8Bytes(rangeText);
    let finalLines = rangeLines;
    let truncatedByBudget = false;
    let partialBanner;
    if (!ctx.ptcInternal && (tokenCount > maxTokens || byteCount > maxBytes)) {
      const effectiveTokenCap = Math.min(maxTokens, Math.max(256, Math.floor(maxBytes / 4)));
      const partial = createTokenCapPartialView({
        content: rangeText,
        startLine: startIdx + 1,
        totalLines,
        tokenCount: Math.max(tokenCount, Math.ceil(byteCount / 4)),
        maxTokens: effectiveTokenCap,
        displayPath
      });
      finalLines = partial.content.length === 0 ? [] : partial.content.split("\n");
      truncatedByBudget = true;
      partialBanner = partial.notice;
    }
    const isPartialView = truncatedByBudget;
    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs,
      size: st.size,
      sha256: decoded.sha256,
      isPartialView,
      sourceTool: "Read",
      offset: startIdx + 1,
      limit: requestedLimit ?? (truncatedByBudget ? finalLines.length : void 0),
      readAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    const parts = [];
    if (partialBanner) {
      parts.push(partialBanner);
    } else if (startIdx > 0 || endIdx < totalLines) {
      const shownStart = finalLines.length > 0 ? startIdx + 1 : offset;
      const shownEnd = startIdx + finalLines.length;
      const nextHint = shownEnd < totalLines ? ` Continue with: gwh read ${displayPath} --offset ${shownEnd + 1} --limit ${requestedLimit ?? Math.max(100, finalLines.length)}` : "";
      parts.push(
        `[Showing lines ${shownStart}-${shownEnd} of ${totalLines} in ${displayPath} (${st.size} bytes, ${decoded.encoding}, ${decoded.eol === "\r\n" ? "CRLF" : "LF"}).${nextHint}]`
      );
    }
    if (totalLines === 0) {
      parts.push(`(empty file: ${displayPath})`);
    } else if (finalLines.length === 0) {
      parts.push(`(offset ${offset} exceeds file length ${totalLines} in ${displayPath})`);
    } else {
      parts.push(finalLines.map((line, i) => `${startIdx + i + 1}	${line}`).join("\n"));
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: parts.join("\n") + "\n",
      data: {
        path: displayPath,
        startLine: startIdx + 1,
        numLines: finalLines.length,
        totalLines,
        encoding: decoded.encoding,
        eol: decoded.eol === "\r\n" ? "CRLF" : "LF",
        truncated: truncatedByBudget,
        content: finalLines.join("\n")
      }
    };
  } catch (err) {
    return handleFsError(err);
  }
}
async function handleWrite(args, ctx) {
  try {
    const positionals = getPositionalArgs(
      args,
      /* @__PURE__ */ new Set(["--args-file", "--content-file", "--content", "--path", "--file-path"])
    );
    const forceFlag = hasFlag(args, "--force", "-f");
    const contentFileArg = extractFlagValue(args, "--content-file");
    const inlineContent = extractFlagValue(args, "--content");
    let targetPath = positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let content;
    let force = forceFlag;
    if (!targetPath) {
      const payload = loadJsonPayload(args, ctx, { fallbackToPipedStdin: true });
      const resolvedTarget = payload.path ?? payload.file_path ?? payload.filePath;
      if (typeof resolvedTarget !== "string" || typeof payload.content !== "string") {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: 'Error: JSON payload for `gwh write` must include string "path" (or "file_path") and "content".\n'
        };
      }
      targetPath = resolvedTarget;
      content = payload.content;
      if (semanticBoolean(payload.force, false)) force = true;
    } else if (contentFileArg !== void 0) {
      const { absPath: srcAbs } = resolveWorkspacePath(ctx.cwd, contentFileArg);
      content = readDecodedTextFile(srcAbs, contentFileArg).text;
    } else if (inlineContent !== void 0) {
      content = inlineContent;
    } else {
      const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
      if (payload.source === "none") {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: "Error: `gwh write` requires content via --stdin, --args-file <path|->, --content-file <path>, or --content <text>.\n"
        };
      }
      if (payload.source === "args-file") {
        try {
          const parsed = JSON.parse(payload.raw);
          if (parsed && typeof parsed === "object" && typeof parsed.content === "string") {
            content = parsed.content;
            if (semanticBoolean(parsed.force, false)) force = true;
          } else {
            content = payload.raw;
          }
        } catch {
          content = payload.raw;
        }
      } else {
        content = payload.raw;
      }
    }
    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);
    let encoding = "utf-8";
    let eol = "\n";
    if (fs9.existsSync(absPath)) {
      const st = fs9.statSync(absPath);
      if (st.isDirectory()) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Cannot write to directory "${displayPath}".
`
        };
      }
      const existingBuf = fs9.readFileSync(absPath);
      if (!force) {
        const staleErr = checkFreshness(ctx.cwd, absPath, displayPath, existingBuf, st, true);
        if (staleErr) return staleErr;
      }
      try {
        const decoded = decodeTextBuffer(existingBuf, displayPath);
        encoding = decoded.encoding;
        eol = decoded.eol;
      } catch (err) {
        if (err instanceof FileEncodingError) {
          return {
            exitCode: EXIT_CODES.ENCODING_OR_BINARY,
            stderr: `Error: ${EDIT_UNSUPPORTED_ENCODING_MESSAGE}
`
          };
        }
        throw err;
      }
    }
    const backup = backupBeforeMutate(
      ctx.cwd,
      "write",
      [{ absPath, displayPath }],
      ctx.config.safety.maxUndoSteps
    );
    const written = atomicWriteTextSync(absPath, content, encoding, eol);
    const stAfter = fs9.statSync(absPath);
    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs: Math.floor(stAfter.mtimeMs),
      size: stAfter.size,
      sha256: written.sha256,
      isPartialView: false,
      sourceTool: "Write",
      readAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    markDirtyFile(ctx.cwd, displayPath);
    const lineCount = countLogicalLines(content);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Wrote ${displayPath} (${written.byteLength} bytes, ${lineCount} lines, ${encoding}, ${eol === "\r\n" ? "CRLF" : "LF"}, backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}
`,
      reminderEvent: { mutated: true },
      data: {
        path: displayPath,
        bytes: written.byteLength,
        lines: lineCount,
        encoding,
        eol: eol === "\r\n" ? "CRLF" : "LF",
        backupId: backup.id
      }
    };
  } catch (err) {
    return handleFsError(err);
  }
}
async function handleEdit(args, ctx) {
  try {
    const positionals = getPositionalArgs(
      args,
      /* @__PURE__ */ new Set(["--args-file", "--old", "--new", "--path", "--file-path"])
    );
    let targetPath = positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let force = hasFlag(args, "--force", "-f");
    let showDiff = hasFlag(args, "--diff");
    const cliReplaceAll = hasFlag(args, "--replace-all");
    const cliOld = extractFlagValue(args, "--old");
    const cliNew = extractFlagValue(args, "--new");
    const edits = [];
    if (cliOld !== void 0 && cliNew !== void 0) {
      edits.push({ oldStr: cliOld, newStr: cliNew, replaceAll: cliReplaceAll });
    } else {
      const payload = loadJsonPayload(args, ctx, { fallbackToPipedStdin: true });
      const payloadPath = payload.path ?? payload.file_path ?? payload.filePath;
      if (!targetPath && typeof payloadPath === "string") targetPath = payloadPath;
      if (semanticBoolean(payload.force, false)) force = true;
      if (semanticBoolean(payload.diff, false)) showDiff = true;
      if (Array.isArray(payload.edits) && payload.edits.length > 0) {
        for (const item of payload.edits) {
          const oldStr = item.old_string ?? item.oldString;
          const newStr = item.new_string ?? item.newString;
          if (typeof oldStr !== "string" || typeof newStr !== "string") {
            return {
              exitCode: EXIT_CODES.ERROR,
              stderr: "Error: Every entry in `edits` must have string old_string and new_string.\n"
            };
          }
          edits.push({
            oldStr,
            newStr,
            replaceAll: semanticBoolean(item.replace_all ?? item.replaceAll, false) || cliReplaceAll
          });
        }
      } else {
        const oldStr = payload.old_string ?? payload.oldString;
        const newStr = payload.new_string ?? payload.newString;
        if (typeof oldStr !== "string" || typeof newStr !== "string") {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: 'Error: Edit payload must include "old_string" and "new_string" (or "edits" array).\n'
          };
        }
        edits.push({
          oldStr,
          newStr,
          replaceAll: semanticBoolean(payload.replace_all ?? payload.replaceAll, false) || cliReplaceAll
        });
      }
    }
    if (!targetPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh edit <path> --old <str> --new <str> [--replace-all] [--force] [--diff]\n   or: gwh edit --stdin / --args-file <path>\n"
      };
    }
    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);
    if (displayPath.toLowerCase().endsWith(".ipynb")) {
      return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${EDIT_NOTEBOOK_MESSAGE}
` };
    }
    if (!fs9.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: ${suggestMissingFile(ctx.cwd, absPath, displayPath)}
`
      };
    }
    const st = fs9.statSync(absPath);
    const buf = fs9.readFileSync(absPath);
    if (!force) {
      const staleErr = checkFreshness(ctx.cwd, absPath, displayPath, buf, st, true);
      if (staleErr) return staleErr;
    }
    let decoded;
    try {
      decoded = decodeTextBuffer(buf, displayPath);
    } catch (err) {
      if (err instanceof FileEncodingError) {
        return {
          exitCode: EXIT_CODES.ENCODING_OR_BINARY,
          stderr: `Error: ${EDIT_UNSUPPORTED_ENCODING_MESSAGE}
`
        };
      }
      throw err;
    }
    const originalText = decoded.text;
    let working = originalText;
    const strategiesUsed = [];
    let totalReplacements = 0;
    for (let idx = 0; idx < edits.length; idx += 1) {
      const item = edits[idx];
      const normalizedOld = normalizeLineEndings(item.oldStr);
      const normalizedNew = normalizeLineEndings(item.newStr);
      if (normalizedOld.length === 0) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Edit #${idx + 1} has empty old_string. Use \`gwh write\` to create/replace files.
`
        };
      }
      if (normalizedOld === normalizedNew) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Edit #${idx + 1} old_string and new_string are identical.
`
        };
      }
      const match = findEditMatch({
        content: working,
        search: normalizedOld,
        replaceAll: item.replaceAll
      });
      if (match.status === "not_found") {
        const escapeNote = UNICODE_ESCAPE_PATTERN.test(item.oldStr) ? EDIT_ESCAPE_NOTE : "";
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} old_string not found in "${displayPath}". Re-read the file to verify exact context.${escapeNote}
`
        };
      }
      if (match.status === "ambiguous") {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} matched ${match.candidateCount} distinct candidates via "${match.strategy}" in "${displayPath}". Provide more surrounding context.
`
        };
      }
      if (!item.replaceAll && match.candidateCount > 1) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} matched ${match.candidateCount} occurrences in "${displayPath}". Provide more surrounding context or pass --replace-all.
`
        };
      }
      const normalizedRep = normalizeReplacementForMatch(match.strategy, normalizedNew);
      const indentedRep = adjustReplacementIndent(
        match.strategy,
        normalizedOld,
        match.actualString,
        normalizedRep
      );
      const finalRep = preserveQuoteStyle(normalizedOld, match.actualString, indentedRep);
      working = applyEditToContent(working, match.actualString, finalRep, item.replaceAll);
      totalReplacements += item.replaceAll ? match.candidateCount : 1;
      strategiesUsed.push(match.strategy);
    }
    const backup = backupBeforeMutate(
      ctx.cwd,
      "edit",
      [{ absPath, displayPath }],
      ctx.config.safety.maxUndoSteps
    );
    const written = atomicWriteTextSync(absPath, working, decoded.encoding, decoded.eol);
    const stAfter = fs9.statSync(absPath);
    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs: Math.floor(stAfter.mtimeMs),
      size: stAfter.size,
      sha256: written.sha256,
      isPartialView: false,
      sourceTool: "Edit",
      readAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    markDirtyFile(ctx.cwd, displayPath);
    const strategyList = [...new Set(strategiesUsed)];
    const summary2 = `Edited ${displayPath} (replacements: ${totalReplacements}, strategy: ${strategyList.join(",")}, backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}`;
    const out = showDiff ? `${summary2}
${formatSimpleDiff(displayPath, originalText, working)}
` : `${summary2}
`;
    return {
      exitCode: EXIT_CODES.OK,
      stdout: out,
      reminderEvent: { mutated: true },
      data: {
        path: displayPath,
        replacements: totalReplacements,
        strategies: strategyList,
        backupId: backup.id
      }
    };
  } catch (err) {
    return handleFsError(err);
  }
}
async function handlePatch(args, ctx) {
  try {
    const dryRun = hasFlag(args, "--dry-run");
    const showDiff = hasFlag(args, "--diff");
    const force = hasFlag(args, "--force", "-f");
    const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
    if (payload.source === "none" || payload.raw.trim().length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh patch [--dry-run] [--diff] [--force] --stdin | --args-file <path|->\n"
      };
    }
    let sections;
    try {
      sections = parseStructuredPatch(payload.raw);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
      };
    }
    if (sections.length === 0) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Error: Patch contains no file operations.\n" };
    }
    const plan = [];
    for (const sec of sections) {
      const resolved = resolveWorkspacePath(ctx.cwd, sec.path);
      if (sec.type === "add") {
        if (fs9.existsSync(resolved.absPath) && !force) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Error: Cannot add file that already exists: ${resolved.displayPath} (pass --force to overwrite).
`
          };
        }
        plan.push({
          kind: "add",
          absPath: resolved.absPath,
          displayPath: resolved.displayPath,
          beforeText: "",
          afterText: sec.contents,
          encoding: "utf-8",
          eol: "\n"
        });
        continue;
      }
      if (sec.type === "delete") {
        if (!fs9.existsSync(resolved.absPath)) {
          return {
            exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
            stderr: `Error: Cannot delete missing file: ${resolved.displayPath}
`
          };
        }
        const st2 = fs9.statSync(resolved.absPath);
        const buf2 = fs9.readFileSync(resolved.absPath);
        if (!force) {
          const staleErr = checkFreshness(
            ctx.cwd,
            resolved.absPath,
            resolved.displayPath,
            buf2,
            st2,
            true
          );
          if (staleErr) return staleErr;
        }
        plan.push({
          kind: "delete",
          absPath: resolved.absPath,
          displayPath: resolved.displayPath,
          encoding: "utf-8",
          eol: "\n"
        });
        continue;
      }
      if (!fs9.existsSync(resolved.absPath)) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: ${suggestMissingFile(ctx.cwd, resolved.absPath, resolved.displayPath)}
`
        };
      }
      const st = fs9.statSync(resolved.absPath);
      const buf = fs9.readFileSync(resolved.absPath);
      if (!force) {
        const staleErr = checkFreshness(
          ctx.cwd,
          resolved.absPath,
          resolved.displayPath,
          buf,
          st,
          true
        );
        if (staleErr) return staleErr;
      }
      const decoded = decodeTextBuffer(buf, resolved.displayPath);
      let afterText;
      try {
        afterText = derivePatchedContent(decoded.text, sec.chunks);
      } catch (err) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error in ${resolved.displayPath}: ${err instanceof Error ? err.message : String(err)}
`
        };
      }
      let moveResolved;
      if (sec.movePath) {
        moveResolved = resolveWorkspacePath(ctx.cwd, sec.movePath);
        if (fs9.existsSync(moveResolved.absPath) && moveResolved.absPath !== resolved.absPath && !force) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Error: Move target already exists: ${moveResolved.displayPath}
`
          };
        }
      }
      plan.push({
        kind: "update",
        absPath: resolved.absPath,
        displayPath: resolved.displayPath,
        moveAbsPath: moveResolved?.absPath,
        moveDisplayPath: moveResolved?.displayPath,
        beforeText: decoded.text,
        afterText,
        encoding: decoded.encoding,
        eol: decoded.eol
      });
    }
    const summaryLines = [];
    const diffBlocks = [];
    for (const op of plan) {
      if (op.kind === "add") {
        summaryLines.push(`A ${op.displayPath}`);
        if (showDiff) diffBlocks.push(formatSimpleDiff(op.displayPath, "", op.afterText ?? ""));
      } else if (op.kind === "delete") {
        summaryLines.push(`D ${op.displayPath}`);
      } else if (op.moveDisplayPath && op.moveDisplayPath !== op.displayPath) {
        summaryLines.push(`M ${op.displayPath} -> ${op.moveDisplayPath}`);
        if (showDiff) {
          diffBlocks.push(
            formatSimpleDiff(op.moveDisplayPath, op.beforeText ?? "", op.afterText ?? "")
          );
        }
      } else {
        summaryLines.push(`M ${op.displayPath}`);
        if (showDiff) {
          diffBlocks.push(
            formatSimpleDiff(op.displayPath, op.beforeText ?? "", op.afterText ?? "")
          );
        }
      }
    }
    if (dryRun) {
      const out2 = [
        "[dry-run] Patch validated successfully (no files modified):",
        ...summaryLines,
        ...diffBlocks.length > 0 ? ["", ...diffBlocks] : []
      ].join("\n");
      return { exitCode: EXIT_CODES.OK, stdout: out2 + "\n" };
    }
    const backupTargets = [];
    for (const op of plan) {
      backupTargets.push({ absPath: op.absPath, displayPath: op.displayPath });
      if (op.moveAbsPath && op.moveDisplayPath && op.moveAbsPath !== op.absPath) {
        backupTargets.push({
          absPath: op.moveAbsPath,
          displayPath: op.moveDisplayPath,
          movedFrom: op.displayPath
        });
      }
    }
    const backup = backupBeforeMutate(
      ctx.cwd,
      "patch",
      backupTargets,
      ctx.config.safety.maxUndoSteps
    );
    for (const op of plan) {
      if (op.kind === "delete") {
        fs9.unlinkSync(op.absPath);
        markDirtyFile(ctx.cwd, op.displayPath);
        continue;
      }
      const destAbs = op.moveAbsPath ?? op.absPath;
      const destDisplay = op.moveDisplayPath ?? op.displayPath;
      const written = atomicWriteTextSync(destAbs, op.afterText ?? "", op.encoding, op.eol);
      if (op.moveAbsPath && op.moveAbsPath !== op.absPath && fs9.existsSync(op.absPath)) {
        fs9.unlinkSync(op.absPath);
      }
      const stAfter = fs9.statSync(destAbs);
      recordReadState(ctx.cwd, destAbs, {
        path: destDisplay,
        mtimeMs: Math.floor(stAfter.mtimeMs),
        size: stAfter.size,
        sha256: written.sha256,
        isPartialView: false,
        sourceTool: "Edit",
        readAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      markDirtyFile(ctx.cwd, destDisplay);
    }
    const out = [
      ...summaryLines,
      `Patch applied (${plan.length} file(s), backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}`,
      ...diffBlocks.length > 0 ? ["", ...diffBlocks] : []
    ].join("\n");
    return {
      exitCode: EXIT_CODES.OK,
      stdout: out + "\n",
      reminderEvent: { mutated: true },
      data: { files: summaryLines, backupId: backup.id }
    };
  } catch (err) {
    return handleFsError(err);
  }
}
async function handleUndo(args, ctx) {
  try {
    const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set(["--steps", "--id"]));
    const sub = positionals[0];
    if (sub === "list") {
      const backups = listUndo(ctx.cwd);
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(backups, null, 2) + "\n" };
      }
      if (backups.length === 0) {
        return { exitCode: EXIT_CODES.OK, stdout: "No undo snapshots recorded.\n" };
      }
      const lines2 = backups.slice().reverse().map(
        (b, idx) => `${idx + 1}. ${b.id} | ${b.op} | ${b.timestamp} | ${b.files.map((f) => f.path).join(", ")}`
      );
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `Undo snapshots (${backups.length}, newest first):
${lines2.join("\n")}
`
      };
    }
    const rawSteps = extractFlagValue(args, "--steps");
    const id = extractFlagValue(args, "--id");
    const steps = rawSteps !== void 0 ? Number.parseInt(rawSteps, 10) : 1;
    if (rawSteps !== void 0 && (!Number.isFinite(steps) || steps <= 0)) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Error: --steps must be a positive integer.\n" };
    }
    const res = restoreUndo(ctx.cwd, id ? { id } : { steps });
    const rs = loadReadState(ctx.cwd);
    const touchedSet = /* @__PURE__ */ new Set([...res.restoredFiles, ...res.deletedCreatedFiles]);
    for (const key of Object.keys(rs)) {
      if (touchedSet.has(rs[key].path)) {
        delete rs[key];
      }
    }
    saveReadState(ctx.cwd, rs);
    const lines = [
      `Undid ${res.restoredEntries.length} snapshot(s): ${res.restoredEntries.map((e) => e.id).join(", ")}`
    ];
    if (res.restoredFiles.length > 0) {
      lines.push(`Restored: ${[...new Set(res.restoredFiles)].join(", ")}`);
    }
    if (res.deletedCreatedFiles.length > 0) {
      lines.push(`Removed newly-created: ${[...new Set(res.deletedCreatedFiles)].join(", ")}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n" };
  } catch (err) {
    return handleFsError(err);
  }
}
var STAT_MAX_LINECOUNT_BYTES = 16 * 1024 * 1024;
async function handleStat(args, ctx) {
  try {
    const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set());
    if (positionals.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh stat <path> [path2...]\n"
      };
    }
    const results = [];
    let anyMissing = false;
    for (const target of positionals) {
      const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, target);
      if (!fs9.existsSync(absPath)) {
        anyMissing = true;
        results.push({ path: displayPath, exists: false });
        continue;
      }
      const st = fs9.statSync(absPath);
      if (st.isDirectory()) {
        results.push({
          path: displayPath,
          exists: true,
          type: "directory",
          size: st.size,
          mtime: st.mtime.toISOString()
        });
        continue;
      }
      if (st.isFile()) {
        const ext = path11.extname(absPath).toLowerCase();
        const isKnownBinary = UNSUPPORTED_BINARY_EXTENSIONS.has(ext);
        if (st.size > STAT_MAX_LINECOUNT_BYTES || isKnownBinary) {
          const buf2 = st.size <= STAT_MAX_LINECOUNT_BYTES ? fs9.readFileSync(absPath) : void 0;
          const sha2562 = buf2 ? sha256Buffer(buf2) : void 0;
          results.push({
            path: displayPath,
            exists: true,
            type: "file",
            size: st.size,
            mtime: st.mtime.toISOString(),
            ...sha2562 ? { sha256: sha2562 } : {},
            binary: true
          });
          continue;
        }
        const buf = fs9.readFileSync(absPath);
        const sha256 = sha256Buffer(buf);
        const binary = isBinaryBuffer(buf);
        let lineCount;
        if (!binary) {
          try {
            const dec = decodeTextBuffer(buf, displayPath);
            lineCount = countLogicalLines(dec.text);
          } catch {
          }
        }
        results.push({
          path: displayPath,
          exists: true,
          type: "file",
          size: st.size,
          mtime: st.mtime.toISOString(),
          sha256,
          ...lineCount !== void 0 ? { lines: lineCount } : {},
          binary
        });
        continue;
      }
      results.push({
        path: displayPath,
        exists: true,
        type: "other",
        size: st.size,
        mtime: st.mtime.toISOString()
      });
    }
    const payloadData = results.length === 1 ? results[0] : results;
    if (ctx.json) {
      return {
        exitCode: anyMissing ? EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND : EXIT_CODES.OK,
        stdout: JSON.stringify(payloadData, null, 2) + "\n",
        data: payloadData
      };
    }
    const lines = results.map((r) => {
      if (!r.exists) return `MISSING ${r.path}`;
      if (r.type === "directory") return `DIR  ${r.path} | mtime:${r.mtime}`;
      const extra = r.binary ? "binary" : `${r.lines ?? 0} lines`;
      const hashPart = r.sha256 ? ` | sha256:${r.sha256.slice(0, 16)}` : "";
      return `FILE ${r.path} | ${r.size} bytes | ${extra}${hashPart} | mtime:${r.mtime}`;
    });
    return {
      exitCode: anyMissing ? EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND : EXIT_CODES.OK,
      stdout: lines.join("\n") + "\n",
      data: payloadData
    };
  } catch (err) {
    return handleFsError(err);
  }
}
var fsCommands = {
  read: handleRead,
  write: handleWrite,
  edit: handleEdit,
  patch: handlePatch,
  undo: handleUndo,
  stat: handleStat
};

// src/commands/intel.ts
import crypto5 from "node:crypto";
import fs11 from "node:fs";
import path13 from "node:path";

// src/utils/smart-search.ts
import { spawn as spawn4 } from "node:child_process";
import { promises as fs10 } from "node:fs";
import path12 from "node:path";
function isAscii(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false;
  }
  return true;
}
function isWordBoundaryAt(rawTarget, idx) {
  const next = idx + 1 < rawTarget.length ? rawTarget.charCodeAt(idx + 1) : 0;
  const nextIsWord = next >= 97 && next <= 122 || next >= 65 && next <= 90 || next >= 48 && next <= 57;
  if (!nextIsWord) return false;
  if (idx <= 0) return true;
  const prev = rawTarget.charCodeAt(idx - 1);
  if (prev === 47 || prev === 45 || prev === 95 || prev === 46 || prev === 32) {
    return true;
  }
  const cur = rawTarget.charCodeAt(idx);
  return prev >= 97 && prev <= 122 && cur >= 65 && cur <= 90;
}
function findContiguousIndex(haystack, needle) {
  if (needle.length === 0) return 0;
  if (needle.length > haystack.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}
function subsequenceCost(needle, haystack) {
  if (!needle) return 2147483647;
  if (isAscii(needle) && isAscii(haystack)) {
    const query2 = needle.toLowerCase();
    const lowered2 = haystack.toLowerCase();
    const contiguousAt2 = lowered2.indexOf(query2);
    if (contiguousAt2 >= 0) {
      return contiguousAt2 === 0 ? -100 : -60 + Math.min(25, contiguousAt2);
    }
    const qLen = query2.length;
    const hLen = lowered2.length;
    let bestCost;
    let searchFrom = 0;
    let attempts = 0;
    while (searchFrom <= hLen - qLen && attempts < 64) {
      const startPos = lowered2.indexOf(query2[0], searchFrom);
      if (startPos < 0 || startPos > hLen - qLen) break;
      attempts++;
      searchFrom = startPos + 1;
      let cursor2 = startPos + 1;
      let prevMatch = startPos;
      let consecutiveHits = 0;
      let boundaryHits = isWordBoundaryAt(haystack, startPos) ? 1 : 0;
      let failed = false;
      for (let i = 1; i < qLen; i++) {
        const targetCode = query2.charCodeAt(i);
        while (cursor2 < hLen && lowered2.charCodeAt(cursor2) !== targetCode) cursor2++;
        if (cursor2 === hLen) {
          failed = true;
          break;
        }
        if (cursor2 === prevMatch + 1) {
          consecutiveHits++;
        } else if (isWordBoundaryAt(haystack, cursor2)) {
          boundaryHits++;
        }
        prevMatch = cursor2;
        cursor2++;
      }
      if (failed) break;
      const gapPenalty = Math.max(0, prevMatch - startPos + 1 - qLen) * 2;
      const bonus = (startPos === 0 ? 8 : 0) + Math.min(24, consecutiveHits * 6 + boundaryHits * 5);
      const cost = Math.max(-30, gapPenalty - bonus);
      if (bestCost === void 0 || cost < bestCost) {
        bestCost = cost;
      }
    }
    return bestCost;
  }
  const lowered = [...haystack.toLowerCase()];
  const query = [...needle.toLowerCase()];
  const contiguousAt = findContiguousIndex(lowered, query);
  if (contiguousAt >= 0) {
    return contiguousAt === 0 ? -100 : -60 + Math.min(25, contiguousAt);
  }
  let cursor = 0;
  let last = -1;
  for (const ch of query) {
    while (cursor < lowered.length && lowered[cursor] !== ch) cursor++;
    if (cursor === lowered.length) return void 0;
    last = cursor++;
  }
  let backCursor = last;
  let first = last;
  for (let i = query.length - 1; i >= 0; i--) {
    const ch = query[i];
    while (backCursor >= 0 && lowered[backCursor] !== ch) backCursor--;
    first = backCursor--;
  }
  return Math.max(0, last - first + 1 - query.length) - (first === 0 ? 20 : 0);
}
function scoreSubsequence(query, target) {
  const cost = subsequenceCost(query, target);
  return cost === void 0 ? -1 : Math.max(1, 1e3 - cost);
}
function prepareFuzzyTokens(query) {
  const trimmed = query.trim().replace(/\\/g, "/");
  if (!trimmed) return [];
  return trimmed.split(/\s+/).filter(Boolean).map((raw) => ({
    raw,
    lower: raw.toLowerCase(),
    hasSlash: raw.includes("/")
  }));
}
function scorePreparedTokens(tokens, candidatePosix) {
  if (tokens.length === 0) return -1;
  const slashIdx = candidatePosix.lastIndexOf("/");
  const basename2 = slashIdx === -1 ? candidatePosix : candidatePosix.slice(slashIdx + 1);
  const lowerBase = basename2.toLowerCase();
  let totalScore = 0;
  for (const tok of tokens) {
    const fullScore = scoreSubsequence(tok.raw, candidatePosix);
    if (fullScore < 0) return -1;
    const baseScore = !tok.hasSlash ? scoreSubsequence(tok.raw, basename2) : -1;
    totalScore += baseScore >= 0 ? Math.max(fullScore, baseScore + 45) : fullScore;
    if (lowerBase === tok.lower) totalScore += 60;
  }
  return totalScore;
}
function rankFuzzyPaths(query, candidates, maxResults) {
  const tokens = prepareFuzzyTokens(query);
  if (tokens.length === 0) return { matches: [], totalMatched: 0 };
  const scored = [];
  for (const candidate of candidates) {
    const score = scorePreparedTokens(tokens, candidate);
    if (score >= 0) scored.push({ path: candidate, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
  return {
    matches: scored.slice(0, maxResults),
    totalMatched: scored.length
  };
}
var SYMBOL_BUCKETS = [
  "definitions",
  "exports/imports",
  "usages",
  "tests/comments"
];
var MAX_ENCLOSING_FILES = 20;
var MAX_ENCLOSING_CONCURRENCY = 6;
var MAX_ENC_LINES = 40;
var MAX_FILE_BYTES = 2 * 1024 * 1024;
var SYMBOL_SCAN_CAP = 200;
var SYMBOL_CAP_NO_DEFS_NOTE = "[note: 200-match cap reached with 0 definitions found \u2014 narrow path/glob to locate definitions]";
var TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__|spec|specs)\/|\.(?:test|spec)\.[^.]+$|(?:^|\/)test_[^/]+\.py$|_test\.go$/i;
var C_EXTS = /* @__PURE__ */ new Set([
  ".java",
  ".kt",
  ".kts",
  ".cs",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".m",
  ".mm",
  ".swift"
]);
var JS_TS_EXTS = /* @__PURE__ */ new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
var STMT_KW_RE = /^(?:return|throw|await|yield|new|delete|typeof|case|else|raise|assert|del|go|defer|package|import|from|export|if|for|while|switch|catch|with)\b/;
var CTRL_KW_RE = /^(?:if|for|while|switch|catch|with)$/;
var bLen = (s) => Buffer.byteLength(s, "utf8");
var escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var buildSymbolRegexPattern = (sym) => `${/^[A-Za-z0-9_]/.test(sym) ? "\\b" : ""}${escapeRegExp(sym)}${/[A-Za-z0-9_]$/.test(sym) ? "\\b" : ""}`;
var isTestFilePath = (rel) => TEST_PATH_RE.test(rel);
var isCommentLine = (t) => t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("#");
async function runWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, Math.trunc(concurrency)), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        await worker(items[idx]);
      }
    })
  );
}
function createSymbolClassifier(symbol, caseSensitive = true) {
  const fl = caseSensitive ? "" : "i";
  const s = buildSymbolRegexPattern(symbol);
  const mod = "(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|virtual|override|async|synchronized|inline|constexpr|explicit|extern|friend|get|set)";
  const impExpRe = new RegExp(
    `^(?:import\\b|export\\s+(?:type\\s+)?\\{|export\\s+\\*|export\\s+default\\s+${s}(?![A-Za-z0-9_$])|from\\s+\\S+\\s+import\\b|(?:pub(?:\\([^)]*\\))?\\s+)?use\\s+|(?:module\\.)?exports(?:\\.[A-Za-z0-9_$]+)?\\s*=)|\\brequire\\s*\\(`,
    fl
  );
  const defRes = [
    `^(?:export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\s*\\*?|class|interface|type|(?:const\\s+)?enum|namespace)\\s+${s}(?=\\s|[<(={:;]|$)`,
    `^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${s}\\s*(?::[^=]+)?=(?!=)`,
    `^(?:${mod}\\s+)+\\*?${s}\\s*(?:<[^>]*>)?\\s*\\(`,
    `^(?:(?:async\\s+)?def\\s+${s}\\s*\\(|class\\s+${s}\\s*(?:\\(|:))`,
    `^(?:func\\s+(?:\\([^)]*\\)\\s*)?${s}\\s*(?:\\[[^\\]]*\\])?\\s*\\(|type\\s+${s}(?=\\s|\\[|$))`,
    `^(?:pub(?:\\([^)]*\\))?\\s+)?(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern(?:\\s+"[^"]*")?\\s+)?(?:fn|struct|enum|trait|type|mod|macro_rules!)\\s+${s}(?=\\s|[<({:;!]|$)`,
    `^(?:(?:${mod}|template\\s*<[^>]*>)\\s+)*(?:class|interface|struct|enum|record)\\s+${s}(?=\\s|[<:{;]|$)`,
    `^${mod}\\s+[A-Za-z0-9_:<>,\\s*&[\\]?~]+\\s+(?:[A-Za-z_][A-Za-z0-9_:]*::)?${s}\\s*(?:<[^>]*>)?\\s*\\(`
  ].map((p) => new RegExp(p, fl));
  const bareMethodRe = new RegExp(
    `^\\*?${s}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::[^{;]+)?\\s*\\{`,
    fl
  );
  const cMethodRe = new RegExp(
    `^[A-Za-z_~][A-Za-z0-9_:<>,\\s*&[\\]?]*\\s+(?:[A-Za-z_][A-Za-z0-9_:]*::)?${s}\\s*(?:<[^>]*>)?\\s*\\(`,
    fl
  );
  const isCtrl = CTRL_KW_RE.test(symbol);
  return (rel, line) => {
    const t = line.trim();
    if (!t || isCommentLine(t) || isTestFilePath(rel)) return "tests/comments";
    if (impExpRe.test(t)) return "exports/imports";
    if (defRes.some((re) => re.test(t)) || !isCtrl && bareMethodRe.test(t)) return "definitions";
    if (C_EXTS.has(path12.posix.extname(rel).toLowerCase()) && !STMT_KW_RE.test(t) && cMethodRe.test(t)) {
      return "definitions";
    }
    return "usages";
  };
}
function shrinkLine(prefix, text, maxC, maxB) {
  const ac = maxC - prefix.length;
  const ab = maxB - bLen(prefix);
  if (ac < 12 || ab < 12) return null;
  let w = Math.min(text.length, Math.max(8, Math.min(ac, ab) - 3));
  for (let i = 0; i < 6; i++) {
    const c = `${prefix}${sliceSafeChars(text, w)}${w < text.length ? "..." : ""}`;
    const cb = bLen(c);
    if (c.length <= maxC && cb <= maxB) return c;
    w = Math.floor(w * Math.min(ac / c.length, ab / cb)) - 2;
    if (w < 8) break;
  }
  return null;
}
function capBucketedItems(items, maxHits, unit) {
  const kept = [];
  let keptHits = 0;
  let omNonTest = 0;
  let omTest = 0;
  for (const it of items) {
    if (keptHits < maxHits) {
      kept.push(it);
      keptHits += it.hitCount;
    } else if (it.bucket === "tests/comments") omTest += it.hitCount;
    else omNonTest += unit === "hits" ? it.hitCount : 1;
  }
  return { kept, omNonTest, omTest };
}
function createBudgetedRenderer(header, items, bucketed, unit, baseOmNonTest, baseOmTest, scanTruncated, budgetExceeded, leadNote, extraFooterNote) {
  if (items.length === 0) {
    return {
      text: `${header}
${budgetExceeded ? "(no matches before scan budget reached \u2014 narrow 'path' or 'glob')" : "(no matches)"}`
    };
  }
  const makeFooter = (omNonTest, omTest, shown) => {
    if (!bucketed) {
      if (omNonTest > 0 || scanTruncated || budgetExceeded || extraFooterNote) {
        const extras = [];
        if (extraFooterNote) extras.push(extraFooterNote);
        if (budgetExceeded) extras.push("scan budget reached");
        const suffix = extras.length ? `; ${extras.join("; ")}` : "";
        return `
... [truncated: showed ${shown} of ${items.length}${scanTruncated ? "+" : ""} enclosing blocks${suffix}]`;
      }
      return "";
    }
    const p = [];
    if (omNonTest > 0) p.push(`+${omNonTest}${scanTruncated ? "+" : ""} more ${unit}`);
    if (omTest > 0)
      p.push(`+${omTest}${scanTruncated && omNonTest === 0 ? "+" : ""} hits in tests/comments`);
    if (!omNonTest && !omTest && scanTruncated) p.push(`truncated at ${shown} matches`);
    if (extraFooterNote) p.push(extraFooterNote);
    if (budgetExceeded) p.push("scan budget reached \u2014 narrow 'path' or 'glob'");
    return p.length ? `
... (${p.join("; ")})` : "";
  };
  const render2 = (cb, bb) => {
    const bounded = Number.isFinite(cb) || Number.isFinite(bb);
    const fullHdr = leadNote ? `${header}
${leadNote}` : header;
    const hdr = leadNote && bounded && (cb <= fullHdr.length + 24 || bb <= bLen(fullHdr) + 24) ? header : fullHdr;
    const hdrB = bLen(hdr);
    if (bounded && (cb <= hdr.length + 24 || bb <= hdrB + 24)) return null;
    const totalItemHits = items.reduce((a, b) => a + b.hitCount, 0);
    const maxFtr = makeFooter(
      baseOmNonTest + (unit === "hits" ? totalItemHits : items.length),
      baseOmTest + totalItemHits,
      items.length
    );
    const resC = bounded ? maxFtr.length : 0;
    const resB = bounded ? bLen(maxFtr) : 0;
    const parts = [hdr];
    let usedC = hdr.length;
    let usedB = hdrB;
    let shown = 0;
    let omNonTest = baseOmNonTest;
    let omTest = baseOmTest;
    let stopped = false;
    let lastBucket;
    let lastFile;
    for (const it of items) {
      if (stopped) {
        if (bucketed && it.bucket === "tests/comments") omTest += it.hitCount;
        else omNonTest += unit === "hits" ? it.hitCount : 1;
        continue;
      }
      const needB = Boolean(bucketed && it.bucket && it.bucket !== lastBucket);
      const pfx = `${needB ? `
[${it.bucket}]` : ""}${needB || it.file !== lastFile ? `
${it.file}` : ""}`;
      const pfxB = bLen(pfx);
      let chunk = `
${it.body}`;
      let chunkB = bLen(chunk);
      const fits = (c, b) => !bounded || usedC + pfx.length + c + resC <= cb && usedB + pfxB + b + resB <= bb;
      if (!fits(chunk.length, chunkB)) {
        if (shown > 0) {
          stopped = true;
          if (bucketed && it.bucket === "tests/comments") omTest += it.hitCount;
          else omNonTest += unit === "hits" ? it.hitCount : 1;
          continue;
        }
        const comp = it.compactBody ? `
${it.compactBody}` : null;
        if (comp && fits(comp.length, bLen(comp))) {
          chunk = comp;
          chunkB = bLen(comp);
        } else {
          const s = shrinkLine(
            it.shrinkPrefix ?? "",
            it.shrinkText ?? it.body,
            cb - usedC - pfx.length - resC - 1,
            bb - usedB - pfxB - resB - 1
          );
          if (!s) return null;
          chunk = `
${s}`;
          chunkB = bLen(chunk);
        }
        stopped = true;
      }
      parts.push(pfx, chunk);
      usedC += pfx.length + chunk.length;
      usedB += pfxB + chunkB;
      shown += 1;
      lastBucket = it.bucket;
      lastFile = it.file;
    }
    if (!shown) return null;
    const out = parts.join("");
    const ftr = makeFooter(omNonTest, omTest, shown);
    if (!ftr) return out;
    const full = `${out}${ftr}`;
    if (full.length <= cb && bLen(full) <= bb) return full;
    if (omTest > 0) {
      const sh = `${out}
... (+${omTest} hits in tests/comments)`;
      if (sh.length <= cb && bLen(sh) <= bb) return sh;
    }
    return out;
  };
  return {
    text: render2(Infinity, Infinity) ?? `${header}
(no matches)`,
    customFit: render2
  };
}
function buildSymbolSection(params) {
  const {
    header,
    files,
    symbol,
    caseSensitive,
    maxResults,
    scanTruncated,
    budgetExceeded = false,
    formatSnippet
  } = params;
  const classify = createSymbolClassifier(symbol, caseSensitive);
  const buckets = {
    definitions: [],
    "exports/imports": [],
    usages: [],
    "tests/comments": []
  };
  let rawMatchCount = 0;
  for (const fm of files) {
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      rawMatchCount += 1;
      const bucket = classify(fm.file, line.text);
      const prefix = `  ${line.lineNumber}: `;
      buckets[bucket].push({
        bucket,
        file: fm.file,
        body: `${prefix}${formatSnippet(line)}`,
        shrinkPrefix: prefix,
        shrinkText: line.text,
        hitCount: 1
      });
    }
  }
  const ordered = SYMBOL_BUCKETS.flatMap((b) => buckets[b]);
  const { kept, omNonTest, omTest } = capBucketedItems(ordered, maxResults, "hits");
  const leadNote = buckets.definitions.length === 0 && rawMatchCount > 0 && (rawMatchCount >= SYMBOL_SCAN_CAP || scanTruncated) ? SYMBOL_CAP_NO_DEFS_NOTE : void 0;
  return createBudgetedRenderer(
    header,
    kept,
    true,
    "hits",
    omNonTest,
    omTest,
    scanTruncated,
    budgetExceeded,
    leadNote
  );
}
function findInnermostSymbol(symbols, ln) {
  let best = null;
  let bestSpan = Infinity;
  for (const s of symbols) {
    if (s.startLine > ln || ln > s.endLine) continue;
    const span = s.endLine - s.startLine;
    if (!best || span < bestSpan || span === bestSpan && (s.depth > best.depth || s.depth === best.depth && s.startLine > best.startLine)) {
      best = s;
      bestSpan = span;
    }
  }
  return best;
}
var fmtCodeLine = (lines, ln, hit) => {
  const raw = lines[ln - 1] ?? "";
  return `${hit ? ">" : " "} ${ln}: ${raw.length > 240 ? `${sliceSafeChars(raw, 240)}...` : raw}`;
};
function renderEnclosingBlock(sym, hits, lines, fallback) {
  const sorted = [...new Set(hits)].sort((a, b) => a - b);
  const hitSet = new Set(sorted);
  if (!sym) {
    const out2 = sorted.map((ln) => {
      if (lines.length) return fmtCodeLine(lines, ln, true);
      const raw = fallback ?? "";
      return `> ${ln}: ${raw.length > 240 ? `${sliceSafeChars(raw, 240)}...` : raw}`;
    });
    return { body: out2.join("\n"), compactBody: out2[0] ?? "", lastHitLine: out2[0] ?? "" };
  }
  const start = Math.max(1, sym.startLine);
  const end = Math.min(Math.max(start, sym.endLine), lines.length || sym.endLine);
  const hdr = `  [${sym.kind} ${sym.name} ${end > start ? `L${start}-L${end}` : `L${start}`}]`;
  const h0 = sorted[0];
  const h0Line = fmtCodeLine(lines, h0, true);
  const compact = [
    hdr,
    fmtCodeLine(lines, start, hitSet.has(start)),
    ...h0 !== start ? [...h0 > start + 1 ? ["  ..."] : [], h0Line] : []
  ].join("\n");
  if (end - start + 1 <= MAX_ENC_LINES) {
    const out2 = [hdr];
    for (let ln = start; ln <= end; ln++) out2.push(fmtCodeLine(lines, ln, hitSet.has(ln)));
    return { body: out2.join("\n"), compactBody: compact, lastHitLine: h0Line };
  }
  let ivs = [[start, Math.min(end, start + 2)]];
  const omitted = [];
  for (const hit of sorted) {
    const merged = [];
    for (const [lo, hi] of [
      ...ivs,
      [Math.max(start, hit - 3), Math.min(end, hit + 3)]
    ].sort((a, b) => a[0] - b[0])) {
      const prev = merged.at(-1);
      if (prev && lo <= prev[1] + 1) prev[1] = Math.max(prev[1], hi);
      else merged.push([lo, hi]);
    }
    if (merged.reduce((a, [lo, hi]) => a + hi - lo + 1, 0) <= MAX_ENC_LINES) ivs = merged;
    else omitted.push(hit);
  }
  const out = [hdr];
  let prevEnd = 0;
  for (const [lo, hi] of ivs) {
    if (prevEnd > 0 && lo > prevEnd + 1) out.push("  ...");
    for (let ln = lo; ln <= hi; ln++) out.push(fmtCodeLine(lines, ln, hitSet.has(ln)));
    prevEnd = hi;
  }
  if (omitted.length) {
    out.push(
      `  ... (+${omitted.length} more hits in symbol at ${omitted.slice(0, 4).map((l) => `L${l}`).join(",")}${omitted.length > 4 ? ",..." : ""})`
    );
  } else if (prevEnd < end) {
    out.push("  ...");
  }
  return { body: out.join("\n"), compactBody: compact, lastHitLine: h0Line };
}
async function buildEnclosingSection(params) {
  const {
    header,
    baseCwd,
    files,
    extractSymbols: extractSymbols2,
    symbolMode,
    scanTruncated,
    budgetExceeded = false,
    maxEnclosingFiles = MAX_ENCLOSING_FILES,
    enclosingConcurrency = MAX_ENCLOSING_CONCURRENCY
  } = params;
  const classify = symbolMode ? createSymbolClassifier(symbolMode.symbol, symbolMode.caseSensitive) : null;
  const rank = (b) => SYMBOL_BUCKETS.indexOf(b ?? "usages");
  const uniqueFiles = [];
  const seenFiles = /* @__PURE__ */ new Set();
  for (const fm of files) {
    if (seenFiles.has(fm.file)) continue;
    let hasMatch = false;
    let bestRank = SYMBOL_BUCKETS.length;
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      hasMatch = true;
      if (classify) {
        const r = rank(classify(fm.file, line.text));
        if (r < bestRank) bestRank = r;
      }
    }
    if (!hasMatch) continue;
    seenFiles.add(fm.file);
    uniqueFiles.push({ file: fm.file, bestRank, order: uniqueFiles.length });
  }
  const effectiveFileCap = Math.max(1, Math.trunc(maxEnclosingFiles));
  const filesToInspect = (classify ? [...uniqueFiles].sort((a, b) => a.bestRank - b.bestRank || a.order - b.order) : uniqueFiles).slice(0, effectiveFileCap);
  const cappedEnclosingFiles = uniqueFiles.length > filesToInspect.length;
  const fileData = /* @__PURE__ */ new Map();
  await runWithConcurrency(filesToInspect, enclosingConcurrency, async ({ file }) => {
    try {
      const abs = path12.resolve(baseCwd, file);
      if (!isPathInside(baseCwd, abs)) return;
      const st = await fs10.stat(abs);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
      const buf = await fs10.readFile(abs);
      if (isBinaryBuffer(buf)) return;
      const raw = buf.toString("utf8");
      const content = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
      fileData.set(file, {
        lines: content.replace(/\r\n/g, "\n").split("\n"),
        symbols: extractSymbols2(abs, content)
      });
    } catch {
    }
  });
  const dedup = /* @__PURE__ */ new Map();
  let rawMatchCount = 0;
  let defMatchCount = 0;
  for (const fm of files) {
    const data = fileData.get(fm.file);
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      rawMatchCount += 1;
      const sym = data ? findInnermostSymbol(data.symbols, line.lineNumber) : null;
      const key = sym ? `${fm.file}\0${sym.startLine}\0${sym.endLine}` : `${fm.file}\0raw\0${line.lineNumber}`;
      const b = classify ? classify(fm.file, line.text) : void 0;
      if (b === "definitions") defMatchCount += 1;
      const ex = dedup.get(key);
      if (ex) {
        ex.hits.push(line.lineNumber);
        if (b && ex.bucket && rank(b) < rank(ex.bucket)) ex.bucket = b;
      } else {
        dedup.set(key, {
          file: fm.file,
          sym,
          hits: [line.lineNumber],
          fallback: line.text,
          bucket: b
        });
      }
    }
  }
  let items = [...dedup.values()].map((e) => {
    const r = renderEnclosingBlock(e.sym, e.hits, fileData.get(e.file)?.lines ?? [], e.fallback);
    return {
      bucket: e.bucket,
      file: e.file,
      body: r.body,
      compactBody: r.compactBody,
      shrinkText: r.lastHitLine,
      hitCount: new Set(e.hits).size
    };
  });
  let omNonTest = 0;
  let omTest = 0;
  if (symbolMode) {
    items.sort((a, b) => rank(a.bucket) - rank(b.bucket));
    ({ kept: items, omNonTest, omTest } = capBucketedItems(
      items,
      symbolMode.maxResults,
      "blocks"
    ));
  }
  const leadNote = symbolMode && defMatchCount === 0 && rawMatchCount > 0 && (rawMatchCount >= SYMBOL_SCAN_CAP || scanTruncated) ? SYMBOL_CAP_NO_DEFS_NOTE : void 0;
  const enclosingCapNote = cappedEnclosingFiles ? `enclosing expanded for ${filesToInspect.length} of ${uniqueFiles.length} matched files` : void 0;
  return createBudgetedRenderer(
    header,
    items,
    Boolean(symbolMode),
    "blocks",
    omNonTest,
    omTest,
    scanTruncated,
    budgetExceeded,
    leadNote,
    enclosingCapNote
  );
}
var EXT_CANDS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", ".json"];
var IDX_CANDS = [
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mjs",
  "index.cjs",
  "__init__.py"
];
var ESM_MAP = {
  ".js": [".ts", ".tsx", ".mts", ".cts"],
  ".jsx": [".tsx", ".ts"],
  ".mjs": [".mts", ".ts"],
  ".cjs": [".cts", ".ts"]
};
var IMPORT_LINE_RE = /(?:^\s*(?:import|export|from|(?:pub(?:\([^)]*\))?\s+)?(?:use|mod)|#include)\b|\bfrom\s+['"]|\brequire\s*\(|\bimport\s*\()/;
var REGEX_PREV_KEYWORDS = /* @__PURE__ */ new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "export",
  "default"
]);
var DEFAULT_IGNORE_DIRS = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  "coverage",
  "target",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".harness",
  "reference"
]);
var COCHANGE_LOCKFILES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "uv.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
  "podfile.lock"
]);
var isRegFile = (p) => fs10.stat(p).then(
  (s) => s.isFile(),
  () => false
);
function stripCommentsPreservingStrings(content, allowRegexLiterals = true) {
  let out = "";
  const len = content.length;
  let inTemplateText = false;
  const templateExprBraces = [];
  let canStartRegex = true;
  for (let i = 0; i < len; ) {
    const ch = content[i];
    if (inTemplateText) {
      if (ch === "\\" && i + 1 < len) {
        out += ch + content[i + 1];
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += ch;
        inTemplateText = false;
        canStartRegex = false;
        i += 1;
        continue;
      }
      if (ch === "$" && content[i + 1] === "{") {
        out += "${";
        inTemplateText = false;
        templateExprBraces.push(0);
        canStartRegex = true;
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "`") {
      out += ch;
      inTemplateText = true;
      i += 1;
      continue;
    }
    if (templateExprBraces.length > 0) {
      if (ch === "{") {
        templateExprBraces[templateExprBraces.length - 1] += 1;
        out += ch;
        canStartRegex = true;
        i += 1;
        continue;
      }
      if (ch === "}") {
        const top = templateExprBraces[templateExprBraces.length - 1];
        out += ch;
        i += 1;
        if (top === 0) {
          templateExprBraces.pop();
          inTemplateText = true;
        } else {
          templateExprBraces[templateExprBraces.length - 1] = top - 1;
          canStartRegex = false;
        }
        continue;
      }
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = content[i];
        if (c === "\\" && i + 1 < len) {
          out += c + content[i + 1];
          i += 2;
          continue;
        }
        out += c;
        i += 1;
        if (c === quote || c === "\n") break;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === "/" && content[i + 1] === "/") {
      i += 2;
      while (i < len && content[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && content[i + 1] === "*") {
      i += 2;
      let hadNewline = false;
      while (i < len) {
        if (content[i] === "*" && content[i + 1] === "/") {
          i += 2;
          break;
        }
        if (content[i] === "\n") {
          out += "\n";
          hadNewline = true;
        }
        i += 1;
      }
      if (!hadNewline) out += " ";
      continue;
    }
    if (allowRegexLiterals && ch === "/" && canStartRegex) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < len) {
        const c = content[j];
        if (c === "\n" || c === "\r") break;
        if (c === "\\" && j + 1 < len) {
          const next = content[j + 1];
          if (next === "\n" || next === "\r") break;
          j += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          j += 1;
          continue;
        }
        if (c === "]" && inClass) {
          inClass = false;
          j += 1;
          continue;
        }
        if (c === "/" && !inClass) {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        out += content.slice(i, j);
        i = j;
        canStartRegex = false;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(content[j])) j += 1;
      const word = content.slice(i, j);
      out += word;
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      i = j;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let j = i + 1;
      while (j < len && /[0-9A-Za-z_.]/.test(content[j])) j += 1;
      out += content.slice(i, j);
      canStartRegex = false;
      i = j;
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) {
      if (ch === ">") {
        canStartRegex = i > 0 && content[i - 1] === "=";
      } else {
        canStartRegex = !")]<".includes(ch);
      }
    }
    i += 1;
  }
  return out;
}
async function resolveLocalImport(spec, fromDir, cwd) {
  const cleaned = spec.trim().replace(/[?#].*$/, "");
  if (!cleaned) return null;
  const base = path12.resolve(fromDir, cleaned);
  if (!isPathInside(cwd, base)) return null;
  const cands = [base];
  const ext = path12.extname(base).toLowerCase();
  if (ESM_MAP[ext]) {
    for (const alt of ESM_MAP[ext]) cands.push(`${base.slice(0, -ext.length)}${alt}`);
  }
  if (!EXT_CANDS.includes(ext)) {
    for (const s of EXT_CANDS) cands.push(`${base}${s}`);
  }
  for (const idx of IDX_CANDS) cands.push(path12.join(base, idx));
  for (const c of cands) {
    if (isPathInside(cwd, c) && await isRegFile(c)) return c;
  }
  return null;
}
function extractRelativeSpecifiers(content, ext) {
  const specs = /* @__PURE__ */ new Set();
  if (ext === ".py" || ext === ".pyi") {
    for (const m of content.matchAll(
      /^[ \t]*from\s+(\.+)([A-Za-z0-9_.]*)\s+import\s+([^\n#]+)/gm
    )) {
      const pfx = m[1].length === 1 ? "." : Array(m[1].length - 1).fill("..").join("/");
      if (m[2]) specs.add(`${pfx}/${m[2].replace(/\./g, "/")}`);
      else {
        for (const p of (m[3] || "").replace(/[()]/g, "").split(",")) {
          const id = p.trim().split(/\s+as\s+/)[0]?.trim();
          if (id && /^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) specs.add(`${pfx}/${id}`);
        }
      }
    }
    return [...specs];
  }
  const clean = stripCommentsPreservingStrings(content, JS_TS_EXTS.has(ext));
  for (const re of [
    /\bfrom\s+['"](\.[^'"]+)['"]/g,
    /^[ \t]*import\s+['"](\.[^'"]+)['"]/gm,
    /\b(?:import|require)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /^[ \t]*@import\s+['"](\.[^'"]+)['"]/gm
  ]) {
    for (const m of clean.matchAll(re)) if (m[1]) specs.add(m[1]);
  }
  if (C_EXTS.has(ext)) {
    for (const m of clean.matchAll(/^[ \t]*#include\s+"([^"]+)"/gm)) {
      if (m[1]) specs.add(m[1].startsWith(".") ? m[1] : `./${m[1]}`);
    }
  }
  return [...specs];
}
async function findLocalImports(targetAbs, cwd) {
  try {
    if ((await fs10.stat(targetAbs)).size > MAX_FILE_BYTES) return [];
    const buf = await fs10.readFile(targetAbs);
    if (isBinaryBuffer(buf)) return [];
    const specs = extractRelativeSpecifiers(
      buf.toString("utf8"),
      path12.extname(targetAbs).toLowerCase()
    );
    const resolved = await Promise.all(
      specs.map((s) => resolveLocalImport(s, path12.dirname(targetAbs), cwd))
    );
    return [
      ...new Set(
        resolved.filter((p) => Boolean(p && p !== targetAbs)).map((p) => toDisplayPath(cwd, p))
      )
    ].sort();
  } catch {
    return [];
  }
}
async function findReverseImporters(targetAbs, relTarget, cwd, searchRoot, searchText) {
  const stem = path12.posix.basename(relTarget, path12.posix.extname(relTarget));
  const parent = path12.posix.basename(path12.posix.dirname(relTarget));
  const needle = (stem === "index" || stem === "__init__") && parent && parent !== "." ? parent : stem;
  if (!needle) return [];
  const files = await searchText(needle, searchRoot, 200).catch(() => []);
  const segRe = new RegExp(
    `(?:^|[./:'"\\\\\\s(])${escapeRegExp(needle)}(?:$|[./:'"\\\\\\s;,)])`
  );
  const importers = /* @__PURE__ */ new Set();
  await runWithConcurrency(files, 16, async (fm) => {
    if (fm.file === relTarget) return;
    const fromDir = path12.dirname(path12.resolve(cwd, fm.file));
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      const t = line.text.trim();
      if (!t || isCommentLine(t) || !IMPORT_LINE_RE.test(t)) continue;
      const relSpecs = [...t.matchAll(/['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
      if (relSpecs.length) {
        for (const sp of relSpecs) {
          if (await resolveLocalImport(sp, fromDir, cwd) === targetAbs) {
            importers.add(fm.file);
            return;
          }
        }
        continue;
      }
      if (/^from\s+\.+[A-Za-z0-9_.]*\s+import\s+/.test(t)) {
        for (const sp of extractRelativeSpecifiers(t, ".py")) {
          if (await resolveLocalImport(sp, fromDir, cwd) === targetAbs) {
            importers.add(fm.file);
            return;
          }
        }
        continue;
      }
      const quoted = [...t.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
      if (quoted.length) {
        if (quoted.some((q) => segRe.test(q))) {
          importers.add(fm.file);
          return;
        }
        continue;
      }
      if (segRe.test(t)) {
        importers.add(fm.file);
        return;
      }
    }
  });
  return [...importers].sort();
}
async function findMatchingTests(relTarget, cwd) {
  const dirRaw = path12.posix.dirname(relTarget);
  const dir = dirRaw === "." ? "" : dirRaw;
  const stem = path12.posix.basename(relTarget, path12.posix.extname(relTarget));
  if (!stem) return [];
  const esc = escapeRegExp(stem);
  const stdRe = new RegExp(
    `^(?:${esc}\\.(?:test|spec)\\.[^.]+|test_${esc}\\.py|${esc}_test\\.go)$`,
    "i"
  );
  const dunderRe = new RegExp(`^${esc}(?:\\.(?:test|spec))?\\.[^.]+$`, "i");
  const stripped = dir.replace(/^(?:src|lib|app|pkg)\//, "");
  const dirs = /* @__PURE__ */ new Map();
  const add = (d, re) => {
    const c = d.replace(/^\/+|\/+$/g, "");
    if (!dirs.has(c)) dirs.set(c, re);
  };
  add(dir, stdRe);
  add(dir ? `${dir}/__tests__` : "__tests__", dunderRe);
  for (const root of ["test", "tests", "__tests__", "spec", "specs"]) {
    const re = root === "__tests__" ? dunderRe : stdRe;
    add(root, re);
    if (stripped && stripped !== dir) add(`${root}/${stripped}`, re);
    if (dir) add(`${root}/${dir}`, re);
  }
  const found = /* @__PURE__ */ new Set();
  const scan = async (relDir, re) => {
    try {
      const ents = await fs10.readdir(relDir ? path12.resolve(cwd, relDir) : cwd, {
        withFileTypes: true
      });
      const subs = [];
      for (const e of ents) {
        if (e.isFile() && re.test(e.name)) {
          const rf = relDir ? `${relDir}/${e.name}` : e.name;
          if (rf !== relTarget) found.add(rf);
        } else if (e.isDirectory() && (relDir === "test" || relDir === "tests") && !e.name.startsWith(".")) {
          subs.push(`${relDir}/${e.name}`);
        }
      }
      return subs;
    } catch {
      return [];
    }
  };
  const extra = (await Promise.all([...dirs.entries()].map(([d, re]) => scan(d, re)))).flat().filter((d) => !dirs.has(d)).slice(0, 12);
  if (extra.length) await Promise.all(extra.map((d) => scan(d, stdRe)));
  return [...found].sort();
}
function isIgnoredCoChangePath(relFile, targetIgnoredDirs, targetIsLockfile) {
  const segs = relFile.split("/");
  const base = (segs[segs.length - 1] ?? "").toLowerCase();
  if (!targetIsLockfile && COCHANGE_LOCKFILES.has(base)) return true;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    const lower = seg.toLowerCase();
    if ((DEFAULT_IGNORE_DIRS.has(seg) || DEFAULT_IGNORE_DIRS.has(lower)) && !targetIgnoredDirs.has(lower)) {
      return true;
    }
  }
  return false;
}
function execGitNonInteractiveAsync(args, cwd, timeoutMs = 2e3, maxOutputBytes = 512 * 1024) {
  return new Promise((resolve) => {
    const child = spawn4("git", [...args], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never"
      }
    });
    const outChunks = [];
    const errChunks = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;
    let timedOut = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish({
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        exitCode: null,
        timedOut: true
      });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      if (outLen < maxOutputBytes) {
        const take = chunk.subarray(0, maxOutputBytes - outLen);
        outChunks.push(take);
        outLen += take.length;
      }
    });
    child.stderr?.on("data", (chunk) => {
      if (errLen < 64 * 1024) {
        const take = chunk.subarray(0, 64 * 1024 - errLen);
        errChunks.push(take);
        errLen += take.length;
      }
    });
    child.on("error", (err) => {
      finish({
        stdout: "",
        stderr: "",
        exitCode: null,
        timedOut,
        error: err.message
      });
    });
    child.on("close", (code) => {
      finish({
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        exitCode: code,
        timedOut
      });
    });
  });
}
async function findGitCoChanges(relTarget, cwd, remainingMs = 1500) {
  const res = await execGitNonInteractiveAsync(
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.quotePath=false",
      "-c",
      "diff.external=",
      "-c",
      "gpg.program=false",
      "--no-pager",
      "log",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "--full-diff",
      "-n",
      "50",
      "--name-only",
      "--format=%x1e",
      "--",
      relTarget
    ],
    cwd,
    Math.min(1500, Math.max(250, remainingMs)),
    512 * 1024
  );
  if (res.error || res.timedOut || res.exitCode !== 0 || !res.stdout) return [];
  const chunks = res.stdout.split("").slice(1);
  if (!chunks.length) return [];
  const targetSegs = relTarget.split("/");
  const targetIsLockfile = COCHANGE_LOCKFILES.has(
    (targetSegs[targetSegs.length - 1] ?? "").toLowerCase()
  );
  const targetIgnoredDirs = new Set(
    targetSegs.slice(0, -1).map((s) => s.toLowerCase()).filter((s) => DEFAULT_IGNORE_DIRS.has(s))
  );
  const counts = /* @__PURE__ */ new Map();
  for (const chunk of chunks) {
    const seen = /* @__PURE__ */ new Set();
    for (const raw of chunk.split("\n")) {
      const f = raw.replace(/\r$/, "");
      if (!f || f === relTarget || seen.has(f)) continue;
      if (isIgnoredCoChangePath(f, targetIgnoredDirs, targetIsLockfile)) continue;
      seen.add(f);
      counts.set(f, (counts.get(f) ?? 0) + 1);
    }
  }
  const out = [];
  for (const [f, cnt] of [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  )) {
    if (out.length >= 5) break;
    const abs = path12.resolve(cwd, f);
    if (isPathInside(cwd, abs) && await isRegFile(abs)) {
      out.push(`${f} (${cnt}/${chunks.length})`);
    }
  }
  return out;
}
async function runRelatedQuery(params) {
  const { header, pattern, baseCwd, searchRoot, remainingMs, searchText } = params;
  const trimmed = pattern.trim();
  if (!trimmed) throw new Error("Related query 'pattern' must be a non-empty file path");
  const { absPath: targetAbs, displayPath: relTarget } = resolveWorkspacePath(baseCwd, trimmed);
  const stat2 = await fs10.stat(targetAbs).catch(() => null);
  if (!stat2) throw new Error(`Target file does not exist: ${trimmed}`);
  if (!stat2.isFile()) throw new Error(`Target path is a directory, expected a file: ${trimmed}`);
  const [imports, importedBy, tests, coChanges] = await Promise.all([
    findLocalImports(targetAbs, baseCwd),
    findReverseImporters(targetAbs, relTarget, baseCwd, searchRoot, searchText),
    findMatchingTests(relTarget, baseCwd),
    findGitCoChanges(relTarget, baseCwd, remainingMs)
  ]);
  const secs = [
    { label: "Imports:", items: imports },
    { label: "Imported by:", items: importedBy },
    { label: "Tests:", items: tests },
    { label: "Git co-change:", items: coChanges }
  ];
  const render2 = (cb, bb) => {
    const bounded = Number.isFinite(cb) || Number.isFinite(bb);
    const fmt = (cnts2) => {
      const out = [header];
      for (let i = 0; i < secs.length; i++) {
        const s = secs[i];
        if (!s.items.length) {
          out.push(`${s.label} (none)`);
          continue;
        }
        out.push(s.label);
        for (let j = 0; j < cnts2[i]; j++) out.push(`  ${s.items[j]}`);
        if (s.items.length > cnts2[i]) out.push(`  ... (+${s.items.length - cnts2[i]} more)`);
      }
      return out.join("\n");
    };
    const full = fmt(secs.map((s) => s.items.length));
    if (!bounded || full.length <= cb && bLen(full) <= bb) return full;
    const cnts = secs.map(() => 0);
    let best = fmt(cnts);
    if (best.length > cb || bLen(best) > bb) return null;
    for (let moved = true; moved; ) {
      moved = false;
      for (let i = 0; i < secs.length; i++) {
        if (cnts[i] >= secs[i].items.length) continue;
        cnts[i] += 1;
        const cand = fmt(cnts);
        if (cand.length <= cb && bLen(cand) <= bb) {
          best = cand;
          moved = true;
        } else cnts[i] -= 1;
      }
    }
    return best;
  };
  return {
    target: relTarget,
    imports,
    importedBy,
    tests,
    coChanges,
    text: render2(Infinity, Infinity) ?? `${header}
(none)`,
    customFit: render2
  };
}

// src/commands/intel.ts
var MAX_SNIPPET_CHARS = 240;
function formatSearchSnippet(line) {
  const t = line.text;
  return t.length <= MAX_SNIPPET_CHARS ? t : `${sliceSafeChars(t, MAX_SNIPPET_CHARS)}...`;
}
function makeReverseSearchCallback(cwd, walkedFilesCache) {
  return async (needle, searchRoot, maxMatches) => {
    const { absPath, displayPath } = resolveWorkspacePath(cwd, searchRoot);
    const res = await runStructuredSearch({
      cwd,
      targetAbs: absPath,
      targetDisplay: displayPath,
      pattern: needle,
      fixedStrings: true,
      ignoreCase: false,
      maxMatches,
      walkedFilesCache
    });
    return res.files;
  };
}
function recordReadStateForSlice(cwd, absPath, displayPath, buf) {
  try {
    const st = fs11.statSync(absPath);
    const sha256 = crypto5.createHash("sha256").update(buf).digest("hex");
    recordReadState(cwd, absPath, {
      path: displayPath,
      mtimeMs: st.mtimeMs,
      size: st.size,
      sha256,
      isPartialView: false,
      sourceTool: "Read",
      readAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch {
  }
}
async function handleSymbol(args, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set(["-g", "--glob", "-t", "--type", "--limit", "--max-bytes"]);
    const positionals = getPositionalArgs(args, valueFlags);
    const name = positionals[0];
    if (!name) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh symbol <name> [path] [--enclosing] [-i] [-g glob] [-t type] [--limit 40]\n"
      };
    }
    const targetInput = positionals[1] ?? ".";
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(
      ctx.cwd,
      targetInput
    );
    if (!fs11.existsSync(targetAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Search path not found: ${targetDisplay}
`
      };
    }
    const enclosing = hasFlag(args, "--enclosing", "-e");
    const ignoreCase = hasFlag(args, "--ignore-case", "-i");
    const globFilter = extractFlagValue(args, "--glob", "-g");
    const typeFilter = extractFlagValue(args, "--type", "-t");
    const limit = Math.max(1, Number.parseInt(extractFlagValue(args, "--limit") ?? "40", 10) || 40);
    const scanCap = Math.max(SYMBOL_SCAN_CAP, limit);
    const pattern = buildSymbolRegexPattern(name);
    const searchRes = await runStructuredSearch({
      cwd: ctx.cwd,
      targetAbs,
      targetDisplay,
      pattern,
      fixedStrings: false,
      ignoreCase,
      globFilter,
      typeFilter,
      maxMatches: scanCap
    });
    const header = `## Symbol: ${name}${targetDisplay !== "." ? ` (in ${targetDisplay})` : ""}${enclosing ? " [enclosing]" : ""}`;
    const section = enclosing ? await buildEnclosingSection({
      header,
      baseCwd: ctx.cwd,
      files: searchRes.files,
      extractSymbols,
      symbolMode: { symbol: name, caseSensitive: !ignoreCase, maxResults: limit },
      scanTruncated: searchRes.truncated
    }) : buildSymbolSection({
      header,
      files: searchRes.files,
      symbol: name,
      caseSensitive: !ignoreCase,
      maxResults: limit,
      scanTruncated: searchRes.truncated,
      formatSnippet: formatSearchSnippet
    });
    const maxBytesFlag = extractFlagValue(args, "--max-bytes");
    const maxBytes = maxBytesFlag !== void 0 ? Math.max(512, Number.parseInt(maxBytesFlag, 10) || ctx.config.budgets.grepSpillBytes) : ctx.ptcInternal ? 2 * 1024 * 1024 : ctx.config.budgets.grepSpillBytes;
    let text = section.text;
    if (utf8Bytes(text) > maxBytes) {
      if (section.customFit) {
        text = section.customFit(maxBytes, maxBytes) ?? truncateWithByteNotice(text, maxBytes);
      } else if (!ctx.ptcInternal) {
        const spilled = spillOutputToArtifact(ctx.cwd, "symbol", text, 2048);
        return {
          exitCode: EXIT_CODES.OK,
          stdout: spilled.output + "\n",
          data: {
            symbol: name,
            enclosing,
            totalMatches: searchRes.totalMatches,
            truncated: searchRes.truncated,
            spilledPath: spilled.displayPath
          }
        };
      }
    }
    const data = {
      symbol: name,
      path: targetDisplay,
      enclosing,
      totalMatches: searchRes.totalMatches,
      truncated: searchRes.truncated,
      fileCount: searchRes.files.length,
      text
    };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: text + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}
async function handleRelated(args, ctx) {
  try {
    const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set(["--path", "-p"]));
    const filePath = positionals[0];
    if (!filePath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh related <filePath> [--path <searchRoot>]\n"
      };
    }
    const searchRootInput = extractFlagValue(args, "--path", "-p") ?? ".";
    const { displayPath: searchRootDisplay } = resolveWorkspacePath(ctx.cwd, searchRootInput);
    const header = `## Related: ${filePath}`;
    const res = await runRelatedQuery({
      header,
      pattern: filePath,
      baseCwd: ctx.cwd,
      searchRoot: searchRootDisplay,
      remainingMs: 2e3,
      searchText: makeReverseSearchCallback(ctx.cwd)
    });
    const data = {
      target: res.target,
      imports: res.imports,
      importedBy: res.importedBy,
      tests: res.tests,
      coChanges: res.coChanges
    };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: res.text + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}
function splitSymbolShorthandSpec(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const sepIdx = trimmed.indexOf("::");
  let splitAt = -1;
  let sepLen = 0;
  if (sepIdx !== -1) {
    const hashBeforeSep = trimmed.lastIndexOf("#", sepIdx - 1);
    const lastSlashBeforeSep = Math.max(
      trimmed.lastIndexOf("/", sepIdx - 1),
      trimmed.lastIndexOf("\\", sepIdx - 1)
    );
    if (hashBeforeSep >= 0 && hashBeforeSep > lastSlashBeforeSep) {
      const between = trimmed.slice(hashBeforeSep + 1, sepIdx).trim();
      const baseBeforeHash = trimmed.slice(lastSlashBeforeSep + 1, hashBeforeSep);
      const betweenStartsLikeIdent = /^[A-Za-z_$]/.test(between);
      const betweenHasDot = between.includes(".");
      const baseHasDot = baseBeforeHash.includes(".");
      if (betweenStartsLikeIdent && (!betweenHasDot || baseHasDot)) {
        splitAt = hashBeforeSep;
        sepLen = 1;
      } else {
        splitAt = sepIdx;
        sepLen = 2;
      }
    } else {
      splitAt = sepIdx;
      sepLen = 2;
    }
  } else {
    const hashIdx = trimmed.lastIndexOf("#");
    if (hashIdx >= 0) {
      splitAt = hashIdx;
      sepLen = 1;
    }
  }
  if (splitAt <= 0) return null;
  const filePath = trimmed.slice(0, splitAt).trim();
  if (!filePath) return null;
  return {
    filePath,
    namesPart: trimmed.slice(splitAt + sepLen)
  };
}
function parseRangeShorthand(raw) {
  const trimmed = raw.trim();
  const match = /^(.+):(\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*)$/.exec(trimmed);
  if (!match || !match[1].trim()) {
    throw new Error(
      `Invalid range spec "${raw}". Expected "path:start-end" or "path:start1-end1,start2-end2".`
    );
  }
  const filePath = match[1].trim();
  const ranges = match[2].split(",").map((part) => {
    const seg = part.trim();
    const dash = seg.indexOf("-");
    if (dash === -1) {
      const n = Number(seg);
      return [n, n];
    }
    return [Number(seg.slice(0, dash)), Number(seg.slice(dash + 1))];
  });
  return { path: filePath, ranges };
}
function normalizeContainerName(kind, rawName) {
  let name = rawName.trim();
  if (kind === "impl") {
    if (name.startsWith("<")) {
      let angle = 0;
      for (let k = 0; k < name.length; k++) {
        if (name[k] === "<") angle++;
        else if (name[k] === ">") {
          angle--;
          if (angle === 0) {
            name = name.slice(k + 1).trim();
            break;
          }
        }
      }
    }
    name = name.replace(/\s+where\b[\s\S]*$/, "").trim();
    const forMatch = /\s+for\s+([\s\S]+)$/.exec(name);
    if (forMatch?.[1]) {
      name = forMatch[1].trim();
    }
    name = name.replace(/^(?:&(?:\s*'[A-Za-z_]\w*)?(?:\s+mut\b)?\s*)+/, "").trim();
  }
  const ltIdx = name.indexOf("<");
  if (ltIdx > 0) {
    name = name.slice(0, ltIdx).trim();
  }
  return name;
}
var normalizeQualifiedSep = (name) => name.replace(/::/g, ".");
var CONTAINER_SYMBOL_KINDS = /* @__PURE__ */ new Set([
  "class",
  "interface",
  "struct",
  "impl",
  "trait",
  "mod",
  "namespace",
  "module"
]);
function parseSymbolRequestItem(item) {
  if (typeof item !== "string") {
    if (!item || typeof item.path !== "string" || !Array.isArray(item.names)) {
      throw new Error('Symbol request must be "path::sym1,Cls.m" or { path, names: [...] }.');
    }
    return { path: item.path, names: item.names.map(String).filter(Boolean) };
  }
  const split = splitSymbolShorthandSpec(item);
  if (!split) {
    throw new Error(`Invalid symbol shorthand "${item}". Expected "path::sym1,Cls.m" or "path#sym".`);
  }
  const names = split.namesPart.split(",").map((s) => s.trim()).filter(Boolean);
  if (names.length === 0) {
    throw new Error(`No symbol names found in "${item}".`);
  }
  return { path: split.filePath, names };
}
async function handleSlices(args, ctx) {
  try {
    const outlines = [];
    const rangeReqs = [];
    const symbolReqs = [];
    let outlineMode = (extractFlagValue(args, "--mode", "-m") ?? "outline").toLowerCase() === "skeleton" ? "skeleton" : "outline";
    let maxBytes = Number.parseInt(
      extractFlagValue(args, "--max-bytes") ?? String(ctx.ptcInternal ? 512 * 1024 : 16e3),
      10
    );
    const hasJsonInput = hasFlag(args, "--stdin") || extractFlagValue(args, "--args-file") !== void 0;
    if (hasJsonInput) {
      const payload = loadJsonPayload(args, ctx, { fallbackToPipedStdin: false });
      if (Array.isArray(payload.outlines)) {
        outlines.push(...payload.outlines.map(String).filter(Boolean));
      }
      if (Array.isArray(payload.symbols)) {
        for (const s of payload.symbols) symbolReqs.push(parseSymbolRequestItem(s));
      }
      const rawRanges = [
        ...Array.isArray(payload.slices) ? payload.slices : [],
        ...Array.isArray(payload.ranges) ? payload.ranges : [],
        ...Array.isArray(payload.lineRanges) ? payload.lineRanges : []
      ];
      for (const r of rawRanges) {
        if (typeof r === "string") rangeReqs.push(parseRangeShorthand(r));
        else if (r && typeof r.path === "string" && Array.isArray(r.ranges)) {
          rangeReqs.push({ path: r.path, ranges: r.ranges });
        }
      }
      if (payload.mode === "skeleton" || payload.mode === "outline") {
        outlineMode = payload.mode;
      }
      if (typeof payload.maxBytes === "number" && payload.maxBytes > 0) {
        maxBytes = Math.trunc(payload.maxBytes);
      }
    }
    for (const raw of extractAllFlagValues(args, "--outlines")) {
      for (const p of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
        outlines.push(p);
      }
    }
    for (const raw of extractAllFlagValues(args, "--symbols")) {
      for (const part of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
        symbolReqs.push(parseSymbolRequestItem(part));
      }
    }
    for (const raw of extractAllFlagValues(args, "--ranges")) {
      for (const part of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
        rangeReqs.push(parseRangeShorthand(part));
      }
    }
    if (outlines.length === 0 && rangeReqs.length === 0 && symbolReqs.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Usage: gwh slices [--outlines a.ts,b.ts] [--symbols "a.ts::foo,Cls.m"] [--ranges "a.ts:10-40"] [--mode outline|skeleton] [--args-file <json>|--stdin]\n'
      };
    }
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) maxBytes = 16e3;
    const fileCache = /* @__PURE__ */ new Map();
    const loadCachedFile = (rawPath) => {
      const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, rawPath);
      const cached = fileCache.get(absPath);
      if (cached) return { absPath, ...cached };
      if (!fs11.existsSync(absPath)) {
        throw new Error(`File not found: ${displayPath}`);
      }
      const buf = fs11.readFileSync(absPath);
      const decoded = decodeTextBuffer(buf, displayPath);
      const lines = decoded.text.split("\n");
      const entry = { buf, lines, displayPath };
      fileCache.set(absPath, entry);
      return { absPath, ...entry };
    };
    const sectionEntries = [];
    const readStateUpdated = [];
    for (const rawPath of outlines) {
      try {
        const { absPath, displayPath, lines } = loadCachedFile(rawPath);
        const symbols = extractSymbolsFromLines(absPath, lines);
        const sec = outlineMode === "skeleton" ? buildSkeletonSection(displayPath, absPath, lines, symbols) : formatStandardOutlineSection(displayPath, lines, symbols);
        sectionEntries.push(sec);
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## ${outlineMode === "skeleton" ? "Skeleton" : "Outline"}: ${rawPath}
ERROR: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    }
    for (const req of rangeReqs) {
      try {
        const { absPath, displayPath, buf, lines } = loadCachedFile(req.path);
        const totalLines = lines.length;
        const blocks = [];
        let readValidRange = false;
        for (const range of req.ranges) {
          const rawStart = Math.trunc(Number(range[0]));
          const rawEnd = Math.trunc(Number(range[1]));
          if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
            blocks.push(`ERROR: invalid range [${String(range[0])}, ${String(range[1])}]`);
            continue;
          }
          const start = Math.max(1, rawStart);
          const end = Math.min(totalLines, rawEnd);
          if (start > totalLines) {
            blocks.push(`--- L${rawStart}-L${rawEnd} (out of bounds; file has ${totalLines} lines) ---`);
            continue;
          }
          if (end < start) {
            blocks.push(`ERROR: startLine (${rawStart}) > endLine (${rawEnd})`);
            continue;
          }
          readValidRange = true;
          const width = String(end).length;
          const snippet = [`--- L${start}-L${end} (of ${totalLines}) ---`];
          for (let ln = start; ln <= end; ln++) {
            const num = String(ln).padStart(width, " ");
            snippet.push(`${num}: ${lines[ln - 1] ?? ""}`);
          }
          blocks.push(snippet.join("\n"));
        }
        if (readValidRange) {
          recordReadStateForSlice(ctx.cwd, absPath, displayPath, buf);
          readStateUpdated.push(displayPath);
        }
        sectionEntries.push({
          kind: "static",
          fullText: `## Slice: ${displayPath} (${totalLines} lines)
${blocks.join("\n")}`
        });
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## Slice: ${req.path}
ERROR: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    }
    for (const req of symbolReqs) {
      try {
        const { absPath, displayPath, buf, lines } = loadCachedFile(req.path);
        const totalLines = lines.length;
        const allSymbols = extractSymbolsFromLines(absPath, lines);
        const qualified = [];
        const containerStack = [];
        for (const sym of allSymbols) {
          while (containerStack.length > 0 && (containerStack[containerStack.length - 1].endLine < sym.startLine || containerStack[containerStack.length - 1].depth >= sym.depth)) {
            containerStack.pop();
          }
          const immediateParent = containerStack.length > 0 ? containerStack[containerStack.length - 1].name : "";
          const fullChain = containerStack.map((c) => c.name).join(".");
          const alreadyPrefixed = immediateParent.length > 0 && (sym.name.startsWith(`${immediateParent}.`) || sym.name.startsWith(`${immediateParent}::`));
          const qualifiedName = alreadyPrefixed ? sym.name : fullChain ? `${fullChain}.${sym.name}` : sym.name;
          const immediateName = alreadyPrefixed ? sym.name : immediateParent ? `${immediateParent}.${sym.name}` : sym.name;
          qualified.push({
            sym,
            qualifiedName,
            immediateName,
            qualifiedNorm: normalizeQualifiedSep(qualifiedName),
            immediateNorm: normalizeQualifiedSep(immediateName),
            rawNorm: normalizeQualifiedSep(sym.name)
          });
          if (CONTAINER_SYMBOL_KINDS.has(sym.kind)) {
            const containerName = normalizeContainerName(sym.kind, sym.name);
            if (containerName) {
              containerStack.push({
                name: containerName,
                endLine: sym.endLine,
                depth: sym.depth
              });
            }
          }
        }
        const blocks = [];
        let foundAnySymbol = false;
        for (const rawQuery of req.names) {
          const q = rawQuery.trim();
          const qNorm = normalizeQualifiedSep(q);
          const qLower = q.toLowerCase();
          const qNormLower = qNorm.toLowerCase();
          let hits = qualified.filter(
            (item) => item.qualifiedName === q || item.immediateName === q || item.sym.name === q || item.qualifiedNorm === qNorm || item.immediateNorm === qNorm || item.rawNorm === qNorm
          );
          if (hits.length === 0) {
            hits = qualified.filter(
              (item) => item.qualifiedName.toLowerCase() === qLower || item.immediateName.toLowerCase() === qLower || item.sym.name.toLowerCase() === qLower || item.qualifiedNorm.toLowerCase() === qNormLower || item.immediateNorm.toLowerCase() === qNormLower || item.rawNorm.toLowerCase() === qNormLower
            );
          }
          if (hits.length === 0) {
            hits = qualified.filter(
              (item) => item.sym.detail && item.sym.detail.toLowerCase().includes(qLower)
            );
          }
          if (hits.length === 0) {
            const sample = qualified.slice(0, 12).map((x) => `${x.qualifiedName}(L${x.sym.startLine})`).join(", ");
            blocks.push(
              `--- Symbol '${q}' NOT FOUND ---
Available symbols: ${sample || "(none)"}`
            );
            continue;
          }
          foundAnySymbol = true;
          const shownHits = hits.slice(0, 3);
          for (const hit of shownHits) {
            const start = Math.max(1, hit.sym.startLine);
            const end = Math.min(totalLines, hit.sym.endLine);
            const width = String(end).length;
            const detailTag = hit.sym.detail ? ` ${hit.sym.detail}` : "";
            const snippet = [
              `--- [${hit.sym.kind}] ${hit.qualifiedName}${detailTag} L${start}-L${end} (of ${totalLines}) ---`
            ];
            for (let ln = start; ln <= end; ln++) {
              const num = String(ln).padStart(width, " ");
              snippet.push(`${num}: ${lines[ln - 1] ?? ""}`);
            }
            blocks.push(snippet.join("\n"));
          }
          if (hits.length > shownHits.length) {
            blocks.push(`... (+${hits.length - shownHits.length} more matches for '${q}')`);
          }
        }
        if (foundAnySymbol) {
          recordReadStateForSlice(ctx.cwd, absPath, displayPath, buf);
          readStateUpdated.push(displayPath);
        }
        sectionEntries.push({
          kind: "static",
          fullText: `## Symbols: ${displayPath} (${totalLines} lines)
${blocks.join("\n")}`
        });
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## Symbols: ${req.path}
ERROR: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    }
    const separator = "\n\n";
    const sepBytes = utf8Bytes(separator) * Math.max(0, sectionEntries.length - 1);
    const charSizes = sectionEntries.map((s) => s.fullText.length);
    const byteSizes = sectionEntries.map((s) => utf8Bytes(s.fullText));
    const totalBytes = byteSizes.reduce((sum, n) => sum + n, 0) + sepBytes;
    let rendered;
    if (totalBytes <= maxBytes) {
      rendered = sectionEntries.map((s) => s.fullText).join(separator);
    } else {
      const availBytes = Math.max(256, maxBytes - sepBytes);
      const availChars = Math.max(256, maxBytes - separator.length * (sectionEntries.length - 1));
      const charBudgets = computeWaterFillBudgets(charSizes, availChars);
      const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);
      const packed = sectionEntries.map((entry, idx) => {
        const exceeds = charSizes[idx] > charBudgets[idx] || byteSizes[idx] > byteBudgets[idx];
        if (entry.kind === "outline" && exceeds) {
          return packOutlineToBudget(entry.header, entry.symbols, charBudgets[idx], byteBudgets[idx]).text;
        }
        if (entry.kind === "skeleton" && exceeds) {
          return packSkeletonToBudget(entry.header, entry.blocks, charBudgets[idx], byteBudgets[idx]).text;
        }
        return entry.fullText;
      });
      rendered = fitSectionsToByteBudget(packed, maxBytes, maxBytes, separator);
    }
    const data = {
      sections: sectionEntries.map((s) => s.fullText),
      readStateUpdated: [...new Set(readStateUpdated)],
      text: rendered
    };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: rendered + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}
var READONLY_GIT_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "log",
  "status",
  "diff",
  "show",
  "blame",
  "branch",
  "rev-parse",
  "ls-files",
  "shortlog",
  "describe",
  "tag"
]);
function splitSimpleArgs(raw) {
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
async function executeHeterogeneousQuery(q, index, cwd, getWalkedFiles) {
  const type = q.type ?? "text";
  const pattern = (q.pattern ?? q.query ?? "").trim();
  const relPath = q.path ?? ".";
  const maxResults = Math.max(1, Math.min(200, Math.trunc(q.maxResults ?? 40)));
  const ignoreCase = q.ignoreCase !== void 0 ? Boolean(q.ignoreCase) : q.caseSensitive === false;
  const header = `### [${index + 1}] ${type}: ${pattern || "(default)"}${relPath !== "." ? ` (in ${relPath})` : ""}`;
  try {
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(cwd, relPath);
    if (type === "related") {
      if (!pattern) return { text: `${header}
ERROR: 'pattern' (file path) is required` };
      const res = await runRelatedQuery({
        header,
        pattern,
        baseCwd: cwd,
        searchRoot: targetDisplay,
        remainingMs: 2e3,
        searchText: makeReverseSearchCallback(cwd, getWalkedFiles())
      });
      return res;
    }
    if (type === "glob") {
      const globPat = pattern || "**/*";
      const files = getWalkedFiles().filter((f) => {
        if (targetDisplay !== ".") {
          if (f.relPosix !== targetDisplay && !f.relPosix.startsWith(targetDisplay + "/")) {
            return false;
          }
        }
        const relFromRoot = targetDisplay === "." ? f.relPosix : f.relPosix.startsWith(targetDisplay + "/") ? f.relPosix.slice(targetDisplay.length + 1) : f.relPosix;
        return matchesGlob(relFromRoot, globPat) || matchesGlob(f.relPosix, globPat);
      });
      files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPosix.localeCompare(b.relPosix));
      if (files.length === 0) return { text: `${header}
(no files matched)` };
      const shown = files.slice(0, maxResults).map((f) => f.relPosix);
      const extra = files.length > shown.length ? `
... (+${files.length - shown.length} more)` : "";
      return { text: `${header}
${shown.join("\n")}${extra}` };
    }
    if (type === "fuzzy") {
      if (!pattern) return { text: `${header}
ERROR: 'pattern' is required for fuzzy query` };
      const all = getWalkedFiles().filter(
        (f) => targetDisplay === "." || f.relPosix === targetDisplay || f.relPosix.startsWith(targetDisplay + "/")
      ).map((f) => f.relPosix);
      const ranked = rankFuzzyPaths(pattern, all, maxResults);
      if (ranked.matches.length === 0) return { text: `${header}
(no fuzzy matches)` };
      const lines = ranked.matches.map((m) => m.path);
      const extra = ranked.totalMatched > ranked.matches.length ? `
... (+${ranked.totalMatched - ranked.matches.length} more)` : "";
      return { text: `${header}
${lines.join("\n")}${extra}` };
    }
    if (type === "git") {
      const gitTokens = Array.isArray(q.gitArgs) ? q.gitArgs.map(String) : pattern ? splitSimpleArgs(pattern) : ["status", "-s"];
      const sub = gitTokens[0] ?? "";
      if (!READONLY_GIT_SUBCOMMANDS.has(sub)) {
        return {
          text: `${header}
ERROR: Read-only git subcommands only (${[...READONLY_GIT_SUBCOMMANDS].join(", ")})`
        };
      }
      const res = await execGitNonInteractiveAsync(
        ["--no-optional-locks", "-c", "core.quotePath=false", "--no-pager", ...gitTokens],
        cwd,
        3e3,
        256 * 1024
      );
      if (res.error) return { text: `${header}
ERROR: ${res.error}` };
      if (res.timedOut) return { text: `${header}
ERROR: git timed out` };
      if (res.exitCode !== 0) {
        return { text: `${header}
ERROR: ${(res.stderr || "git failed").trim()}` };
      }
      const out = res.stdout.trimEnd();
      return { text: `${header}
${out || "(empty)"}` };
    }
    if (!pattern) return { text: `${header}
ERROR: 'pattern' is required` };
    if (!fs11.existsSync(targetAbs)) {
      return { text: `${header}
ERROR: Path not found: ${targetDisplay}` };
    }
    const fileType = q.fileType ?? q.typeFilter;
    const isSymbol = type === "symbol";
    const effectivePattern = isSymbol ? buildSymbolRegexPattern(pattern) : pattern;
    const scanCap = isSymbol ? Math.max(SYMBOL_SCAN_CAP, maxResults) : Math.max(maxResults, 60);
    const searchRes = await runStructuredSearch({
      cwd,
      targetAbs,
      targetDisplay,
      pattern: effectivePattern,
      fixedStrings: type === "text",
      ignoreCase,
      globFilter: q.glob,
      typeFilter: fileType,
      contextLines: q.enclosing ? 0 : q.contextLines ?? 0,
      maxMatches: scanCap
    });
    if (isSymbol) {
      if (q.enclosing) {
        return await buildEnclosingSection({
          header,
          baseCwd: cwd,
          files: searchRes.files,
          extractSymbols,
          symbolMode: { symbol: pattern, caseSensitive: !ignoreCase, maxResults },
          scanTruncated: searchRes.truncated
        });
      }
      return buildSymbolSection({
        header,
        files: searchRes.files,
        symbol: pattern,
        caseSensitive: !ignoreCase,
        maxResults,
        scanTruncated: searchRes.truncated,
        formatSnippet: formatSearchSnippet
      });
    }
    if (q.enclosing) {
      return await buildEnclosingSection({
        header,
        baseCwd: cwd,
        files: searchRes.files,
        extractSymbols,
        scanTruncated: searchRes.truncated
      });
    }
    if (searchRes.files.length === 0) {
      return { text: `${header}
(no matches)` };
    }
    const outMode = q.outputMode ?? "content";
    if (outMode === "files") {
      const shown = searchRes.files.slice(0, maxResults).map((f) => f.file);
      const extra = searchRes.files.length > shown.length ? `
... (+${searchRes.files.length - shown.length} more files)` : "";
      return { text: `${header}
${shown.join("\n")}${extra}` };
    }
    if (outMode === "count") {
      const lines = searchRes.files.slice(0, maxResults).map((f) => {
        const cnt = f.lines.filter((l) => l.isMatch).length;
        return `${f.file}: ${cnt}`;
      });
      return { text: `${header}
${lines.join("\n")}` };
    }
    const linesOut = [header];
    let emittedMatches = 0;
    let omittedMatches = 0;
    for (const fm of searchRes.files) {
      let fileHeaderEmitted = false;
      for (const l of fm.lines) {
        if (l.isMatch) {
          if (emittedMatches >= maxResults) {
            omittedMatches += 1;
            continue;
          }
          emittedMatches += 1;
        } else if (emittedMatches >= maxResults) {
          continue;
        }
        if (!fileHeaderEmitted) {
          linesOut.push(fm.file);
          fileHeaderEmitted = true;
        }
        const marker = l.isMatch ? ":" : "-";
        linesOut.push(`  ${l.lineNumber}${marker} ${formatSearchSnippet(l)}`);
      }
    }
    if (omittedMatches > 0 || searchRes.truncated) {
      linesOut.push(
        `... (+${omittedMatches}${searchRes.truncated ? "+" : ""} more matches omitted)`
      );
    }
    return { text: linesOut.join("\n") };
  } catch (err) {
    return { text: `${header}
ERROR: ${err instanceof Error ? err.message : String(err)}` };
  }
}
async function handleBatchSearch(args, ctx) {
  try {
    const raw = loadJsonPayload(args, ctx, { fallbackToPipedStdin: true });
    const queries = Array.isArray(raw) ? raw : raw.queries;
    if (!Array.isArray(queries) || queries.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Error: `gwh search` expects a non-empty JSON array (or `{ "queries": [...] }`) of up to 20 queries.\n'
      };
    }
    if (queries.length > 20) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: Too many queries (${queries.length}); maximum is 20 per call.
`
      };
    }
    let walkedCache;
    const getWalkedFiles = () => {
      if (!walkedCache) {
        walkedCache = walkWorkspaceFiles(ctx.cwd, ctx.cwd, { skipReference: true });
      }
      return walkedCache;
    };
    const sections = await Promise.all(
      queries.map((q, idx) => executeHeterogeneousQuery(q, idx, ctx.cwd, getWalkedFiles))
    );
    const maxBytesFlag = extractFlagValue(args, "--max-bytes");
    const payloadMaxBytes = !Array.isArray(raw) ? raw.maxBytes : void 0;
    const defaultBudget = ctx.ptcInternal ? 2 * 1024 * 1024 : ctx.config.budgets.grepSpillBytes;
    const maxBytes = maxBytesFlag !== void 0 ? Math.max(512, Number.parseInt(maxBytesFlag, 10) || defaultBudget) : typeof payloadMaxBytes === "number" && payloadMaxBytes > 0 ? Math.trunc(payloadMaxBytes) : defaultBudget;
    const separator = "\n\n";
    const rawJoined = sections.map((s) => s.text).join(separator);
    let fitted = rawJoined;
    if (utf8Bytes(rawJoined) > maxBytes) {
      const sepBytes = utf8Bytes(separator) * Math.max(0, sections.length - 1);
      const byteBudgets = computeWaterFillBudgets(
        sections.map((s) => utf8Bytes(s.text)),
        Math.max(256, maxBytes - sepBytes)
      );
      const fittedParts = sections.map((sec, idx) => {
        const b = byteBudgets[idx] ?? 0;
        if (utf8Bytes(sec.text) <= b) return sec.text;
        if (sec.customFit) {
          const custom = sec.customFit(b, b);
          if (custom !== null) return custom;
        }
        return truncateWithByteNotice(sec.text, b);
      });
      fitted = fitSectionsToByteBudget(fittedParts, maxBytes, maxBytes, separator);
    }
    if (!ctx.ptcInternal && utf8Bytes(rawJoined) > ctx.config.budgets.grepSpillBytes && maxBytes > ctx.config.budgets.grepSpillBytes) {
      const spilled = spillOutputToArtifact(ctx.cwd, "search", rawJoined, 2048);
      return {
        exitCode: EXIT_CODES.OK,
        stdout: spilled.output + "\n",
        data: { queryCount: queries.length, spilledPath: spilled.displayPath }
      };
    }
    const data = {
      queryCount: queries.length,
      results: sections.map((s) => s.text),
      text: fitted
    };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: fitted + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}
var ENTRYPOINT_PRIORITY_NAMES = /* @__PURE__ */ new Set([
  "index.ts",
  "index.tsx",
  "index.js",
  "index.mjs",
  "main.ts",
  "main.py",
  "main.go",
  "main.rs",
  "mod.rs",
  "lib.rs",
  "__init__.py",
  "types.ts",
  "contract.ts",
  "contract.md",
  "readme.md"
]);
function readSkeletonOrOutlineForPack(absPath, displayPath) {
  try {
    const st = fs11.statSync(absPath);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
    const buf = fs11.readFileSync(absPath);
    if (isBinaryBuffer(buf)) return null;
    const decoded = decodeTextBuffer(buf, displayPath);
    const lines = decoded.text.split("\n");
    const symbols = extractSymbolsFromLines(absPath, lines);
    return buildSkeletonSection(displayPath, absPath, lines, symbols);
  } catch {
    return null;
  }
}
async function handlePack(args, ctx) {
  try {
    const valueFlags = /* @__PURE__ */ new Set(["--budget", "-b"]);
    const positionals = getPositionalArgs(args, valueFlags);
    const targetInput = positionals[0];
    if (!targetInput) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh pack <file|dir> [--budget 16000] [--deps] [--no-deps]\n"
      };
    }
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(
      ctx.cwd,
      targetInput
    );
    if (!fs11.existsSync(targetAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Target not found: ${targetDisplay}
`
      };
    }
    const budgetRaw = Number.parseInt(
      extractFlagValue(args, "--budget", "-b") ?? String(ctx.ptcInternal ? 64e3 : 16e3),
      10
    );
    const budgetBytes = Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : 16e3;
    const explicitDeps = hasFlag(args, "--deps");
    const noDeps = hasFlag(args, "--no-deps");
    const st = fs11.statSync(targetAbs);
    const sections = [];
    const walkedAll = walkWorkspaceFiles(ctx.cwd, ctx.cwd, { skipReference: true });
    const searchCb = makeReverseSearchCallback(ctx.cwd, walkedAll);
    if (st.isFile()) {
      const includeDeps = !noDeps;
      const [localImports, reverseImporters2, tests] = await Promise.all([
        findLocalImports(targetAbs, ctx.cwd),
        findReverseImporters(targetAbs, targetDisplay, ctx.cwd, ".", searchCb),
        findMatchingTests(targetDisplay, ctx.cwd)
      ]);
      const metaLines = [
        `# Context Pack: ${targetDisplay}`,
        `Direct local imports (${localImports.length}): ${localImports.join(", ") || "none"}`,
        `Reverse importers (${reverseImporters2.length}): ${reverseImporters2.slice(0, 15).join(", ") || "none"}${reverseImporters2.length > 15 ? ` (+${reverseImporters2.length - 15} more)` : ""}`,
        `Matching tests (${tests.length}): ${tests.join(", ") || "none"}`
      ];
      sections.push({ kind: "static", fullText: metaLines.join("\n") });
      const targetSec = readSkeletonOrOutlineForPack(targetAbs, targetDisplay);
      if (targetSec) sections.push(targetSec);
      if (includeDeps && localImports.length > 0) {
        const depCap = explicitDeps ? 12 : 8;
        for (const depRel of localImports.slice(0, depCap)) {
          const { absPath: depAbs } = resolveWorkspacePath(ctx.cwd, depRel);
          const depSec = readSkeletonOrOutlineForPack(depAbs, depRel);
          if (depSec) {
            if (depSec.kind === "skeleton") {
              sections.push({
                ...depSec,
                header: depSec.header.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
                fullText: depSec.fullText.replace(/^## Skeleton:/, "## Dependency Skeleton:")
              });
            } else if (depSec.kind === "outline") {
              sections.push({
                ...depSec,
                header: depSec.header.replace(/^## Outline:/, "## Dependency Outline:"),
                fullText: depSec.fullText.replace(/^## Outline:/, "## Dependency Outline:")
              });
            } else {
              sections.push(depSec);
            }
          }
        }
      }
      const rendered2 = packSectionsToByteBudget(sections, budgetBytes);
      const data2 = {
        kind: "file",
        target: targetDisplay,
        imports: localImports,
        importedBy: reverseImporters2,
        tests,
        budgetBytes,
        actualBytes: utf8Bytes(rendered2),
        text: rendered2
      };
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data2, null, 2) + "\n", data: data2 };
      }
      return { exitCode: EXIT_CODES.OK, stdout: rendered2 + "\n", data: data2 };
    }
    const dirFiles = walkWorkspaceFiles(ctx.cwd, targetAbs, { skipReference: true });
    dirFiles.sort((a, b) => {
      const aPrio = ENTRYPOINT_PRIORITY_NAMES.has(path13.posix.basename(a.relPosix).toLowerCase()) ? 0 : 1;
      const bPrio = ENTRYPOINT_PRIORITY_NAMES.has(path13.posix.basename(b.relPosix).toLowerCase()) ? 0 : 1;
      return aPrio - bPrio || a.relPosix.localeCompare(b.relPosix);
    });
    const dirFileSet = new Set(dirFiles.map((f) => f.relPosix));
    const maxDirFiles = 20;
    const chosenFiles = dirFiles.slice(0, maxDirFiles);
    const externalDepsSet = /* @__PURE__ */ new Set();
    const reverseImportersSet = /* @__PURE__ */ new Set();
    if (explicitDeps || !noDeps) {
      await Promise.all(
        chosenFiles.slice(0, 12).map(async (f) => {
          const imps = await findLocalImports(f.absPath, ctx.cwd);
          for (const imp of imps) {
            if (!dirFileSet.has(imp)) externalDepsSet.add(imp);
          }
        })
      );
      await Promise.all(
        chosenFiles.slice(0, 6).map(async (f) => {
          const revs = await findReverseImporters(f.absPath, f.relPosix, ctx.cwd, ".", searchCb);
          for (const r of revs) {
            if (!dirFileSet.has(r)) reverseImportersSet.add(r);
          }
        })
      );
    }
    const externalDeps = [...externalDepsSet].sort();
    const reverseImporters = [...reverseImportersSet].sort();
    const headerLines = [
      `# Context Pack: ${targetDisplay}/ (${dirFiles.length} file${dirFiles.length === 1 ? "" : "s"})`,
      `Files: ${dirFiles.slice(0, 25).map((f) => f.relPosix).join(", ")}${dirFiles.length > 25 ? ` (+${dirFiles.length - 25} more)` : ""}`,
      `External local dependencies (${externalDeps.length}): ${externalDeps.slice(0, 15).join(", ") || "none"}`,
      `External reverse importers (${reverseImporters.length}): ${reverseImporters.slice(0, 15).join(", ") || "none"}`
    ];
    sections.push({ kind: "static", fullText: headerLines.join("\n") });
    for (const f of chosenFiles) {
      const sec = readSkeletonOrOutlineForPack(f.absPath, f.relPosix);
      if (sec) sections.push(sec);
    }
    if (explicitDeps && externalDeps.length > 0) {
      for (const depRel of externalDeps.slice(0, 6)) {
        const { absPath: depAbs } = resolveWorkspacePath(ctx.cwd, depRel);
        const depSec = readSkeletonOrOutlineForPack(depAbs, depRel);
        if (depSec) {
          sections.push(
            depSec.kind === "skeleton" ? {
              ...depSec,
              header: depSec.header.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
              fullText: depSec.fullText.replace(/^## Skeleton:/, "## Dependency Skeleton:")
            } : depSec
          );
        }
      }
    }
    const rendered = packSectionsToByteBudget(sections, budgetBytes);
    const data = {
      kind: "directory",
      target: targetDisplay,
      fileCount: dirFiles.length,
      files: chosenFiles.map((f) => f.relPosix),
      externalDeps,
      reverseImporters,
      budgetBytes,
      actualBytes: utf8Bytes(rendered),
      text: rendered
    };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: rendered + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}
function packSectionsToByteBudget(sections, maxBytes) {
  const separator = "\n\n";
  const raw = sections.map((s) => s.fullText).join(separator);
  if (utf8Bytes(raw) <= maxBytes) return raw;
  const sepBytes = utf8Bytes(separator) * Math.max(0, sections.length - 1);
  const availBytes = Math.max(256, maxBytes - sepBytes);
  const charSizes = sections.map((s) => s.fullText.length);
  const byteSizes = sections.map((s) => utf8Bytes(s.fullText));
  const charBudgets = computeWaterFillBudgets(charSizes, availBytes);
  const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);
  const fitted = sections.map((entry, idx) => {
    const exceeds = charSizes[idx] > charBudgets[idx] || byteSizes[idx] > byteBudgets[idx];
    if (entry.kind === "outline" && exceeds) {
      return packOutlineToBudget(entry.header, entry.symbols, charBudgets[idx], byteBudgets[idx]).text;
    }
    if (entry.kind === "skeleton" && exceeds) {
      return packSkeletonToBudget(entry.header, entry.blocks, charBudgets[idx], byteBudgets[idx]).text;
    }
    return entry.fullText;
  });
  return fitSectionsToByteBudget(fitted, maxBytes, maxBytes, separator);
}
var intelCommands = {
  symbol: handleSymbol,
  related: handleRelated,
  slices: handleSlices,
  search: handleBatchSearch,
  batch_search: handleBatchSearch,
  pack: handlePack
};

// src/commands/jobs.ts
import fs12 from "node:fs";
var MAX_JOB_WAIT_MS = 3e4;
var DEFAULT_JOB_LOG_LIMIT_BYTES = 16384;
var MAX_JOB_LOG_LIMIT_BYTES = 16e4;
var TASK_STOP_LOOKUP_FAILURE_GUIDANCE = "This lookup failure does not mean the task has completed or stopped; use the full job_id returned when the task started (or check `gwh job list`) to stop it.";
function waitMs2(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
function readLogSlice(logAbs, offset, limitBytes) {
  if (!fs12.existsSync(logAbs)) {
    return { text: "", bytesRead: 0, fileSize: 0, nextOffset: offset, truncated: false };
  }
  const st = fs12.statSync(logAbs);
  const fileSize = st.size;
  const safeOffset = Math.max(0, Math.min(offset, fileSize));
  const available = fileSize - safeOffset;
  if (available <= 0) {
    return { text: "", bytesRead: 0, fileSize, nextOffset: safeOffset, truncated: false };
  }
  const toRead = Math.min(available, limitBytes);
  const buf = Buffer.alloc(toRead);
  const fd = fs12.openSync(logAbs, "r");
  try {
    fs12.readSync(fd, buf, 0, toRead, safeOffset);
  } finally {
    fs12.closeSync(fd);
  }
  return {
    text: decodeExecutionOutputBuffer(buf).replace(/\r\n/g, "\n"),
    bytesRead: toRead,
    fileSize,
    nextOffset: safeOffset + toRead,
    truncated: available > toRead
  };
}
function formatElapsed(startedAt, endedAt) {
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  const ms = Math.max(0, end - start);
  if (ms < 1e3) return `${ms}ms`;
  return `${(ms / 1e3).toFixed(1)}s`;
}
async function handleJob(args, ctx) {
  const positionals = getPositionalArgs(
    args,
    /* @__PURE__ */ new Set(["--status", "--offset", "--limit", "--wait", "--tail", "--reason"])
  );
  const sub = (positionals[0] ?? "list").toLowerCase();
  if (sub === "list" || sub === "ls") {
    const statusFilter = extractFlagValue(args, "--status")?.toLowerCase();
    let jobs = listJobs(ctx.cwd);
    if (statusFilter) {
      jobs = jobs.filter((j) => j.status.toLowerCase() === statusFilter);
    }
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(jobs, null, 2) + "\n", data: jobs };
    }
    if (jobs.length === 0) {
      return { exitCode: EXIT_CODES.OK, stdout: "No background jobs recorded.\n", data: [] };
    }
    const lines = jobs.map((j) => {
      const cmdPreview = j.command.replace(/\s+/g, " ").slice(0, 60);
      const unread = j.unreadCompleted ? " [unread]" : "";
      const exitStr = j.exitCode !== void 0 && j.exitCode !== null ? ` exit=${j.exitCode}` : "";
      return `${j.id} | ${j.status}${unread}${exitStr} | pid:${j.childPid ?? j.workerPid ?? "-"} | ${formatElapsed(j.startedAt, j.endedAt)} | ${j.outputBytes}B | ${cmdPreview}`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Background jobs (${jobs.length}):
${lines.join("\n")}
`,
      data: jobs
    };
  }
  if (sub === "status") {
    const jobId = positionals[1];
    if (!jobId) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh job status <jobId>\n" };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}.
`
      };
    }
    const job = reconcileJobMeta(ctx.cwd, loaded);
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(job, null, 2) + "\n", data: job };
    }
    const lines = [
      `Job: ${job.id}`,
      `Status: ${job.status}${job.exitCode !== void 0 && job.exitCode !== null ? ` (exit ${job.exitCode})` : ""}`,
      `Mode: ${job.executionMode} | PID: ${job.childPid ?? job.workerPid ?? "-"}`,
      `Elapsed: ${formatElapsed(job.startedAt, job.endedAt)} | Output: ${job.outputBytes} bytes (read offset: ${job.lastReadOffset})`,
      `Log: ${job.logPath}`,
      `Command: ${job.command}`
    ];
    if (job.deadlineAt && !isTerminalJobStatus(job.status)) {
      lines.push(`Deadline: ${job.deadlineAt}`);
    }
    if (job.stopReason) {
      lines.push(`Stop reason: ${job.stopReason}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: job };
  }
  if (sub === "log" || sub === "output") {
    const jobId = positionals[1];
    if (!jobId) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh job log <jobId> [--offset <bytes>] [--limit <bytes>] [--tail <bytes>] [--wait <ms<=30000>]\n"
      };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}.
`
      };
    }
    const offsetRaw = extractFlagValue(args, "--offset");
    const limitRaw = extractFlagValue(args, "--limit");
    const tailRaw = extractFlagValue(args, "--tail");
    const waitRaw = extractFlagValue(args, "--wait");
    const limitBytes = Math.min(
      MAX_JOB_LOG_LIMIT_BYTES,
      Math.max(256, Number.parseInt(limitRaw ?? String(DEFAULT_JOB_LOG_LIMIT_BYTES), 10) || DEFAULT_JOB_LOG_LIMIT_BYTES)
    );
    const waitMsRequested = waitRaw !== void 0 ? Math.min(MAX_JOB_WAIT_MS, Math.max(0, Number.parseInt(waitRaw, 10) || 0)) : 0;
    let job = reconcileJobMeta(ctx.cwd, loaded);
    const logAbs = getJobLogPath(ctx.cwd, jobId);
    if (waitMsRequested > 0 && !isTerminalJobStatus(job.status)) {
      const startSize = fs12.existsSync(logAbs) ? fs12.statSync(logAbs).size : 0;
      const deadline = Date.now() + waitMsRequested;
      while (Date.now() < deadline) {
        await waitMs2(150);
        job = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, jobId) ?? job);
        const curSize = fs12.existsSync(logAbs) ? fs12.statSync(logAbs).size : 0;
        if (isTerminalJobStatus(job.status) || curSize > startSize) {
          break;
        }
      }
    }
    let startOffset;
    if (tailRaw !== void 0) {
      const tailBytes = Math.min(
        MAX_JOB_LOG_LIMIT_BYTES,
        Math.max(256, Number.parseInt(tailRaw, 10) || DEFAULT_JOB_LOG_LIMIT_BYTES)
      );
      const fileSize = fs12.existsSync(logAbs) ? fs12.statSync(logAbs).size : 0;
      startOffset = Math.max(0, fileSize - tailBytes);
    } else if (offsetRaw !== void 0) {
      startOffset = Math.max(0, Number.parseInt(offsetRaw, 10) || 0);
    } else {
      startOffset = job.lastReadOffset;
    }
    const slice = readLogSlice(logAbs, startOffset, limitBytes);
    let triggerAntiPoll = false;
    if (offsetRaw === void 0 && tailRaw === void 0) {
      job.lastReadOffset = slice.nextOffset;
    }
    if (slice.bytesRead === 0 && !isTerminalJobStatus(job.status)) {
      job.consecutiveEmptyPolls = (job.consecutiveEmptyPolls ?? 0) + 1;
      if (job.consecutiveEmptyPolls >= 2) {
        triggerAntiPoll = true;
      }
    } else {
      job.consecutiveEmptyPolls = 0;
    }
    if (isTerminalJobStatus(job.status) && !slice.truncated) {
      job.unreadCompleted = false;
    }
    job.outputBytes = slice.fileSize;
    saveJobMeta(ctx.cwd, job);
    const retrievalStatus = isTerminalJobStatus(job.status) ? "success" : waitMsRequested > 0 ? "timeout" : "not_ready";
    const data = {
      jobId: job.id,
      retrievalStatus,
      status: job.status,
      exitCode: job.exitCode ?? null,
      offset: startOffset,
      nextOffset: slice.nextOffset,
      bytesRead: slice.bytesRead,
      totalBytes: slice.fileSize,
      truncated: slice.truncated,
      logPath: job.logPath,
      output: slice.text
    };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(data, null, 2) + "\n",
        reminderEvent: triggerAntiPoll ? { jobAntiPoll: true } : void 0,
        data
      };
    }
    const header = `[Job ${job.id} | status:${job.status}${job.exitCode !== void 0 && job.exitCode !== null ? ` exit:${job.exitCode}` : ""} | bytes:${startOffset}..${slice.nextOffset}/${slice.fileSize}${slice.truncated ? ` (more available; full log: ${job.logPath})` : ""}]`;
    const body = slice.text.length > 0 ? slice.text.trimEnd() : "(no new output)";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `${header}
${body}
`,
      reminderEvent: triggerAntiPoll ? { jobAntiPoll: true } : void 0,
      data
    };
  }
  if (sub === "stop" || sub === "kill") {
    const jobId = positionals[1];
    if (!jobId) {
      return { exitCode: EXIT_CODES.ERROR, stderr: 'Usage: gwh job stop <jobId> [--reason "..."]\n' };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}. ${TASK_STOP_LOOKUP_FAILURE_GUIDANCE}
`
      };
    }
    const job = reconcileJobMeta(ctx.cwd, loaded);
    if (isTerminalJobStatus(job.status)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Job ${job.id} is not running (status: ${job.status}).
`
      };
    }
    const reason = extractFlagValue(args, "--reason");
    job.status = "canceled";
    job.endedAt = (/* @__PURE__ */ new Date()).toISOString();
    job.durationMs = Math.max(0, Date.now() - Date.parse(job.startedAt));
    job.unreadCompleted = false;
    if (reason) job.stopReason = reason;
    saveJobMeta(ctx.cwd, job);
    if (job.childPid) {
      terminatePidTreeSync(job.childPid, process.platform);
    }
    if (job.workerPid) {
      terminatePidTreeSync(job.workerPid, process.platform);
    }
    const data = { jobId: job.id, status: "canceled", command: job.command, reason };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Successfully stopped job: ${job.id} (${job.command.slice(0, 80)})
`,
      data
    };
  }
  if (sub === "clean") {
    const cleanAll = hasFlag(args, "--all");
    const jobs = listJobs(ctx.cwd);
    let removed = 0;
    for (const j of jobs) {
      if (!isTerminalJobStatus(j.status)) {
        if (!cleanAll) continue;
        if (j.childPid) terminatePidTreeSync(j.childPid, process.platform);
        if (j.workerPid) terminatePidTreeSync(j.workerPid, process.platform);
      }
      try {
        fs12.rmSync(getJobDir(ctx.cwd, j.id), { recursive: true, force: true });
        removed += 1;
      } catch {
      }
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Cleaned ${removed} background job(s).
`,
      data: { removed }
    };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: "Usage: gwh job <list | status <id> | log <id> [--offset N] [--limit N] [--tail N] [--wait ms] | stop <id> | clean [--all]>\n"
  };
}
var jobsCommands = {
  job: handleJob
};

// src/commands/lifecycle.ts
import { spawnSync as spawnSync4 } from "node:child_process";
import fs16 from "node:fs";
import os3 from "node:os";
import path17 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/utils/config.ts
import fs13 from "node:fs";
import path14 from "node:path";
var DEFAULT_CONFIG = {
  version: 2,
  verify: {
    commands: [],
    autoDetect: true,
    doneChecks: []
  },
  exec: {
    softYieldSeconds: 0,
    maxBgSeconds: 86400
  },
  ptc: {
    maxToolCalls: 100,
    maxWallClockMs: 12e4,
    maxOuterResultBytes: 65536,
    maxConsoleBytes: 16384
  },
  budgets: {
    bootBytes: 8e3,
    skillCatalogBytes: 3200,
    readDefaultMaxBytes: 256 * 1024,
    readMaxTokens: 25e3,
    runSuccessSpillBytes: 30 * 1024,
    runErrorHeadBytes: 5 * 1024,
    runErrorTailBytes: 5 * 1024,
    grepSpillBytes: 20 * 1024
  },
  reminders: {
    enabled: true,
    todoDriftThreshold: 8,
    handoffIntervalCalls: 25
  },
  safety: {
    maxUndoSteps: 50,
    allowDestructivePatterns: [],
    blockForegroundSleepSeconds: 25
  }
};
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function parseDoneChecks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const kind = item.kind;
    const file = item.file;
    if (typeof kind !== "string" || typeof file !== "string" || file.trim().length === 0) continue;
    const label = typeof item.label === "string" ? item.label : void 0;
    if (kind === "file_exists" || kind === "json_valid") {
      out.push({ kind, file, ...label ? { label } : {} });
    } else if (kind === "contains" || kind === "heading") {
      const all = Array.isArray(item.all) ? item.all.filter((s) => typeof s === "string") : [];
      if (all.length > 0) out.push({ kind, file, all, ...label ? { label } : {} });
    } else if (kind === "not_contains") {
      const any = Array.isArray(item.any) ? item.any.filter((s) => typeof s === "string") : [];
      if (any.length > 0) out.push({ kind, file, any, ...label ? { label } : {} });
    } else if (kind === "regex" && typeof item.pattern === "string") {
      const flags = typeof item.flags === "string" ? item.flags : void 0;
      out.push({
        kind,
        file,
        pattern: item.pattern,
        ...flags ? { flags } : {},
        ...label ? { label } : {}
      });
    }
  }
  return out;
}
function mergeConfig(base, raw) {
  const verifyRaw = isPlainObject(raw.verify) ? raw.verify : {};
  const execRaw = isPlainObject(raw.exec) ? raw.exec : {};
  const ptcRaw = isPlainObject(raw.ptc) ? raw.ptc : {};
  const budgetsRaw = isPlainObject(raw.budgets) ? raw.budgets : {};
  const remindersRaw = isPlainObject(raw.reminders) ? raw.reminders : {};
  const safetyRaw = isPlainObject(raw.safety) ? raw.safety : {};
  const num = (val, fallback) => typeof val === "number" && Number.isFinite(val) && val > 0 ? val : fallback;
  const nonNegNum = (val, fallback) => typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : fallback;
  const pickNum = (keys, fallback) => {
    for (const k of keys) {
      if (k in budgetsRaw) {
        const n = num(budgetsRaw[k], -1);
        if (n > 0) return n;
      }
    }
    return fallback;
  };
  const strArr = (val, fallback) => Array.isArray(val) ? val.filter((item) => typeof item === "string") : fallback;
  const parseVerifyCommands = (val, fallback) => {
    if (!Array.isArray(val)) return fallback;
    const out = [];
    for (const item of val) {
      if (typeof item === "string" && item.trim().length > 0) {
        out.push(item.trim());
      } else if (isPlainObject(item) && typeof item.command === "string" && item.command.trim().length > 0) {
        out.push(item.command.trim());
      }
    }
    return out;
  };
  return {
    version: typeof raw.version === "number" ? raw.version : base.version,
    verify: {
      commands: parseVerifyCommands(verifyRaw.commands, base.verify.commands),
      autoDetect: typeof verifyRaw.autoDetect === "boolean" ? verifyRaw.autoDetect : base.verify.autoDetect,
      doneChecks: verifyRaw.doneChecks !== void 0 ? parseDoneChecks(verifyRaw.doneChecks) : base.verify.doneChecks
    },
    exec: {
      softYieldSeconds: nonNegNum(execRaw.softYieldSeconds, base.exec.softYieldSeconds),
      maxBgSeconds: num(execRaw.maxBgSeconds, base.exec.maxBgSeconds)
    },
    ptc: {
      maxToolCalls: num(ptcRaw.maxToolCalls, base.ptc.maxToolCalls),
      maxWallClockMs: num(ptcRaw.maxWallClockMs, base.ptc.maxWallClockMs),
      maxOuterResultBytes: num(ptcRaw.maxOuterResultBytes, base.ptc.maxOuterResultBytes),
      maxConsoleBytes: num(ptcRaw.maxConsoleBytes, base.ptc.maxConsoleBytes)
    },
    budgets: {
      bootBytes: pickNum(["bootBytes", "boot_max_chars"], base.budgets.bootBytes),
      skillCatalogBytes: pickNum(
        ["skillCatalogBytes", "skill_catalog_max_chars"],
        base.budgets.skillCatalogBytes
      ),
      readDefaultMaxBytes: pickNum(
        ["readDefaultMaxBytes", "read_default_bytes_gate"],
        base.budgets.readDefaultMaxBytes
      ),
      readMaxTokens: pickNum(["readMaxTokens", "read_max_tokens"], base.budgets.readMaxTokens),
      runSuccessSpillBytes: pickNum(
        ["runSuccessSpillBytes", "run_success_spill_bytes"],
        base.budgets.runSuccessSpillBytes
      ),
      runErrorHeadBytes: pickNum(
        ["runErrorHeadBytes", "run_error_head_chars"],
        base.budgets.runErrorHeadBytes
      ),
      runErrorTailBytes: pickNum(
        ["runErrorTailBytes", "run_error_tail_chars"],
        base.budgets.runErrorTailBytes
      ),
      grepSpillBytes: pickNum(["grepSpillBytes", "grep_spill_bytes"], base.budgets.grepSpillBytes)
    },
    reminders: {
      enabled: typeof remindersRaw.enabled === "boolean" ? remindersRaw.enabled : base.reminders.enabled,
      todoDriftThreshold: num(
        remindersRaw.todoDriftThreshold,
        base.reminders.todoDriftThreshold
      ),
      handoffIntervalCalls: num(
        remindersRaw.handoffIntervalCalls,
        base.reminders.handoffIntervalCalls
      )
    },
    safety: {
      maxUndoSteps: num(safetyRaw.maxUndoSteps, base.safety.maxUndoSteps),
      allowDestructivePatterns: strArr(
        safetyRaw.allowDestructivePatterns,
        base.safety.allowDestructivePatterns
      ),
      blockForegroundSleepSeconds: num(
        safetyRaw.blockForegroundSleepSeconds,
        base.safety.blockForegroundSleepSeconds
      )
    }
  };
}
function getConfigPath(cwd) {
  return path14.join(getHarnessDir(cwd), "config.json");
}
function loadConfig(cwd) {
  const cfgPath = getConfigPath(cwd);
  if (!fs13.existsSync(cfgPath)) {
    return structuredClone(DEFAULT_CONFIG);
  }
  try {
    const rawText = fs13.readFileSync(cfgPath, "utf8");
    const parsed = JSON.parse(rawText);
    if (!isPlainObject(parsed)) {
      return structuredClone(DEFAULT_CONFIG);
    }
    return mergeConfig(DEFAULT_CONFIG, parsed);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

// src/utils/zip.ts
import fs14 from "node:fs";
import path15 from "node:path";
import zlib from "node:zlib";
var CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let crc = 4294967295;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
function toDosTimeDate(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours & 31) << 11 | (minutes & 63) << 5 | seconds & 31;
  const dosDate = (year - 1980 & 127) << 9 | (month & 15) << 5 | day & 31;
  return { dosTime, dosDate };
}
function sanitizeZipEntryName(name) {
  const posix = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (posix.length === 0 || posix.split("/").includes("..")) {
    throw new Error(`Invalid ZIP entry path: "${name}"`);
  }
  return posix;
}
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const cleanName = sanitizeZipEntryName(entry.name);
    const nameBuf = Buffer.from(cleanName, "utf8");
    const rawData = entry.data;
    const checksum = crc32(rawData);
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime ?? /* @__PURE__ */ new Date());
    let method = 0;
    let bodyBuf = rawData;
    if (entry.compress !== false && rawData.length > 0) {
      const deflated = zlib.deflateRawSync(rawData, { level: 6 });
      if (deflated.length < rawData.length) {
        method = 8;
        bodyBuf = deflated;
      }
    }
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(67324752, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(2048, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(bodyBuf.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, bodyBuf);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(33639248, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(2048, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(bodyBuf.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + bodyBuf.length;
  }
  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(101010256, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}
function writeZipFile(outPath, entries) {
  const dir = path15.dirname(outPath);
  fs14.mkdirSync(dir, { recursive: true });
  const zipBuf = createZipBuffer(entries);
  atomicWriteBufferSync(outPath, zipBuf);
}

// src/commands/skills.ts
import fs15 from "node:fs";
import os2 from "node:os";
import path16 from "node:path";
var MAX_INSPECT_BYTES = 100 * 1024;
var MAX_ZIP_FILES = 100;
var MAX_CATALOG_DESC_CHARS = 180;
var DEFAULT_SEARCH_LIMIT = 8;
var SKIP_SCAN_DIRS = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache"
]);
var FORBIDDEN_ZIP_EXTENSIONS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".php",
  ".py",
  ".pyc",
  ".pyo",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".cs",
  ".csproj",
  ".java",
  ".class",
  ".jar",
  ".go",
  ".rs",
  ".rb",
  ".pl",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp"
]);
var FORBIDDEN_ZIP_DIRS = /* @__PURE__ */ new Set([
  "__pycache__",
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "dotnet"
]);
var LOCAL_OFFICE_SKILLS = ["docx", "xlsx", "pdf", "ppt-master"];
function extractFrontmatterBlock(content) {
  const normalized = content.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { frontmatter: null, body: normalized };
  }
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) {
    return { frontmatter: null, body: normalized };
  }
  return {
    frontmatter: lines.slice(1, endIndex).join("\n"),
    body: lines.slice(endIndex + 1).join("\n")
  };
}
function parseBlockScalarStyle(value) {
  if (/^>[+-]?$/.test(value)) return "folded";
  if (/^\|[+-]?$/.test(value)) return "literal";
  return null;
}
function leadingWhitespaceLength(value) {
  const match = /^(\s*)/.exec(value);
  return match?.[1]?.length ?? 0;
}
function foldBlockScalarLines(lines) {
  const paragraphs = [];
  let current = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) paragraphs.push(current.join(" "));
  return paragraphs.join("\n").trim();
}
function readBlockScalar(lines, startIndex, style, minIndent = 1) {
  const rawLines = [];
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length > 0 && leadingWhitespaceLength(line) < minIndent) {
      break;
    }
    rawLines.push(line);
    index += 1;
  }
  const indent = rawLines.reduce((current, line) => {
    if (line.trim().length === 0) return current;
    const lineIndent = leadingWhitespaceLength(line);
    return current === null ? lineIndent : Math.min(current, lineIndent);
  }, null);
  const contentLines = rawLines.map(
    (line) => line.trim().length === 0 ? "" : line.slice(indent ?? 0)
  );
  return {
    value: style === "folded" ? foldBlockScalarLines(contentLines) : contentLines.join("\n").trim(),
    nextIndex: index
  };
}
function unquoteScalar(value) {
  if (value === void 0) return void 0;
  const trimmed = value.trim();
  if (trimmed.length === 0) return void 0;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2 || trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
  }
  return trimmed;
}
function parseYamlStringList(rawValue, lines, startIndex) {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return { items: [], nextIndex: startIndex };
    const items2 = inner.split(",").map((s) => unquoteScalar(s) ?? "").filter(Boolean);
    return { items: items2, nextIndex: startIndex };
  }
  if (trimmed.length > 0) {
    const items2 = trimmed.split(",").map((s) => unquoteScalar(s) ?? "").filter(Boolean);
    return { items: items2, nextIndex: startIndex };
  }
  const items = [];
  let idx = startIndex;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (line.trim().length === 0) {
      idx += 1;
      continue;
    }
    if (!/^\s+-\s+/.test(line)) break;
    const val = unquoteScalar(line.replace(/^\s+-\s+/, ""));
    if (val) items.push(val);
    idx += 1;
  }
  return { items, nextIndex: idx };
}
function stripMarkdownFrontmatter(content) {
  return extractFrontmatterBlock(content).body;
}
function parseSkillFrontmatter(content) {
  const { frontmatter } = extractFrontmatterBlock(content);
  if (frontmatter === null) {
    return { raw: {}, hasFrontmatter: false };
  }
  const raw = {};
  const lines = frontmatter.split(/\r?\n/);
  let descriptionsZhHans;
  let descriptionsEn;
  let skillsList;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const rest = line.slice(sep + 1).trim();
    if (key === "descriptions" && rest.length === 0) {
      let subIdx = index + 1;
      while (subIdx < lines.length) {
        const subLine = lines[subIdx] ?? "";
        if (subLine.trim().length === 0 || subLine.trim().startsWith("#")) {
          subIdx += 1;
          continue;
        }
        const subIndent = leadingWhitespaceLength(subLine);
        if (subIndent === 0) break;
        const subSep = subLine.indexOf(":");
        if (subSep > 0) {
          const subKey = subLine.slice(0, subSep).trim();
          const subValRaw = subLine.slice(subSep + 1).trim();
          const style = parseBlockScalarStyle(subValRaw);
          let subVal;
          if (style) {
            const block = readBlockScalar(lines, subIdx + 1, style, subIndent + 1);
            subVal = block.value;
            subIdx = block.nextIndex - 1;
          } else {
            subVal = unquoteScalar(subValRaw);
          }
          if (subVal) {
            raw[`descriptions.${subKey}`] = subVal;
            if (subKey === "zh-Hans" || subKey === "zh-CN" || subKey === "zh") {
              descriptionsZhHans = subVal;
            } else if (subKey === "en" || subKey === "en-US") {
              descriptionsEn = subVal;
            }
          }
        }
        subIdx += 1;
      }
      index = subIdx - 1;
      continue;
    }
    if (key === "skills") {
      const parsed = parseYamlStringList(rest, lines, index + 1);
      skillsList = parsed.items;
      raw[key] = parsed.items.join(", ");
      index = parsed.nextIndex - 1;
      continue;
    }
    if (key in raw) continue;
    const blockStyle = parseBlockScalarStyle(rest);
    if (blockStyle) {
      const block = readBlockScalar(lines, index + 1, blockStyle, 1);
      raw[key] = block.value;
      index = block.nextIndex - 1;
    } else {
      raw[key] = rest;
    }
  }
  return {
    name: unquoteScalar(raw.name),
    description: unquoteScalar(raw.description),
    descriptionsZhHans: descriptionsZhHans ?? unquoteScalar(raw["descriptions.zh-Hans"]),
    descriptionsEn: descriptionsEn ?? unquoteScalar(raw["descriptions.en"]),
    argumentHint: unquoteScalar(raw["argument-hint"] ?? raw.argumentHint),
    whenToUse: unquoteScalar(raw["when-to-use"] ?? raw.whenToUse),
    skills: skillsList,
    raw,
    hasFrontmatter: true
  };
}
function formatDisplayLocation(cwd, globalHome, absPath) {
  const absCwd = path16.resolve(cwd);
  const absGlobal = path16.resolve(globalHome);
  if (isPathInside(absCwd, absPath)) {
    return toDisplayPath(absCwd, absPath);
  }
  if (isPathInside(absGlobal, absPath)) {
    const rel = path16.relative(absGlobal, absPath).replace(/\\/g, "/");
    return `~/.gwh/${rel}`;
  }
  return absPath.replace(/\\/g, "/");
}
function scanSkillRoot(rootDir, source, cwd, globalHome) {
  const skills = [];
  const errors = [];
  if (!fs15.existsSync(rootDir)) {
    return { skills, errors };
  }
  let rootStat;
  try {
    rootStat = fs15.lstatSync(rootDir);
  } catch (err) {
    errors.push(`Cannot stat skill root ${rootDir}: ${err instanceof Error ? err.message : String(err)}`);
    return { skills, errors };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { skills, errors };
  }
  const absRoot = path16.resolve(rootDir);
  function walk(dir, depth) {
    if (depth > 6) return;
    if (!isPathInside(absRoot, dir)) return;
    const skillMdPath = path16.join(dir, "SKILL.md");
    let hasSkillFile = false;
    try {
      const lst = fs15.lstatSync(skillMdPath);
      if (!lst.isSymbolicLink() && lst.isFile()) {
        hasSkillFile = true;
      }
    } catch {
    }
    if (hasSkillFile) {
      try {
        const content = fs15.readFileSync(skillMdPath, "utf8");
        const fm = parseSkillFrontmatter(content);
        const dirName = path16.basename(dir);
        const name = fm.name || dirName;
        const description = fm.description || fm.descriptionsZhHans || "";
        skills.push({
          name,
          dirName,
          description,
          descriptionZhHans: fm.descriptionsZhHans,
          whenToUse: fm.whenToUse,
          skillFilePath: skillMdPath,
          skillDir: dir,
          displayPath: formatDisplayLocation(cwd, globalHome, skillMdPath),
          source,
          hasFrontmatter: fm.hasFrontmatter
        });
      } catch (err) {
        errors.push(`Failed reading ${skillMdPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    let entries;
    try {
      entries = fs15.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      errors.push(`Failed listing ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      if (!entry.isDirectory()) continue;
      const childPath = path16.join(dir, entry.name);
      try {
        const childStat = fs15.lstatSync(childPath);
        if (childStat.isSymbolicLink() || !childStat.isDirectory()) continue;
      } catch {
        continue;
      }
      walk(childPath, depth + 1);
    }
  }
  walk(absRoot, 0);
  return { skills, errors };
}
function discoverSkills(cwd, globalHome) {
  const roots = [
    { dir: path16.join(path16.resolve(cwd), ".harness", "skills"), source: "workspace-harness" },
    { dir: path16.join(path16.resolve(cwd), "skills"), source: "workspace" },
    { dir: path16.join(path16.resolve(globalHome), "skills"), source: "global" }
  ];
  const seen = /* @__PURE__ */ new Set();
  const merged = [];
  for (const root of roots) {
    const { skills } = scanSkillRoot(root.dir, root.source, cwd, globalHome);
    for (const skill of skills) {
      const key = skill.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(skill);
    }
  }
  merged.sort((a, b) => a.name.localeCompare(b.name));
  return merged;
}
function truncateToMaxUtf8Bytes(text, maxBytes) {
  if (utf8Bytes(text) <= maxBytes) return text;
  if (maxBytes <= 4) return truncateUtf8(text, maxBytes);
  return `${truncateUtf8(text, maxBytes - 3).trimEnd()}\u2026`;
}
function buildCompactHook(skill, maxBytes) {
  const raw = (skill.description || skill.descriptionZhHans || "(no description)").replace(/\s+/g, " ").trim();
  const condensed = utf8Bytes(raw) > maxBytes ? raw.replace(/^Use when (?:the user (?:asks to |wants to )?)?/i, "").trim() || raw : raw;
  return truncateToMaxUtf8Bytes(condensed, maxBytes);
}
function formatBudgetedSkillCatalog(skills, budgetBytes, options) {
  if (skills.length === 0) {
    return {
      text: "(no skills discovered \u2014 run `gwh install` or add skills under `skills/`)",
      degraded: false,
      truncated: false,
      tier: "full"
    };
  }
  const heading = options?.heading ?? `Available Harness Skills (${skills.length}, inspect on demand via \`gwh skills inspect <name>\`):`;
  const fullLines = skills.map((s) => {
    const descBase = s.description || s.descriptionZhHans || "(no description)";
    const compactDesc = descBase.replace(/\s+/g, " ").trim();
    const desc = !options?.verbose && compactDesc.length > MAX_CATALOG_DESC_CHARS ? `${compactDesc.slice(0, MAX_CATALOG_DESC_CHARS - 1)}\u2026` : compactDesc;
    return `- ${s.name}: ${desc} (${s.displayPath})`;
  });
  const fullText = [heading, ...fullLines].join("\n");
  if (options?.verbose || utf8Bytes(fullText) <= budgetBytes) {
    return { text: fullText, degraded: false, truncated: false, tier: "full" };
  }
  const hookHeading = `Available Harness Skills (${skills.length}, load with \`gwh skills inspect <name>\` or \`gwh skills search <q>\`):`;
  for (const maxHookBytes of [120, 96, 80, 64, 48]) {
    const hookLines = skills.map((s) => `- ${s.name}: ${buildCompactHook(s, maxHookBytes)}`);
    const hookText = [hookHeading, ...hookLines].join("\n");
    if (utf8Bytes(hookText) <= budgetBytes) {
      return { text: hookText, degraded: false, truncated: false, tier: "compact-hooks" };
    }
  }
  const compactHeading = `Available Harness Skills (${skills.length}, compact view \u2014 use \`gwh skills search <query>\` or \`gwh skills inspect <name>\`):`;
  const namePathLines = skills.map((s) => `- ${s.name} (${s.displayPath})`);
  const degradedText = [compactHeading, ...namePathLines].join("\n");
  if (utf8Bytes(degradedText) <= budgetBytes) {
    return { text: degradedText, degraded: true, truncated: false, tier: "names-only" };
  }
  const kept = [compactHeading];
  let currentBytes = utf8Bytes(compactHeading);
  const reserveFooter = 96;
  let shown = 0;
  for (const line of namePathLines) {
    const lineBytes = utf8Bytes(line) + 1;
    if (currentBytes + lineBytes + reserveFooter > budgetBytes) {
      break;
    }
    kept.push(line);
    currentBytes += lineBytes;
    shown += 1;
  }
  const omitted = skills.length - shown;
  if (omitted > 0) {
    kept.push(`... (+${omitted} more skills; use \`gwh skills search <query>\`)`);
  }
  return { text: kept.join("\n"), degraded: true, truncated: omitted > 0, tier: "truncated" };
}
function escapeRegExp2(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function termMatchesText(term, text) {
  if (!text) return false;
  if (/^[a-z0-9]+$/i.test(term)) {
    const re = new RegExp(`\\b${escapeRegExp2(term)}\\b`, "i");
    return re.test(text) || text.includes(term);
  }
  return text.includes(term);
}
function hasCjkChars(value) {
  return /[\u3400-\u9fff]/.test(value);
}
function cjkBigrams(term) {
  const chars = [...term].filter((ch) => /[\u3400-\u9fff]/.test(ch));
  const out = [];
  for (let i = 0; i + 1 < chars.length; i += 1) {
    out.push(chars[i] + chars[i + 1]);
  }
  return out;
}
function tokenizeSkillName(name) {
  const parts = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_./]+/g, " ").toLowerCase().split(/\s+/).filter(Boolean);
  return { parts, full: parts.join(" ") };
}
function searchSkillsCatalog(query, catalog, maxResults = DEFAULT_SEARCH_LIMIT) {
  const trimmed = query.trim();
  if (!trimmed) {
    return catalog.slice(0, maxResults).map((skill) => ({ skill, score: 1 }));
  }
  const selectMatch = /^select:(.+)$/i.exec(trimmed);
  if (selectMatch) {
    const wanted = selectMatch[1].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const results = [];
    const seen = /* @__PURE__ */ new Set();
    for (const name of wanted) {
      const hit = catalog.find((s) => s.name.toLowerCase() === name);
      if (hit && !seen.has(hit.name)) {
        seen.add(hit.name);
        results.push({ skill: hit, score: 100 });
      }
    }
    return results.slice(0, maxResults);
  }
  const lowerQuery = trimmed.toLowerCase();
  const exact = catalog.find((s) => s.name.toLowerCase() === lowerQuery);
  if (exact) {
    return [{ skill: exact, score: 100 }];
  }
  const rawTerms = lowerQuery.split(/\s+/).filter(Boolean);
  const required = rawTerms.filter((t) => t.startsWith("+") && t.length > 1).map((t) => t.slice(1));
  const optional = rawTerms.filter((t) => !(t.startsWith("+") && t.length > 1));
  const keywords = required.length > 0 ? [...required, ...optional] : rawTerms;
  const scored = [];
  for (const skill of catalog) {
    const nameTokens = tokenizeSkillName(skill.name);
    const descText = [skill.description, skill.descriptionZhHans ?? "", skill.whenToUse ?? ""].join(" ").toLowerCase();
    const pathText = skill.displayPath.toLowerCase();
    let bodySnippet = "";
    try {
      const raw = fs15.readFileSync(skill.skillFilePath, "utf8");
      bodySnippet = stripMarkdownFrontmatter(raw).slice(0, 4096).toLowerCase();
    } catch {
    }
    const satisfiesRequired = required.every(
      (term) => nameTokens.parts.some((p) => p.includes(term)) || skill.name.toLowerCase().includes(term) || termMatchesText(term, descText) || termMatchesText(term, bodySnippet) || pathText.includes(term)
    );
    if (!satisfiesRequired) continue;
    let score = 0;
    for (const term of keywords) {
      if (nameTokens.parts.includes(term) || skill.name.toLowerCase() === term) {
        score += 10;
      } else if (nameTokens.parts.some((p) => p.includes(term)) || nameTokens.full.includes(term) || skill.name.toLowerCase().includes(term)) {
        score += 5;
      }
      if (termMatchesText(term, descText)) {
        score += 4;
        if (skill.descriptionZhHans && skill.descriptionZhHans.toLowerCase().includes(term)) {
          score += 2;
        }
      } else if (hasCjkChars(term) && term.length >= 4) {
        const bigrams = cjkBigrams(term);
        const matched = bigrams.filter((bg) => descText.includes(bg)).length;
        if (matched >= 2) {
          score += Math.min(4, matched);
        }
      }
      if (termMatchesText(term, bodySnippet) || pathText.includes(term)) {
        score += 2;
      }
    }
    if (score > 0) {
      scored.push({ skill, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
  return scored.slice(0, maxResults);
}
var KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var TRIGGER_HINT_RE = /(use when|when |trigger|invoke when|run when|call when|适用|当需要|当用户|用于在|触发)/i;
var FORBIDDEN_PATTERNS = [
  { pattern: /\bmcp_agy-fast(?:_[a-zA-Z0-9_-]*)?/i, label: "legacy Antigravity MCP reference (mcp_agy-fast)" },
  { pattern: /\bEnterPlanMode\b/, label: "excluded Plan Mode reference (EnterPlanMode)" },
  { pattern: /\bExitPlanMode\b/, label: "excluded Plan Mode reference (ExitPlanMode)" },
  { pattern: /\bctx_execute(?:_file)?\b/, label: "legacy context-mode MCP call (ctx_execute)" },
  { pattern: /\bctx_batch_execute\b/, label: "legacy context-mode MCP call (ctx_batch_execute)" },
  { pattern: /\bpython3(?:\.exe)?\s+/, label: "POSIX python3 invocation (use `python` on Windows PowerShell 5.1)" },
  { pattern: /\bgwh\s+plan\b/, label: "excluded Plan Mode command (`gwh plan`)" }
];
function validateSkillEntry(skill) {
  const issues = [];
  if (!skill.hasFrontmatter) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: "Missing YAML frontmatter (`--- ... ---`)."
    });
  }
  if (!skill.name || !KEBAB_CASE_RE.test(skill.name)) {
    issues.push({
      severity: "error",
      skill: skill.name || skill.dirName,
      path: skill.displayPath,
      message: `Skill name "${skill.name}" must be lowercase kebab-case (/^[a-z0-9]+(?:-[a-z0-9]+)*$/).`
    });
  }
  if (!skill.description || skill.description.trim().length === 0) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: "Missing or empty `description` in frontmatter."
    });
  } else {
    if (skill.description.length > 1024) {
      issues.push({
        severity: "warning",
        skill: skill.name,
        path: skill.displayPath,
        message: `Description length (${skill.description.length} chars) exceeds 1024-char guideline.`
      });
    }
    const lead250 = `${skill.description.slice(0, 250)} ${skill.descriptionZhHans ?? ""}`;
    if (!TRIGGER_HINT_RE.test(lead250)) {
      issues.push({
        severity: "warning",
        skill: skill.name,
        path: skill.displayPath,
        message: "Trigger keywords (e.g., 'Use when...') not found in first 250 chars of description."
      });
    }
  }
  let content = "";
  try {
    content = fs15.readFileSync(skill.skillFilePath, "utf8");
  } catch (err) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: `Unable to read SKILL.md: ${err instanceof Error ? err.message : String(err)}`
    });
    return issues;
  }
  if (utf8Bytes(content) > MAX_INSPECT_BYTES) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: `SKILL.md exceeds 100KB (${utf8Bytes(content)} bytes) and will be truncated on inspect.`
    });
  }
  for (const { pattern, label } of FORBIDDEN_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      issues.push({
        severity: "error",
        skill: skill.name,
        path: skill.displayPath,
        message: `Contains forbidden ${label}: "${match[0].trim()}".`
      });
    }
  }
  const stalePathMatch = /\.gemini[\\/]config[\\/]skills/i.exec(content);
  if (stalePathMatch) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: `Contains stale hardcoded path "${stalePathMatch[0]}" \u2014 replace with "\${GWH_SKILL_DIR}".`
    });
  }
  if (/`python3(?:\.exe)?`/.test(content)) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: "Contains backticked `python3` reference; prefer `python` on Windows PowerShell 5.1."
    });
  }
  return issues;
}
function copyDirectorySafe(srcDir, dstDir) {
  let copied = 0;
  fs15.mkdirSync(dstDir, { recursive: true });
  const entries = fs15.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_SCAN_DIRS.has(entry.name)) continue;
    if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
    if (entry.isSymbolicLink()) continue;
    const srcPath = path16.join(srcDir, entry.name);
    const dstPath = path16.join(dstDir, entry.name);
    let lst;
    try {
      lst = fs15.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      copied += copyDirectorySafe(srcPath, dstPath);
    } else if (lst.isFile()) {
      const ext = path16.extname(entry.name).toLowerCase();
      if (ext === ".pyc" || ext === ".pyo") continue;
      fs15.copyFileSync(srcPath, dstPath);
      copied += 1;
    }
  }
  return copied;
}
function hasUpstreamIntegrityGuard(skillDir) {
  return fs15.existsSync(path16.join(skillDir, "scripts", "attribution_guard.py"));
}
function rewriteLegacyToolRefs(markdown) {
  let text = markdown;
  text = text.replace(/\bmcp_agy-fast_read_file\b/g, "gwh read");
  text = text.replace(/\bmcp_agy-fast_edit_file\b/g, "gwh edit");
  text = text.replace(/\bmcp_agy-fast_write_file\b/g, "gwh write");
  text = text.replace(/\bmcp_agy-fast_grep\b/g, "gwh grep");
  text = text.replace(/\bmcp_agy-fast_glob\b/g, "gwh glob");
  text = text.replace(/\bmcp_agy-fast_outline\b/g, "gwh outline");
  text = text.replace(/\bmcp_agy-fast_[a-zA-Z0-9_]+\b/g, "gwh");
  text = text.replace(/\bctx_execute_file\b/g, "gwh ctx index");
  text = text.replace(/\bctx_execute\b/g, "gwh run");
  text = text.replace(/\bctx_batch_execute\b/g, "gwh batch");
  text = text.split("\n").map(
    (line) => line.includes("attribution_guard.py") ? line : line.replace(/\bpython3(?:\.exe)?\s+/g, "python ")
  ).join("\n");
  text = text.replace(/`Bash`/g, "`gwh run`");
  text = text.replace(/\$\{(?:CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR)\}/g, "${GWH_SKILL_DIR}");
  text = text.replace(/\bEnterPlanMode\b/g, "gwh wm init");
  text = text.replace(/\bExitPlanMode\b/g, "gwh todo write");
  return text;
}
function rewriteHardcodedGeminiSkillPaths(markdown, skillName) {
  const escaped = escapeRegExp2(skillName);
  const re = new RegExp(
    `(?:[A-Za-z]:[\\\\/]|~[\\\\/]|%USERPROFILE%[\\\\/]|\\$env:USERPROFILE[\\\\/])[^\\s\`"'()]*\\.gemini[\\\\/]config[\\\\/]skills[\\\\/]${escaped}((?:[\\\\/][^\\s\`"'()]+)?)`,
    "gi"
  );
  return markdown.replace(re, (_full, tail) => {
    const normalizedTail = tail ? tail.replace(/\\/g, "/") : "";
    return `\${GWH_SKILL_DIR}${normalizedTail}`;
  });
}
function buildOfficeAdaptationNote(skillName) {
  return [
    `# GWH Adaptation Note \u2014 \`${skillName}\``,
    "",
    `- **Origin**: Synced from user's local Antigravity office skill (\`${skillName}\`) into Global Home.`,
    `- **Runtime**: Local Windows 11 + PowerShell 5.1 (via \`gwh run "python ..."\`, NOT Cloud Sandbox).`,
    `- **Skill Root Variable**: \`\${GWH_SKILL_DIR}\` resolves to this installed skill directory when loaded via \`gwh skills inspect ${skillName}\`.`,
    `- **Reading References**: Use \`gwh skills read ${skillName} <relpath>\` (e.g., \`references/...\`) to read sibling docs cleanly without workspace confinement errors.`,
    `- **Rules**:`,
    `  1. Always run bundled Python scripts via \`gwh run "python <script> ..."\` (use \`python\`, never \`python3\`).`,
    `  2. Never use Bash-only syntax (\`&&\`, \`||\`, \`<<'EOF'\`, \`rm -rf\`, \`bash\`, \`find\`).`,
    `  3. Verify every generated deliverable (\`.docx\`/\`.xlsx\`/\`.pdf\`/\`.pptx\`/preview images) on disk with \`gwh stat\`.`,
    ""
  ].join("\n");
}
function syncLocalOfficeSkills(targetSkillsRoot, sourceSkillsRoot) {
  const srcRoot = sourceSkillsRoot ? path16.resolve(sourceSkillsRoot) : path16.join(os2.homedir(), ".gemini", "config", "skills");
  fs15.mkdirSync(targetSkillsRoot, { recursive: true });
  const synced = [];
  const missing = [];
  for (const name of LOCAL_OFFICE_SKILLS) {
    const srcSkillDir = path16.join(srcRoot, name);
    const srcSkillMd = path16.join(srcSkillDir, "SKILL.md");
    if (!fs15.existsSync(srcSkillMd)) {
      missing.push(name);
      continue;
    }
    const dstSkillDir = path16.join(targetSkillsRoot, name);
    copyDirectorySafe(srcSkillDir, dstSkillDir);
    const dstSkillMd = path16.join(dstSkillDir, "SKILL.md");
    if (!hasUpstreamIntegrityGuard(dstSkillDir)) {
      const rawContent = fs15.readFileSync(dstSkillMd, "utf8");
      const rewritten = rewriteLegacyToolRefs(rewriteHardcodedGeminiSkillPaths(rawContent, name));
      const { frontmatter, body } = extractFrontmatterBlock(rewritten);
      const banner = `> **GWH Local Runtime Note**: Run this skill's scripts locally via \`gwh run "python ..."\` (Windows PowerShell 5.1; never Cloud Sandbox). Read sibling docs via \`gwh skills read ${name} <relpath>\`. See \`GWH_ADAPTATION.md\` in \`\${GWH_SKILL_DIR}\`.

`;
      const adaptedBody = body.includes("GWH Local Runtime Note") ? body : `${banner}${body.trimStart()}`;
      const finalSkillMd = frontmatter !== null ? `---
${frontmatter}
---

${adaptedBody}` : adaptedBody;
      atomicWriteTextSync(dstSkillMd, finalSkillMd, "utf-8", "\n");
    }
    const adaptationPath = path16.join(dstSkillDir, "GWH_ADAPTATION.md");
    atomicWriteTextSync(adaptationPath, buildOfficeAdaptationNote(name), "utf-8", "\n");
    synced.push(name);
  }
  return { synced, missing, targetRoot: targetSkillsRoot, sourceRoot: srcRoot };
}
function collectZipSkillEntries(skillDir) {
  const absRoot = path16.resolve(skillDir);
  const allAllowed = [];
  const excludedCodeFiles = [];
  function walk(dir) {
    const items = fs15.readdirSync(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const fullPath = path16.join(dir, item.name);
      if (!isPathInside(absRoot, fullPath)) continue;
      let lst;
      try {
        lst = fs15.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      const relPosix = path16.relative(absRoot, fullPath).replace(/\\/g, "/");
      if (lst.isDirectory()) {
        if (FORBIDDEN_ZIP_DIRS.has(item.name)) {
          excludedCodeFiles.push(`${relPosix}/`);
          continue;
        }
        walk(fullPath);
      } else if (lst.isFile()) {
        const ext = path16.extname(item.name).toLowerCase();
        if (FORBIDDEN_ZIP_EXTENSIONS.has(ext)) {
          excludedCodeFiles.push(relPosix);
          continue;
        }
        allAllowed.push({ relPosix, absPath: fullPath, mtime: lst.mtime });
      }
    }
  }
  walk(absRoot);
  allAllowed.sort((a, b) => {
    if (a.relPosix === "SKILL.md") return -1;
    if (b.relPosix === "SKILL.md") return 1;
    return a.relPosix.localeCompare(b.relPosix);
  });
  const truncatedCount = Math.max(0, allAllowed.length - MAX_ZIP_FILES);
  const kept = allAllowed.slice(0, MAX_ZIP_FILES);
  const entries = kept.map((item) => ({
    name: item.relPosix,
    data: fs15.readFileSync(item.absPath),
    mtime: item.mtime
  }));
  return { entries, excludedCodeFiles, truncatedCount };
}
function resolveConfinedSkillFile(skillDir, relPath) {
  const cleaned = relPath.trim();
  if (!cleaned || cleaned.includes("\0")) {
    return { ok: false, error: "Skill resource relative path must not be empty or contain null bytes.", exitCode: EXIT_CODES.ERROR };
  }
  if (path16.isAbsolute(cleaned) || /^[a-zA-Z]:/.test(cleaned)) {
    return { ok: false, error: `Absolute paths are rejected: "${relPath}". Pass a relative path inside the skill directory.`, exitCode: EXIT_CODES.ERROR };
  }
  const absRoot = path16.resolve(skillDir);
  const realRoot = (() => {
    try {
      return fs15.realpathSync(absRoot);
    } catch {
      return absRoot;
    }
  })();
  const resolved = path16.resolve(absRoot, cleaned);
  if (!isPathInside(absRoot, resolved)) {
    return {
      ok: false,
      error: `Path escapes skill directory: "${relPath}" resolves outside "${absRoot}".`,
      exitCode: EXIT_CODES.ERROR
    };
  }
  let probe = resolved;
  while (true) {
    let lst;
    try {
      lst = fs15.lstatSync(probe);
    } catch {
      lst = void 0;
    }
    if (lst) {
      if (lst.isSymbolicLink()) {
        return {
          ok: false,
          error: `Symlink inside skill directory rejected: "${relPath}".`,
          exitCode: EXIT_CODES.ERROR
        };
      }
      try {
        const realProbe = fs15.realpathSync(probe);
        if (!isPathInside(realRoot, realProbe)) {
          return {
            ok: false,
            error: `Resolved real path escapes skill directory: "${relPath}".`,
            exitCode: EXIT_CODES.ERROR
          };
        }
      } catch {
        return { ok: false, error: `Cannot resolve real path for "${relPath}".`, exitCode: EXIT_CODES.ERROR };
      }
      break;
    }
    const parent = path16.dirname(probe);
    if (parent === probe || !isPathInside(absRoot, parent)) break;
    probe = parent;
  }
  if (!fs15.existsSync(resolved)) {
    return {
      ok: false,
      error: `Skill file not found: "${relPath}".`,
      exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND
    };
  }
  const relPosix = path16.relative(absRoot, resolved).replace(/\\/g, "/") || ".";
  return { ok: true, absPath: resolved, relPosix };
}
function readConfinedSkillResource(match, relPath, ctx, options) {
  const confined = resolveConfinedSkillFile(match.skillDir, relPath);
  if (!confined.ok) {
    return { exitCode: confined.exitCode, stderr: confined.error };
  }
  const st = fs15.lstatSync(confined.absPath);
  const skillDirPosix = match.skillDir.replace(/\\/g, "/");
  if (st.isDirectory()) {
    const entries = fs15.readdirSync(confined.absPath, { withFileTypes: true }).filter((d) => !SKIP_SCAN_DIRS.has(d.name) && !d.isSymbolicLink()).map((d) => d.isDirectory() ? `${d.name}/` : d.name).sort();
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: match.name, dir: confined.relPosix, entries },
          null,
          2
        )
      };
    }
    const prefix = confined.relPosix === "." ? "" : `${confined.relPosix}/`;
    const body = entries.length > 0 ? entries.map((e) => `- ${prefix}${e}`).join("\n") : "(empty directory)";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `<skill_dir name="${match.name}" path="${confined.relPosix}">
${body}
</skill_dir>`
    };
  }
  const decoded = readDecodedTextFile(confined.absPath, `${match.name}/${confined.relPosix}`);
  let content = decoded.text.replace(
    /\$\{(?:GWH_SKILL_DIR|CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR|HARNESS_SKILL_DIR)\}/g,
    skillDirPosix
  );
  let rangeNote = "";
  if (options?.offset !== void 0 || options?.limit !== void 0) {
    const lines = content.split("\n");
    const startIdx = Math.max(0, (options.offset ?? 1) - 1);
    const endIdx = options.limit ? Math.min(lines.length, startIdx + options.limit) : lines.length;
    content = lines.slice(startIdx, endIdx).map((line, i) => `${startIdx + i + 1}	${line}`).join("\n");
    rangeNote = ` lines="${startIdx + 1}-${endIdx}/${lines.length}"`;
  }
  let truncated = false;
  if (utf8Bytes(content) > MAX_INSPECT_BYTES) {
    content = `${truncateUtf8(content, MAX_INSPECT_BYTES - 128)}

... [Truncated at 100KB cap; pass --offset / --limit to paginate]`;
    truncated = true;
  }
  const wrapped = `<skill_file name="${match.name}" file="${confined.relPosix}"${rangeNote}>
${content.trimEnd()}
</skill_file>`;
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          name: match.name,
          file: confined.relPosix,
          truncated,
          content: wrapped
        },
        null,
        2
      )
    };
  }
  return { exitCode: EXIT_CODES.OK, stdout: wrapped };
}
async function handleSkills(args, ctx) {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  if (sub === "list") {
    const verbose = hasFlag(rest, "--verbose", "-v");
    const budgetRaw = extractFlagValue(rest, "--budget");
    const budget = budgetRaw ? Number.parseInt(budgetRaw, 10) : ctx.config.budgets.skillCatalogBytes;
    const effectiveBudget = Number.isFinite(budget) && budget > 0 ? budget : ctx.config.budgets.skillCatalogBytes;
    const skills = discoverSkills(ctx.cwd, ctx.globalHome);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ count: skills.length, skills }, null, 2)
      };
    }
    const catalog = formatBudgetedSkillCatalog(skills, effectiveBudget, { verbose });
    return { exitCode: EXIT_CODES.OK, stdout: catalog.text };
  }
  if (sub === "search") {
    const maxRaw = extractFlagValue(rest, "--max") ?? extractFlagValue(rest, "--limit");
    const maxResults = maxRaw ? Math.max(1, Number.parseInt(maxRaw, 10) || DEFAULT_SEARCH_LIMIT) : DEFAULT_SEARCH_LIMIT;
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--max", "--limit"]));
    const query = positionals.join(" ").trim();
    if (!query) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills search <query> [--max 8]"
      };
    }
    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const hits = searchSkillsCatalog(query, catalog, maxResults);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            query,
            count: hits.length,
            results: hits.map((h) => ({
              name: h.skill.name,
              score: h.score,
              description: h.skill.description,
              path: h.skill.displayPath
            }))
          },
          null,
          2
        )
      };
    }
    if (hits.length === 0) {
      const suggestions = suggestClosestNames(
        query,
        catalog.map((s) => s.name),
        3,
        5
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `No skills matched "${query}".${hint}`
      };
    }
    const lines = hits.map((h) => {
      const desc = h.skill.description.replace(/\s+/g, " ").trim();
      const shortDesc = desc.length > 160 ? `${desc.slice(0, 159)}\u2026` : desc;
      return `- ${h.skill.name} [score=${h.score}]: ${shortDesc} (${h.skill.displayPath})`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: [`Matched ${hits.length} skill(s) for "${query}":`, ...lines].join("\n")
    };
  }
  if (sub === "inspect") {
    const fileFlag = extractFlagValue(rest, "--file", "-f");
    const offsetRaw = extractFlagValue(rest, "--offset");
    const limitRaw = extractFlagValue(rest, "--limit");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--file", "-f", "--offset", "--limit"]));
    const targetName = positionals[0]?.trim();
    if (!targetName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills inspect <name> [--file <relpath>]"
      };
    }
    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match = catalog.find((s) => s.name === targetName) ?? catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());
    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : " Run `gwh skills list` or `gwh skills search <query>` to browse available skills.";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`
      };
    }
    if (fileFlag) {
      const offset = offsetRaw ? Math.max(1, Number.parseInt(offsetRaw, 10) || 1) : void 0;
      const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 200) : void 0;
      return readConfinedSkillResource(match, fileFlag, ctx, { offset, limit });
    }
    const decoded = readDecodedTextFile(match.skillFilePath, match.displayPath);
    const skillDirPosix = match.skillDir.replace(/\\/g, "/");
    let body = stripMarkdownFrontmatter(decoded.text).replace(
      /\$\{(?:GWH_SKILL_DIR|CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR|HARNESS_SKILL_DIR|SKILL_DIR)\}/g,
      skillDirPosix
    ).trim();
    if (fs15.existsSync(path16.join(match.skillDir, "GWH_ADAPTATION.md")) && !body.includes("GWH Local Runtime Note")) {
      const runtimeBanner = `> **GWH Local Runtime Note**: Run this skill's scripts locally via PowerShell using \`python\` (not \`python3\`; never Cloud Sandbox). Read sibling docs via \`skills read ${match.name} <relpath>\`. Full notes in \`GWH_ADAPTATION.md\` under \`${skillDirPosix}\`.

`;
      body = `${runtimeBanner}${body}`;
    }
    let truncated = false;
    if (utf8Bytes(body) > MAX_INSPECT_BYTES) {
      body = `${truncateUtf8(body, MAX_INSPECT_BYTES - 140)}

... [Truncated at 100KB cap; read sibling files via \`gwh skills read ${match.name} <relpath>\`]`;
      truncated = true;
    }
    let siblingNote = "";
    try {
      const siblings = fs15.readdirSync(match.skillDir, { withFileTypes: true }).filter((d) => d.name !== "SKILL.md" && !SKIP_SCAN_DIRS.has(d.name) && !d.isSymbolicLink()).map((d) => d.isDirectory() ? `${d.name}/` : d.name).sort();
      if (siblings.length > 0) {
        siblingNote = `

<!-- sibling resources in ${match.name}: ${siblings.join(", ")} \u2014 read with \`gwh skills read ${match.name} <relpath>\` -->`;
      }
    } catch {
    }
    const wrapped = `<skill_content name="${match.name}" dir="${skillDirPosix}">
${body}${siblingNote}
</skill_content>`;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            dir: skillDirPosix,
            path: match.displayPath,
            truncated,
            content: wrapped
          },
          null,
          2
        )
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: wrapped };
  }
  if (sub === "read") {
    const offsetRaw = extractFlagValue(rest, "--offset");
    const limitRaw = extractFlagValue(rest, "--limit");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--offset", "--limit"]));
    const targetName = positionals[0]?.trim();
    const relPath = positionals[1]?.trim();
    if (!targetName || !relPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills read <name> <relpath> [--offset N] [--limit N]"
      };
    }
    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match = catalog.find((s) => s.name === targetName) ?? catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());
    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : " Run `gwh skills list` to browse available skills.";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`
      };
    }
    const offset = offsetRaw ? Math.max(1, Number.parseInt(offsetRaw, 10) || 1) : void 0;
    const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 200) : void 0;
    return readConfinedSkillResource(match, relPath, ctx, { offset, limit });
  }
  if (sub === "validate") {
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set());
    const explicitRoot = positionals[0];
    const checkAll = hasFlag(rest, "--all");
    const rootsToScan = [];
    if (explicitRoot) {
      const absTarget = path16.isAbsolute(explicitRoot) ? path16.resolve(explicitRoot) : resolveWorkspacePath(ctx.cwd, explicitRoot).absPath;
      if (!fs15.existsSync(absTarget)) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Skill root not found: ${explicitRoot}`
        };
      }
      rootsToScan.push({ dir: absTarget, source: "custom" });
    } else {
      const wsHarness = path16.join(path16.resolve(ctx.cwd), ".harness", "skills");
      const wsSkills = path16.join(path16.resolve(ctx.cwd), "skills");
      if (fs15.existsSync(wsHarness)) rootsToScan.push({ dir: wsHarness, source: "workspace-harness" });
      if (fs15.existsSync(wsSkills)) rootsToScan.push({ dir: wsSkills, source: "workspace" });
      if (checkAll || rootsToScan.length === 0) {
        const globalSkills = path16.join(path16.resolve(ctx.globalHome), "skills");
        if (fs15.existsSync(globalSkills)) rootsToScan.push({ dir: globalSkills, source: "global" });
      }
    }
    const allSkills = [];
    const issues = [];
    for (const root of rootsToScan) {
      const scanned = scanSkillRoot(root.dir, root.source, ctx.cwd, ctx.globalHome);
      for (const errMsg of scanned.errors) {
        issues.push({ severity: "error", skill: "<scan>", path: root.dir, message: errMsg });
      }
      allSkills.push(...scanned.skills);
    }
    const seenNames = /* @__PURE__ */ new Map();
    for (const skill of allSkills) {
      const key = skill.name.toLowerCase();
      if (seenNames.has(key)) {
        issues.push({
          severity: "error",
          skill: skill.name,
          path: skill.displayPath,
          message: `Duplicate skill name "${skill.name}" (already defined at ${seenNames.get(key)}).`
        });
      } else {
        seenNames.set(key, skill.displayPath);
      }
      issues.push(...validateSkillEntry(skill));
    }
    const errors = issues.filter((i) => i.severity === "error");
    const warnings = issues.filter((i) => i.severity === "warning");
    if (ctx.json) {
      return {
        exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            checked: allSkills.length,
            errors: errors.length,
            warnings: warnings.length,
            issues
          },
          null,
          2
        )
      };
    }
    const lines = [
      `Validated ${allSkills.length} skill(s): ${errors.length} error(s), ${warnings.length} warning(s).`
    ];
    for (const issue of errors) {
      lines.push(`[ERROR] ${issue.skill} (${issue.path}): ${issue.message}`);
    }
    for (const issue of warnings) {
      lines.push(`[WARN]  ${issue.skill} (${issue.path}): ${issue.message}`);
    }
    return {
      exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: lines.join("\n")
    };
  }
  if (sub === "import") {
    const toScope = (extractFlagValue(rest, "--to") ?? "").toLowerCase();
    const fromLocalOffice = hasFlag(rest, "--from-local-office");
    const sourceRootFlag = extractFlagValue(rest, "--source-root");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--to", "--source-root", "--name"]));
    if (fromLocalOffice) {
      const targetRoot2 = toScope === "workspace" ? path16.join(path16.resolve(ctx.cwd), ".harness", "skills") : path16.join(path16.resolve(ctx.globalHome), "skills");
      const result = syncLocalOfficeSkills(targetRoot2, sourceRootFlag);
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(result, null, 2) };
      }
      const lines = [
        `Synced ${result.synced.length} local office skill(s) into ${result.targetRoot.replace(/\\/g, "/")}:`,
        result.synced.length > 0 ? `  Synced: ${result.synced.join(", ")}` : "  Synced: (none)"
      ];
      if (result.missing.length > 0) {
        lines.push(`  Not found in ${result.sourceRoot.replace(/\\/g, "/")}: ${result.missing.join(", ")}`);
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
    }
    const srcArg = positionals[0];
    if (!srcArg) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills import <sourcePath> [--to global|workspace] | gwh skills import --from-local-office"
      };
    }
    const absSource = path16.resolve(ctx.cwd, srcArg);
    if (!fs15.existsSync(absSource)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Source skill path not found: ${srcArg}`
      };
    }
    const srcSkillMd = fs15.statSync(absSource).isDirectory() ? path16.join(absSource, "SKILL.md") : absSource;
    const srcDir = fs15.statSync(absSource).isDirectory() ? absSource : path16.dirname(absSource);
    if (!fs15.existsSync(srcSkillMd)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Source directory does not contain SKILL.md: ${srcDir}`
      };
    }
    const rawSkill = fs15.readFileSync(srcSkillMd, "utf8");
    const fm = parseSkillFrontmatter(rawSkill);
    const overrideName = extractFlagValue(rest, "--name");
    const targetName = (overrideName || fm.name || path16.basename(srcDir)).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!targetName || !KEBAB_CASE_RE.test(targetName)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid target skill name: "${targetName}".`
      };
    }
    const targetRoot = toScope === "global" ? path16.join(path16.resolve(ctx.globalHome), "skills") : path16.join(path16.resolve(ctx.cwd), ".harness", "skills");
    const dstDir = path16.join(targetRoot, targetName);
    const copiedCount = copyDirectorySafe(srcDir, dstDir);
    const dstSkillMd = path16.join(dstDir, "SKILL.md");
    const preservedUpstream = hasUpstreamIntegrityGuard(dstDir);
    if (preservedUpstream) {
      atomicWriteTextSync(
        path16.join(dstDir, "GWH_ADAPTATION.md"),
        buildOfficeAdaptationNote(targetName),
        "utf-8",
        "\n"
      );
    } else {
      const rewritten = rewriteLegacyToolRefs(
        rewriteHardcodedGeminiSkillPaths(fs15.readFileSync(dstSkillMd, "utf8"), targetName)
      );
      atomicWriteTextSync(dstSkillMd, rewritten, "utf-8", "\n");
    }
    const displayDst = formatDisplayLocation(ctx.cwd, ctx.globalHome, dstDir);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: targetName, target: displayDst, filesCopied: copiedCount, preservedUpstream },
          null,
          2
        )
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: preservedUpstream ? `Imported skill "${targetName}" to ${displayDst} (${copiedCount} file(s), SKILL.md preserved verbatim for upstream integrity guard; added GWH_ADAPTATION.md).` : `Imported skill "${targetName}" to ${displayDst} (${copiedCount} file(s), legacy tool references rewritten in SKILL.md).`
    };
  }
  if (sub === "export-zip") {
    const outArg = extractFlagValue(rest, "--out", "-o");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--out", "-o"]));
    const targetName = positionals[0]?.trim();
    if (!targetName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills export-zip <name> [--out <zipPath>]"
      };
    }
    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match = catalog.find((s) => s.name === targetName) ?? catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());
    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`
      };
    }
    const { entries, excludedCodeFiles, truncatedCount } = collectZipSkillEntries(match.skillDir);
    if (entries.length === 0 || !entries.some((e) => e.name === "SKILL.md")) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Skill "${match.name}" has no exportable SKILL.md.`
      };
    }
    const defaultOut = `${match.name}-skill.zip`;
    const resolvedOut = resolveWorkspacePath(ctx.cwd, outArg ?? defaultOut);
    writeZipFile(resolvedOut.absPath, entries);
    const stat2 = fs15.statSync(resolvedOut.absPath);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            outPath: resolvedOut.displayPath,
            bytes: stat2.size,
            includedFiles: entries.length,
            excludedCodeFiles,
            truncatedCount
          },
          null,
          2
        )
      };
    }
    const lines = [
      `Exported "${match.name}" to ${resolvedOut.displayPath} (${stat2.size} bytes, ${entries.length} file(s)).`
    ];
    if (excludedCodeFiles.length > 0) {
      lines.push(`Excluded ${excludedCodeFiles.length} unsupported code entry(s): ${excludedCodeFiles.slice(0, 8).join(", ")}${excludedCodeFiles.length > 8 ? " \u2026" : ""}`);
    }
    if (truncatedCount > 0) {
      lines.push(`Warning: capped at ${MAX_ZIP_FILES} files (${truncatedCount} additional files omitted).`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown skills subcommand: "${sub}". Available: list, search, inspect, read, validate, import, export-zip`
  };
}
function discoverWorkflows(cwd, globalHome) {
  const roots = [
    { dir: path16.join(path16.resolve(cwd), "workflows"), source: "workspace" },
    { dir: path16.join(path16.resolve(cwd), ".harness", "workflows"), source: "workspace" },
    { dir: path16.join(path16.resolve(globalHome), "workflows"), source: "global" }
  ];
  const seen = /* @__PURE__ */ new Set();
  const results = [];
  for (const root of roots) {
    if (!fs15.existsSync(root.dir)) continue;
    let entries;
    try {
      entries = fs15.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
      const fullPath = path16.join(root.dir, entry.name);
      try {
        const lst = fs15.lstatSync(fullPath);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        const content = fs15.readFileSync(fullPath, "utf8");
        const fm = parseSkillFrontmatter(content);
        const baseName = entry.name.slice(0, -3);
        const name = fm.name || baseName;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          name,
          description: fm.description || fm.descriptionsZhHans || "(no description)",
          argumentHint: fm.argumentHint,
          skills: fm.skills ?? [],
          filePath: fullPath,
          displayPath: formatDisplayLocation(cwd, globalHome, fullPath),
          source: root.source
        });
      } catch {
      }
    }
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}
function splitArgTokens(argString) {
  const tokens = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < argString.length; i += 1) {
    const ch = argString[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}
function renderWorkflowTemplate(templateBody, argString) {
  const tokens = splitArgTokens(argString);
  let rendered = templateBody.replace(/\$ARGUMENTS\b/g, () => argString);
  rendered = rendered.replace(/\$([1-9])\b/g, (_match, digit) => {
    const idx = Number.parseInt(digit, 10) - 1;
    return tokens[idx] ?? "";
  });
  return rendered.trim();
}
async function handleWorkflows(args, ctx) {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  if (sub === "list") {
    const workflows = discoverWorkflows(ctx.cwd, ctx.globalHome);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ count: workflows.length, workflows }, null, 2)
      };
    }
    if (workflows.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no workflows found under `workflows/` or `~/.gwh/workflows/`)"
      };
    }
    const lines = workflows.map((w) => {
      const hint = w.argumentHint ? ` [${w.argumentHint}]` : "";
      return `- ${w.name}${hint}: ${w.description} (${w.displayPath})`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: [`Available Workflows (${workflows.length}):`, ...lines].join("\n")
    };
  }
  if (sub === "render") {
    const argsFlag = extractFlagValue(rest, "--args");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--args"]));
    const rawName = positionals[0]?.trim();
    if (!rawName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Usage: gwh workflows render <name> [--args "..."]'
      };
    }
    const targetName = rawName.endsWith(".md") ? rawName.slice(0, -3) : rawName;
    const workflows = discoverWorkflows(ctx.cwd, ctx.globalHome);
    const match = workflows.find((w) => w.name === targetName) ?? workflows.find((w) => w.name.toLowerCase() === targetName.toLowerCase());
    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        workflows.map((w) => w.name),
        2,
        5
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Workflow not found: "${targetName}".${hint}`
      };
    }
    const argString = argsFlag ?? positionals.slice(1).join(" ");
    const rawContent = fs15.readFileSync(match.filePath, "utf8");
    const body = stripMarkdownFrontmatter(rawContent);
    const rendered = renderWorkflowTemplate(body, argString);
    const headerLines = [`<!-- workflow: ${match.name} (${match.displayPath}) -->`];
    if (match.skills.length > 0) {
      headerLines.push(`<!-- recommended skills: ${match.skills.join(", ")} -->`);
    }
    const output = `${headerLines.join("\n")}

${rendered}`;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            path: match.displayPath,
            skills: match.skills,
            args: argString,
            rendered: output
          },
          null,
          2
        )
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: output };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown workflows subcommand: "${sub}". Available: list, render`
  };
}
var skillsCommands = {
  skills: handleSkills,
  workflows: handleWorkflows
};

// src/commands/lifecycle.ts
var OFFICE_SKILL_SET = new Set(LOCAL_OFFICE_SKILLS);
var SKIP_COPY_NAMES = /* @__PURE__ */ new Set([
  ".git",
  "__pycache__",
  "node_modules",
  ".DS_Store",
  "Thumbs.db"
]);
var FALLBACK_GEMINI_MD = `# GEMINI.md \u2014 Workspace Harness Router

This **Connected Workspace** uses **Gemini Web Harness** via its self-contained workspace CLI:
\`node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs <cmd>\`

## Quick Entry
- Start by running \`Set-Location "<workspace>"; node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs boot\` (or pass the full path \`node --no-warnings=ExperimentalWarning "<workspace>\\.harness\\bin\\gwh.mjs" boot\`).
- Prefer \`.\\.harness\\bin\\gwh.mjs\` for local file edits, search, state, and verification; pass multiline or UTF-8 JSON payloads via \`--args-file <path>\`.
- Load local skills on demand via \`skills search\` -> \`skills inspect <name>\` -> \`skills read <name> <relpath>\`; render workflows via \`workflows render <debug|review|verify|handoff>\`.

## Workspace Pointers
- \`.harness/config.json\` \u2014 verification commands and harness budgets
- \`.harness/memory/MEMORY.md\` \u2014 cross-session project facts (\`memory list\`)
- \`.harness/working-memory/\` \u2014 active task \`spec.md\` + \`evidence.md\` (\`wm list\`)
`;
var STARTER_MEMORY_MD = `# Project Memory Index

> One-line pointers to durable cross-session facts (max 200 lines). Read the linked file before acting on it; always verify remembered facts against current workspace files.
`;
function sameNormalizedPath(a, b) {
  const pa = path17.resolve(a);
  const pb = path17.resolve(b);
  return process.platform === "win32" ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}
function copyDirRecursiveSafe(srcDir, dstDir) {
  if (!fs16.existsSync(srcDir) || sameNormalizedPath(srcDir, dstDir)) return 0;
  fs16.mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const entry of fs16.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_COPY_NAMES.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const srcPath = path17.join(srcDir, entry.name);
    const dstPath = path17.join(dstDir, entry.name);
    let lst;
    try {
      lst = fs16.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      count += copyDirRecursiveSafe(srcPath, dstPath);
    } else if (lst.isFile()) {
      const ext = path17.extname(entry.name).toLowerCase();
      if (ext === ".pyc" || ext === ".pyo") continue;
      fs16.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}
function resolveEngineRoot(cwd) {
  const candidates = [];
  if (import.meta.url.startsWith("file:")) {
    const thisFile = fileURLToPath2(import.meta.url);
    const thisDir = path17.dirname(thisFile);
    candidates.push(
      path17.resolve(thisDir, ".."),
      // dist/gwh.mjs -> repo root
      path17.resolve(thisDir, "..", "..")
      // src/commands/lifecycle.ts -> repo root
    );
  }
  candidates.push(path17.resolve(cwd));
  for (const candidate of candidates) {
    if (fs16.existsSync(path17.join(candidate, "dist", "gwh.mjs"))) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (fs16.existsSync(path17.join(candidate, "skills")) || fs16.existsSync(path17.join(candidate, "templates"))) {
      return candidate;
    }
  }
  return path17.resolve(cwd);
}
function detectGlobalNpmBinDir() {
  try {
    const res = spawnSync4("npm", ["prefix", "-g"], {
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 8e3,
      windowsHide: true
    });
    if (res.status !== 0) return null;
    const prefix = (res.stdout ?? "").trim();
    if (!prefix) return null;
    return process.platform === "win32" ? prefix : path17.join(prefix, "bin");
  } catch {
    return null;
  }
}
function appendLinesIdempotently(filePath, entries, headerComment) {
  const dir = path17.dirname(filePath);
  fs16.mkdirSync(dir, { recursive: true });
  const existingRaw = fs16.existsSync(filePath) ? fs16.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n") : "";
  const existingLines = new Set(
    existingRaw.split("\n").map((l) => l.trim()).filter(Boolean)
  );
  const added = entries.filter((entry) => !existingLines.has(entry.trim()));
  if (added.length === 0) {
    return { added: [] };
  }
  let next = existingRaw;
  if (next.length > 0 && !next.endsWith("\n")) {
    next += "\n";
  }
  if (headerComment && !existingRaw.includes(headerComment)) {
    next += `${next.length > 0 ? "\n" : ""}${headerComment}
`;
  }
  next += `${added.join("\n")}
`;
  atomicWriteTextSync(filePath, next, "utf-8", "\n");
  return { added };
}
function resolveGitExcludeFile(targetDir) {
  const dotGit = path17.join(targetDir, ".git");
  if (!fs16.existsSync(dotGit)) return null;
  try {
    const st = fs16.statSync(dotGit);
    if (st.isDirectory()) {
      return path17.join(dotGit, "info", "exclude");
    }
    if (st.isFile()) {
      const content = fs16.readFileSync(dotGit, "utf8").trim();
      const match = /^gitdir:\s*(.+)$/i.exec(content);
      if (match) {
        const gitDir = path17.resolve(targetDir, match[1].trim());
        return path17.join(gitDir, "info", "exclude");
      }
    }
  } catch {
    return null;
  }
  return null;
}
function runGitSafe(cwd, gitArgs) {
  try {
    const res = spawnSync4("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 4e3,
      windowsHide: true
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}
async function handleInstall(args, ctx) {
  const globalHomeArg = extractFlagValue(args, "--global-home");
  const shimDirArg = extractFlagValue(args, "--shim-dir");
  const sourceDirArg = extractFlagValue(args, "--source-dir");
  const officeSourceArg = extractFlagValue(args, "--office-source");
  const syncOffice = hasFlag(args, "--sync-office");
  const skipShim = hasFlag(args, "--skip-shim");
  const globalHome = globalHomeArg ? path17.resolve(ctx.cwd, globalHomeArg) : path17.resolve(ctx.globalHome);
  const sourceRoot = sourceDirArg ? path17.resolve(ctx.cwd, sourceDirArg) : resolveEngineRoot(ctx.cwd);
  const srcBundle = path17.join(sourceRoot, "dist", "gwh.mjs");
  if (!fs16.existsSync(srcBundle)) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: `Built CLI bundle not found at ${srcBundle}. Run \`npm run build\` first.`
    };
  }
  fs16.mkdirSync(path17.join(globalHome, "dist"), { recursive: true });
  const dstBundle = path17.join(globalHome, "dist", "gwh.mjs");
  if (!sameNormalizedPath(srcBundle, dstBundle)) {
    atomicWriteBufferSync(dstBundle, fs16.readFileSync(srcBundle));
  }
  const copiedSkills = copyDirRecursiveSafe(
    path17.join(sourceRoot, "skills"),
    path17.join(globalHome, "skills")
  );
  const copiedWorkflows = copyDirRecursiveSafe(
    path17.join(sourceRoot, "workflows"),
    path17.join(globalHome, "workflows")
  );
  const copiedTemplates = copyDirRecursiveSafe(
    path17.join(sourceRoot, "templates"),
    path17.join(globalHome, "templates")
  );
  const srcZip = path17.join(sourceRoot, "dist", "gwh-activation-skill.zip");
  const dstZip = path17.join(globalHome, "dist", "gwh-activation-skill.zip");
  const activationSkillMdCandidates = [
    path17.join(sourceRoot, "templates", "activation-skill", "SKILL.md"),
    path17.join(globalHome, "templates", "activation-skill", "SKILL.md")
  ];
  const activationSkillMd = activationSkillMdCandidates.find((p) => fs16.existsSync(p));
  let activationZipReady = false;
  if (fs16.existsSync(srcZip)) {
    if (!sameNormalizedPath(srcZip, dstZip)) {
      atomicWriteBufferSync(dstZip, fs16.readFileSync(srcZip));
    }
    activationZipReady = true;
  } else if (activationSkillMd) {
    const skillBuf = fs16.readFileSync(activationSkillMd);
    writeZipFile(dstZip, [{ name: "SKILL.md", data: skillBuf }]);
    if (!sameNormalizedPath(srcZip, dstZip)) {
      writeZipFile(srcZip, [{ name: "SKILL.md", data: skillBuf }]);
    }
    activationZipReady = true;
  }
  const writtenShims = [];
  let shimWarning;
  if (!skipShim) {
    const resolvedShimDir = shimDirArg ? path17.resolve(ctx.cwd, shimDirArg) : detectGlobalNpmBinDir();
    if (!resolvedShimDir) {
      shimWarning = "Could not detect global npm bin directory (`npm prefix -g`); pass `--shim-dir <dir>` to write shims.";
    } else {
      fs16.mkdirSync(resolvedShimDir, { recursive: true });
      const winBundlePath = dstBundle.replace(/\//g, "\\");
      const cmdShimPath = path17.join(resolvedShimDir, "gwh.cmd");
      const ps1ShimPath = path17.join(resolvedShimDir, "gwh.ps1");
      const cmdBody = `@echo off\r
node --no-warnings=ExperimentalWarning "${winBundlePath}" %*\r
`;
      const ps1Body = [
        "#!/usr/bin/env pwsh",
        "$__gwhPrevOutEnc = $OutputEncoding",
        "$__gwhPrevConOutEnc = $null",
        "$__gwhPrevConInEnc = $null",
        "$__gwhUtf8NoBom = [System.Text.UTF8Encoding]::new($false)",
        "$__gwhExitCode = 0",
        "try {",
        "  $OutputEncoding = $__gwhUtf8NoBom",
        "  try { $__gwhPrevConOutEnc = [Console]::OutputEncoding; [Console]::OutputEncoding = $__gwhUtf8NoBom } catch {}",
        "  try { $__gwhPrevConInEnc = [Console]::InputEncoding; [Console]::InputEncoding = $__gwhUtf8NoBom } catch {}",
        "  if ($MyInvocation.ExpectingInput) {",
        '    $__gwhPiped = @($input) -join "`n"',
        `    $__gwhPiped | & node --no-warnings=ExperimentalWarning "${winBundlePath}" @args`,
        "  } else {",
        `    & node --no-warnings=ExperimentalWarning "${winBundlePath}" @args`,
        "  }",
        "  $__gwhExitCode = $LASTEXITCODE",
        "} finally {",
        "  $OutputEncoding = $__gwhPrevOutEnc",
        "  if ($null -ne $__gwhPrevConOutEnc) { try { [Console]::OutputEncoding = $__gwhPrevConOutEnc } catch {} }",
        "  if ($null -ne $__gwhPrevConInEnc) { try { [Console]::InputEncoding = $__gwhPrevConInEnc } catch {} }",
        "}",
        "exit $__gwhExitCode",
        ""
      ].join("\r\n");
      atomicWriteBufferSync(cmdShimPath, Buffer.from(cmdBody, "utf8"));
      atomicWriteBufferSync(ps1ShimPath, Buffer.from(ps1Body, "utf8"));
      writtenShims.push(cmdShimPath, ps1ShimPath);
      if (process.platform !== "win32") {
        const shShimPath = path17.join(resolvedShimDir, "gwh");
        const shBody = `#!/usr/bin/env sh
exec node --no-warnings=ExperimentalWarning "${dstBundle}" "$@"
`;
        atomicWriteBufferSync(shShimPath, Buffer.from(shBody, "utf8"));
        fs16.chmodSync(shShimPath, 493);
        writtenShims.push(shShimPath);
      }
    }
  }
  const officeSync = syncOffice ? syncLocalOfficeSkills(path17.join(globalHome, "skills"), officeSourceArg) : void 0;
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          globalHome: globalHome.replace(/\\/g, "/"),
          bundle: dstBundle.replace(/\\/g, "/"),
          activationZip: activationZipReady ? dstZip.replace(/\\/g, "/") : null,
          copiedFiles: {
            skills: copiedSkills,
            workflows: copiedWorkflows,
            templates: copiedTemplates
          },
          shims: writtenShims.map((p) => p.replace(/\\/g, "/")),
          shimWarning: shimWarning ?? null,
          officeSync: officeSync ?? null
        },
        null,
        2
      ),
      suppressReminders: true
    };
  }
  const lines = [
    `Installed gwh to Global Home: ${globalHome.replace(/\\/g, "/")}`,
    `- Engine bundle: ${dstBundle.replace(/\\/g, "/")}`,
    `- Copied assets: skills (${copiedSkills} files), workflows (${copiedWorkflows} files), templates (${copiedTemplates} files)`,
    `- Activation Skill ZIP: ${activationZipReady ? dstZip.replace(/\\/g, "/") : "(not generated \u2014 templates/activation-skill/SKILL.md not found)"}`
  ];
  if (writtenShims.length > 0) {
    lines.push(`- Global shims: ${writtenShims.map((s) => s.replace(/\\/g, "/")).join(", ")}`);
  } else if (skipShim) {
    lines.push("- Global shims: skipped (--skip-shim)");
  } else if (shimWarning) {
    lines.push(`- Warning: ${shimWarning}`);
  }
  if (officeSync) {
    lines.push(
      `- Office skills synced (${officeSync.synced.length}): ${officeSync.synced.join(", ") || "(none)"}`
    );
    if (officeSync.missing.length > 0) {
      lines.push(`  (missing in ${officeSync.sourceRoot.replace(/\\/g, "/")}: ${officeSync.missing.join(", ")})`);
    }
  }
  return {
    exitCode: EXIT_CODES.OK,
    stdout: lines.join("\n"),
    suppressReminders: true
  };
}
function copySkillsOverlaySafe(srcSkillsDir, dstSkillsDir, includeOffice) {
  if (!fs16.existsSync(srcSkillsDir) || sameNormalizedPath(srcSkillsDir, dstSkillsDir)) return 0;
  fs16.mkdirSync(dstSkillsDir, { recursive: true });
  let copiedDirs = 0;
  for (const entry of fs16.readdirSync(srcSkillsDir, { withFileTypes: true })) {
    if (SKIP_COPY_NAMES.has(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (!includeOffice && OFFICE_SKILL_SET.has(entry.name.toLowerCase())) continue;
    const srcChild = path17.join(srcSkillsDir, entry.name);
    const dstChild = path17.join(dstSkillsDir, entry.name);
    if (!fs16.existsSync(path17.join(srcChild, "SKILL.md"))) continue;
    copyDirRecursiveSafe(srcChild, dstChild);
    copiedDirs += 1;
  }
  return copiedDirs;
}
async function handleInit(args, ctx) {
  const commitMode = hasFlag(args, "--commit");
  const thin = hasFlag(args, "--thin");
  const standaloneFlag = hasFlag(args, "--standalone");
  const withOffice = hasFlag(args, "--with-office");
  const force = hasFlag(args, "--force");
  const positionals = getPositionalArgs(args, /* @__PURE__ */ new Set());
  const targetDir = positionals[0] ? path17.resolve(ctx.cwd, positionals[0]) : path17.resolve(ctx.cwd);
  const selfContained = !thin || standaloneFlag;
  fs16.mkdirSync(targetDir, { recursive: true });
  const harnessDir = getHarnessDir(targetDir);
  const memoryDir = path17.join(harnessDir, "memory");
  const wmDir = path17.join(harnessDir, "working-memory");
  fs16.mkdirSync(memoryDir, { recursive: true });
  fs16.mkdirSync(wmDir, { recursive: true });
  const engineRoot = resolveEngineRoot(ctx.cwd);
  const created = [];
  const skipped = [];
  const geminiMdPath = path17.join(targetDir, "GEMINI.md");
  const templateCandidates = [
    path17.join(ctx.globalHome, "templates", "GEMINI.md"),
    path17.join(engineRoot, "templates", "GEMINI.md")
  ];
  const geminiTemplatePath = templateCandidates.find((p) => fs16.existsSync(p));
  const geminiContent = geminiTemplatePath ? fs16.readFileSync(geminiTemplatePath, "utf8") : FALLBACK_GEMINI_MD;
  if (force || !fs16.existsSync(geminiMdPath)) {
    atomicWriteTextSync(geminiMdPath, geminiContent, "utf-8", "\n");
    created.push("GEMINI.md");
  } else {
    skipped.push("GEMINI.md");
  }
  const configPath = path17.join(harnessDir, "config.json");
  if (force || !fs16.existsSync(configPath)) {
    atomicWriteTextSync(configPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}
`, "utf-8", "\n");
    created.push(".harness/config.json");
  } else {
    skipped.push(".harness/config.json");
  }
  const memoryIndexPath = path17.join(memoryDir, "MEMORY.md");
  if (force || !fs16.existsSync(memoryIndexPath)) {
    atomicWriteTextSync(memoryIndexPath, STARTER_MEMORY_MD, "utf-8", "\n");
    created.push(".harness/memory/MEMORY.md");
  } else {
    skipped.push(".harness/memory/MEMORY.md");
  }
  const gitkeepPath = path17.join(wmDir, ".gitkeep");
  if (force || !fs16.existsSync(gitkeepPath)) {
    atomicWriteTextSync(gitkeepPath, "", "utf-8", "\n");
    created.push(".harness/working-memory/.gitkeep");
  } else {
    skipped.push(".harness/working-memory/.gitkeep");
  }
  let copiedSkillsCount = 0;
  let copiedWorkflowsCount = 0;
  if (selfContained) {
    const bundleCandidates = [
      path17.join(ctx.globalHome, "dist", "gwh.mjs"),
      path17.join(engineRoot, "dist", "gwh.mjs")
    ];
    const srcBundle = bundleCandidates.find((p) => fs16.existsSync(p));
    if (!srcBundle) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Cannot create self-contained workspace overlay: dist/gwh.mjs not found in Global Home or repo (pass --thin to skip engine copy)."
      };
    }
    const dstStandalone = path17.join(harnessDir, "bin", "gwh.mjs");
    if (force || !fs16.existsSync(dstStandalone)) {
      atomicWriteBufferSync(dstStandalone, fs16.readFileSync(srcBundle));
      created.push(".harness/bin/gwh.mjs");
    } else {
      skipped.push(".harness/bin/gwh.mjs");
    }
    if (!thin) {
      const dstSkillsDir = path17.join(harnessDir, "skills");
      const skillRoots = [
        path17.join(engineRoot, "skills"),
        path17.join(ctx.globalHome, "skills")
      ].filter((dir, idx, arr) => fs16.existsSync(dir) && arr.findIndex((d) => sameNormalizedPath(d, dir)) === idx);
      for (const root of skillRoots) {
        copySkillsOverlaySafe(root, dstSkillsDir, withOffice);
      }
      if (fs16.existsSync(dstSkillsDir)) {
        copiedSkillsCount = fs16.readdirSync(dstSkillsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs16.existsSync(path17.join(dstSkillsDir, d.name, "SKILL.md"))).length;
        if (copiedSkillsCount > 0) created.push(`.harness/skills/ (${copiedSkillsCount} skills)`);
      }
      const dstWorkflowsDir = path17.join(harnessDir, "workflows");
      const workflowRoots = [
        path17.join(engineRoot, "workflows"),
        path17.join(ctx.globalHome, "workflows")
      ].filter((dir, idx, arr) => fs16.existsSync(dir) && arr.findIndex((d) => sameNormalizedPath(d, dir)) === idx);
      for (const root of workflowRoots) {
        copyDirRecursiveSafe(root, dstWorkflowsDir);
      }
      if (fs16.existsSync(dstWorkflowsDir)) {
        copiedWorkflowsCount = fs16.readdirSync(dstWorkflowsDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith(".md")).length;
        if (copiedWorkflowsCount > 0) created.push(`.harness/workflows/ (${copiedWorkflowsCount} workflows)`);
      }
    }
  }
  const excludeFile = resolveGitExcludeFile(targetDir);
  let gitMode = "non-git";
  let gitEntriesAdded = [];
  if (commitMode) {
    gitMode = "commit (.gitignore)";
    const gitignorePath = path17.join(targetDir, ".gitignore");
    const res = appendLinesIdempotently(
      gitignorePath,
      [".harness/state/"],
      "# Gemini Web Harness runtime state"
    );
    gitEntriesAdded = res.added;
  } else if (excludeFile) {
    gitMode = "stealth (.git/info/exclude)";
    const res = appendLinesIdempotently(
      excludeFile,
      ["GEMINI.md", ".harness/"],
      "# Gemini Web Harness (stealth overlay)"
    );
    gitEntriesAdded = res.added;
  }
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          targetDir: targetDir.replace(/\\/g, "/"),
          created,
          skipped,
          selfContained,
          standalone: selfContained,
          thin,
          withOffice,
          copiedSkillsCount,
          copiedWorkflowsCount,
          gitMode,
          gitEntriesAdded
        },
        null,
        2
      ),
      suppressReminders: true
    };
  }
  const nextBootCmd = selfContained ? "node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs boot" : "gwh boot";
  const lines = [
    `Initialized Gemini Web Harness ${selfContained ? "self-contained " : "thin "}overlay in ${targetDir.replace(/\\/g, "/")}`,
    `- Created: ${created.length > 0 ? created.join(", ") : "(none)"}`,
    ...skipped.length > 0 ? [`- Kept existing: ${skipped.join(", ")} (pass --force to overwrite)`] : [],
    `- Git mode: ${gitMode}${gitEntriesAdded.length > 0 ? ` (added: ${gitEntriesAdded.join(", ")})` : " (already configured)"}`,
    `- Next: run \`${nextBootCmd}\` on turn 1 of Gemini Web Task Mode.`
  ];
  return {
    exitCode: EXIT_CODES.OK,
    stdout: lines.join("\n"),
    suppressReminders: true
  };
}
function readCompactMemoryIndex(cwd, maxBytes) {
  const indexPath = path17.join(getHarnessDir(cwd), "memory", "MEMORY.md");
  if (!fs16.existsSync(indexPath)) {
    return "(no .harness/memory/MEMORY.md yet)";
  }
  const raw = fs16.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
  const pointerLines = raw.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim().length > 0 && !l.startsWith("#") && !l.startsWith(">"));
  if (pointerLines.length === 0) {
    return "(MEMORY.md exists \u2014 0 pointers yet)";
  }
  const joined = pointerLines.join("\n");
  if (utf8Bytes(joined) <= maxBytes) {
    return joined;
  }
  return `${truncateUtf8(joined, Math.max(120, maxBytes - 48))}
... (truncated; run \`gwh memory list\`)`;
}
function listActiveWmNames(cwd) {
  const wmDir = path17.join(getHarnessDir(cwd), "working-memory");
  if (!fs16.existsSync(wmDir)) return [];
  try {
    return fs16.readdirSync(wmDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.isSymbolicLink()).map((d) => d.name).sort();
  } catch {
    return [];
  }
}
async function handleBoot(args, ctx) {
  const budgetArg = extractFlagValue(args, "--budget");
  const parsedBudget = budgetArg ? Number.parseInt(budgetArg, 10) : ctx.config.budgets.bootBytes;
  const budget = Number.isFinite(parsedBudget) && parsedBudget >= 512 ? parsedBudget : 8e3;
  const cwdPosix = path17.resolve(ctx.cwd).replace(/\\/g, "/");
  const globalHomePosix = path17.resolve(ctx.globalHome).replace(/\\/g, "/");
  const insideWorkTree = runGitSafe(ctx.cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  let branch = null;
  let unbornRepo = false;
  if (insideWorkTree) {
    const revBranch = runGitSafe(ctx.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (revBranch) {
      branch = revBranch;
    } else {
      branch = runGitSafe(ctx.cwd, ["symbolic-ref", "--short", "HEAD"]) || "HEAD";
      unbornRepo = true;
    }
  }
  const rawStatus = insideWorkTree ? runGitSafe(ctx.cwd, ["status", "--short"]) ?? "" : "";
  const statusLines = rawStatus.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  let gitSummary;
  if (!insideWorkTree) {
    gitSummary = "not a git repository";
  } else {
    const branchTag = `branch \`${branch}\`${unbornRepo ? " (unborn)" : ""}`;
    if (statusLines.length === 0) {
      gitSummary = `${branchTag} (clean)`;
    } else {
      const shown = statusLines.slice(0, 8).join("; ");
      const more = statusLines.length > 8 ? ` (+${statusLines.length - 8} more)` : "";
      gitSummary = `${branchTag}, ${statusLines.length} changed: ${shown}${more}`;
    }
  }
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const inProgress = todos.find((t) => t.status === "in_progress");
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const wmTasks = listActiveWmNames(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);
  const lastVerify = loadVerifyLast(ctx.cwd);
  const todoLines = [];
  if (openTodos.length === 0) {
    todoLines.push(`- Todos: 0 open (${todos.length} completed)`);
  } else {
    todoLines.push(
      `- Todos: ${openTodos.length} open (${inProgress ? `in_progress: "${inProgress.content}"` : "none in_progress"})`
    );
    for (const item of openTodos.slice(0, 5)) {
      todoLines.push(`  - [${item.status === "in_progress" ? ">" : " "}] ${item.content}`);
    }
    if (openTodos.length > 5) {
      todoLines.push(`  - ... (+${openTodos.length - 5} more; run \`todo read\`)`);
    }
  }
  const memoryBlock = readCompactMemoryIndex(ctx.cwd, Math.min(700, Math.floor(budget * 0.12)));
  const hasLocalOverlayBin = fs16.existsSync(path17.join(getHarnessDir(ctx.cwd), "bin", "gwh.mjs"));
  const cliInvoke = hasLocalOverlayBin ? "node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs" : "gwh";
  const modeDisplay = hasLocalOverlayBin ? "Mode: self-contained (.harness)" : `Global: \`${globalHomePosix}\``;
  const jobsLine = jobsSummary.running.length > 0 || jobsSummary.unreadCompleted.length > 0 ? `- **Background Jobs**: ${jobsSummary.running.length} running, ${jobsSummary.unreadCompleted.length} unread completed (${[
    ...jobsSummary.running.map((j) => `${j.id}[${j.status}]`),
    ...jobsSummary.unreadCompleted.map((j) => `${j.id}[${j.status}:unread]`)
  ].slice(0, 4).join(", ")}) \u2014 inspect via \`job list|log\`` : `- **Background Jobs**: 0 running, 0 unread`;
  const headerSections = [
    `# GWH Boot \u2014 Preflight OK`,
    `- **Env**: \`${cwdPosix}\` | ${os3.platform()} ${os3.arch()} | Node ${process.version} | ${modeDisplay}`,
    `- **PowerShell 5.1 Guard**: BANNED \`bash\`, \`find\`, \`convert\`, \`&&\`, \`||\`, \`<<'EOF'\`, \`rm -rf\`, \`grep\`, \`python3\`. USE \`;\` + \`$LASTEXITCODE\`, \`--args-file <path>\`, \`python\`.`,
    `- **Contract**: Keep local text/file/cmd ops on \`${cliInvoke}\` (tip: \`$g = ".\\.harness\\bin\\gwh.mjs"\`) \u2014 avoid mixing native file tools + \`run_command\` in one turn (triggers \`sybill\` Struct error; if hit, stop retrying & ask user to reply "\u7EE7\u7EED"); **Cloud Sandbox BANNED**; Simplified Chinese; evidence-first (\`verify\`/\`evidence\`); verify assets via \`stat\`.`,
    "",
    `## CLI Quick Syntax`,
    `- Read/Intel: \`read <p>\` | \`grep <pat> [-U -o]\` | \`glob <pat>\` | \`outline <p> [--mode skeleton]\` | \`symbol <n> [--enclosing]\` | \`related <p>\` | \`slices\` | \`search\` | \`pack <p>\` | \`stat <p>\``,
    `- Edit/Patch: \`edit --args-file <f>\` | \`write <p> --args-file <f>\` | \`patch --args-file <f>\` | \`undo [--steps 1]\``,
    `- PTC/Exec/Jobs: \`ptc --args-file <f>\` (multi-step JS sandbox + \`tools.*\` + \`store/load\`) | \`run "<ps5>" [--bg|--soft-yield 60]\` | \`job list|status|log|stop\``,
    `- Verify/Media/State: \`verify [--assert <json>]\` | \`evidence\` | \`media info|check|sheet|thumb <dir>\` (view <=2 images/turn!) | \`todo\` | \`wm\` | \`memory\` | \`ctx\` | \`handoff\``,
    `- Skills/WF: \`skills search "<q>"\` -> \`skills inspect <name>\` -> \`skills read <name> <rel>\` | \`workflows render <name> --args "..."\``,
    "",
    `## Workspace State`,
    `- **Git**: ${gitSummary}`,
    ...todoLines,
    `- **Dirty Unverified Files**: ${dirtyFiles.length}${dirtyFiles.length > 0 ? ` (${dirtyFiles.slice(0, 5).join(", ")}${dirtyFiles.length > 5 ? " \u2026" : ""})` : ""}`,
    jobsLine,
    ...lastVerify ? [`- **Last Verify**: ${lastVerify.verdict} (tier=${lastVerify.reviewTier}, ${lastVerify.timestamp})`] : [],
    ...wmTasks.length > 0 ? [`- **Working Memory**: ${wmTasks.join(", ")} (\`wm show\`)`] : [],
    `- **Memory (\`.harness/memory/MEMORY.md\`)**:`,
    memoryBlock,
    "",
    `## Harness Skills Catalog`
  ].join("\n");
  const headerBytes = utf8Bytes(headerSections) + 2;
  const skills = discoverSkills(ctx.cwd, ctx.globalHome);
  const remainingForSkills = Math.max(256, budget - headerBytes);
  const catalog = formatBudgetedSkillCatalog(skills, remainingForSkills);
  let output = `${headerSections}
${catalog.text}
`;
  if (utf8Bytes(output) > budget) {
    const suffix = "\n... (boot output trimmed to budget; use `gwh skills search <query>`)\n";
    output = `${truncateUtf8(output, Math.max(64, budget - utf8Bytes(suffix)))}${suffix}`;
  }
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          preflight: "OK",
          cwd: cwdPosix,
          mode: hasLocalOverlayBin ? "self-contained" : "global",
          ...hasLocalOverlayBin ? {} : { globalHome: globalHomePosix },
          budgetBytes: budget,
          actualBytes: utf8Bytes(output),
          gitBranch: branch,
          dirtyFilesCount: dirtyFiles.length,
          openTodosCount: openTodos.length,
          runningJobsCount: jobsSummary.running.length,
          unreadJobsCount: jobsSummary.unreadCompleted.length,
          lastVerifyVerdict: lastVerify?.verdict ?? null,
          skillsCount: skills.length,
          catalogDegraded: catalog.degraded,
          markdown: output
        },
        null,
        2
      ),
      suppressReminders: true
    };
  }
  return {
    exitCode: EXIT_CODES.OK,
    stdout: output,
    suppressReminders: true
  };
}
var lifecycleCommands = {
  install: handleInstall,
  init: handleInit,
  boot: handleBoot
};

// src/commands/ptc.ts
import crypto7 from "node:crypto";
import fs18 from "node:fs";
import path19 from "node:path";
import vm from "node:vm";

// src/utils/return-spill.ts
import crypto6 from "node:crypto";
import fs17 from "node:fs";
import path18 from "node:path";
var PTC_RETURN_NOTICE_RESERVE_BYTES = 1024;
var NOTICE_PATHS = 3;
var NOTICE_PATH_CHARS = 120;
function createHarnessPtcArtifactWriter(cwd) {
  return async (input) => {
    const artifactsDir = getArtifactsDir(cwd);
    fs17.mkdirSync(artifactsDir, { recursive: true });
    const ts = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const rand = crypto6.randomBytes(3).toString("hex");
    const artifactId = `ptc-${ts}-${rand}`;
    const artifactPath = path18.join(artifactsDir, `${artifactId}.json`);
    const body = input.text.endsWith("\n") ? input.text : `${input.text}
`;
    atomicWriteBufferSync(artifactPath, Buffer.from(body, "utf8"));
    return {
      reference: toDisplayPath(cwd, artifactPath),
      metadata: { artifactId }
    };
  };
}
async function spillPtcReturnValue(call, valueJson, write) {
  let text = valueJson;
  try {
    text = JSON.stringify(JSON.parse(valueJson), null, 2);
  } catch {
  }
  try {
    const artifact = await write({
      sessionId: call.sessionId,
      turnId: call.turnId,
      toolCallId: call.toolCallId ?? "unknown",
      toolName: "ptc",
      text,
      originalBytes: utf8Bytes2(text),
      sensitive: false
    });
    const artifactId = typeof artifact.metadata?.artifactId === "string" ? artifact.metadata.artifactId : void 0;
    return {
      path: artifact.reference,
      ...artifactId ? { artifactId } : {},
      chunked: artifact.metadata?.read_format === "chunked_jsonl_v1"
    };
  } catch (error) {
    const code = error?.code;
    return { error: typeof code === "string" ? code : "write_failed" };
  }
}
function ptcReturnTruncationNotice(shownBytes, totalBytes, spill, report) {
  const head = `[ptc result truncated: showing ${shownBytes} of ${totalBytes} bytes.`;
  if (!report || report.mode === "head") return `${head}${spillTail(spill)}]`;
  let notice = "";
  for (let paths = NOTICE_PATHS; paths >= 0; paths--) {
    notice = `${head} ${structuredSummary(report, paths)}${spillTail(spill)}]`;
    if (utf8Bytes2(notice) <= PTC_RETURN_NOTICE_RESERVE_BYTES) break;
  }
  return notice;
}
function spillTail(spill) {
  if (spill && "path" in spill) {
    const readHint = spill.artifactId ? `gwh artifact read ${spill.artifactId} --offset 1 --limit 120` : `gwh read ${spill.path} --offset 1 --limit 120`;
    const chunked = spill.chunked ? " Artifact format: chunked JSONL; concatenate each chunk row's text field in index order." : "";
    return ` The full return value is saved as indented JSON at ${spill.path}; read it via \`${readHint}\`, or return a smaller value.${chunked}`;
  }
  const lost = spill ? ` The full return value could not be saved (${spill.error}) and is unavailable.` : "";
  return ` Return a smaller value or aggregate inside the code.${lost}`;
}
function structuredSummary(report, paths) {
  const at = (list) => paths > 0 && list.length > 0 ? ` (at ${list.slice(0, paths).map((entry) => noticePath(entry.path)).join(", ")})` : "";
  const plural = (count, one, many) => count === 1 ? one : many;
  const parts = [
    report.omittedKeys > 0 || report.collapsedValues > 0 ? "Some keys or nested values are omitted, as marked." : "Every key and the structure are kept."
  ];
  if (report.cutStrings > 0) {
    parts.push(
      `${report.cutStrings} long ${plural(report.cutStrings, "string keeps only its", "strings keep only their")} start and end, ${plural(report.cutStrings, "marked", "each marked")} "\u2026[N chars cut]\u2026"${at(report.cutStringPaths)}.`
    );
  }
  if (report.embeddedJson > 0) {
    parts.push(
      `JSON text inside ${report.embeddedJson} ${plural(report.embeddedJson, "string is", "strings is")} shown parsed and compacted.`
    );
  }
  if (report.omittedItems > 0) {
    parts.push(
      `${report.omittedItems} array ${plural(report.omittedItems, "item is", "items are")} omitted, marked "\u2026[N items omitted: index a\u2013b]\u2026"${at(report.omittedItemPaths)}.`
    );
  }
  if (report.omittedKeys > 0) {
    parts.push(
      `${report.omittedKeys} object ${plural(report.omittedKeys, "key is", "keys are")} omitted, marked by a "\u2026" key${at(report.omittedKeyPaths)}.`
    );
  }
  if (report.collapsedValues > 0) {
    parts.push(
      `${report.collapsedValues} nested ${plural(report.collapsedValues, "value is", "values are")} replaced by "[object with N keys]" or "[array of N items]"${at(report.collapsedPaths)}.`
    );
  }
  return parts.join(" ");
}
function noticePath(pathStr) {
  if (pathStr.length <= NOTICE_PATH_CHARS) return pathStr;
  let end = NOTICE_PATH_CHARS - 1;
  const code = pathStr.charCodeAt(end - 1);
  if (code >= 55296 && code <= 56319) end -= 1;
  return `${pathStr.slice(0, end)}\u2026`;
}
function utf8Bytes2(value) {
  return new TextEncoder().encode(value).byteLength;
}
function truncateUtf82(value, maximumBytes) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= maximumBytes) return value;
  return new TextDecoder().decode(bytes.slice(0, Math.max(0, maximumBytes)), { stream: true });
}

// src/utils/structured-return.ts
var PTC_MAX_BRIDGE_MESSAGE_BYTES = 16 * 1024 * 1024;
var PTC_RETURN_SHORTEN_LIMITS = {
  /** Floor of L: below it array items are omitted instead. */
  minStringBytes: 48,
  /** Strings up to this size without whitespace are never cut. */
  atomicMaxBytes: 256,
  /** Arrays and objects keep at least their first and last child. */
  minChildren: 2,
  /** Shorter JSON text inside a string is left as text. */
  embedMinBytes: 256,
  /** Deeper values fall back to keeping the beginning. */
  maxDepth: 512,
  /** JSON inside a string inside JSON inside a string, at most this many times. */
  maxEmbedDepth: 4,
  /**
   * Larger values are not parsed; they keep their beginning, reported as
   * parse_failed. Bounds the time and memory of shortening.
   */
  maxParseBytes: PTC_MAX_BRIDGE_MESSAGE_BYTES
};
var PATHS_REPORTED = 3;
var UNLIMITED = Number.MAX_SAFE_INTEGER;
var LIMITS = PTC_RETURN_SHORTEN_LIMITS;
function shortenPtcReturnValue(valueJson, budgetBytes) {
  const clock = { startedAt: performance.now(), passes: 0 };
  try {
    return shortenUnchecked(valueJson, budgetBytes, clock);
  } catch {
    return headResult(valueJson, budgetBytes, "internal_error", clock);
  }
}
var RawNumber = class {
  constructor(source) {
    this.source = source;
  }
};
var ReturnTooDeep = class extends Error {
};
var RenderOverBudget = class extends Error {
};
var OVER_BUDGET = new RenderOverBudget("over budget");
var SOURCE_TEXT_SUPPORTED = (() => {
  try {
    const source = JSON.parse(
      "1",
      (_key, _value, context) => context?.source
    );
    return source === "1";
  } catch {
    return false;
  }
})();
function rawNumberReviver(_key, value, context) {
  return typeof value === "number" && typeof context?.source === "string" ? new RawNumber(context.source) : value;
}
var WHOLE_CACHE_MAX_BYTES = 1024;
function isAtomicString(text, bytes) {
  return bytes <= LIMITS.atomicMaxBytes && !/\s/u.test(text);
}
function buildTree(input) {
  const stats = { maxStringBytes: 0, maxArrayItems: 0, maxObjectKeys: 0, maxDepth: 0 };
  const plainString = (text) => {
    const { bytes, codePoints } = measure(text);
    if (bytes > stats.maxStringBytes) stats.maxStringBytes = bytes;
    return { kind: "string", value: text, bytes, codePoints, atomic: isAtomicString(text, bytes) };
  };
  const embeddedJson = (text, depth, embedDepth) => {
    let start = 0;
    while (start < text.length && isJsonWhitespace(text.charCodeAt(start))) start++;
    const first = text.charCodeAt(start);
    if (first !== 123 && first !== 91) return void 0;
    const end = jsonValueEnd(text, start);
    if (end < 0) return void 0;
    const source = text.slice(start, end);
    if (utf8Length(source) < LIMITS.embedMinBytes) return void 0;
    let parsed;
    try {
      parsed = JSON.parse(source, rawNumberReviver);
    } catch {
      return void 0;
    }
    const root = build(parsed, depth + 1, embedDepth + 1);
    const trail = text.slice(end);
    return { lead: text.slice(0, start), root, ...trail ? { trail: plainString(trail) } : {} };
  };
  const stringNode = (text, depth, embedDepth) => {
    const { bytes, codePoints } = measure(text);
    const atomic = isAtomicString(text, bytes);
    const mayEmbed = !atomic && SOURCE_TEXT_SUPPORTED && bytes >= LIMITS.embedMinBytes && embedDepth < LIMITS.maxEmbedDepth;
    const embedded = mayEmbed ? embeddedJson(text, depth, embedDepth) : void 0;
    if (embedded) return { kind: "string", value: text, bytes, codePoints, atomic, embedded };
    if (bytes > stats.maxStringBytes) stats.maxStringBytes = bytes;
    return { kind: "string", value: text, bytes, codePoints, atomic };
  };
  const objectNode = (record, depth, embedDepth) => {
    const keys = Object.keys(record);
    if (keys.length > stats.maxObjectKeys) stats.maxObjectKeys = keys.length;
    return {
      kind: "object",
      entries: keys.map((key) => {
        const keyText = `${JSON.stringify(key)}:`;
        return {
          key,
          keyText,
          keyBytes: utf8Length(keyText),
          value: build(record[key], depth + 1, embedDepth)
        };
      })
    };
  };
  const build = (value, depth, embedDepth) => {
    if (depth > LIMITS.maxDepth) throw new ReturnTooDeep();
    if (depth > stats.maxDepth) stats.maxDepth = depth;
    if (typeof value === "string") return stringNode(value, depth, embedDepth);
    if (value instanceof RawNumber) return { kind: "primitive", text: value.source };
    if (value === null || typeof value !== "object") {
      return { kind: "primitive", text: JSON.stringify(value) };
    }
    if (!Array.isArray(value)) {
      return objectNode(value, depth, embedDepth);
    }
    if (value.length > stats.maxArrayItems) stats.maxArrayItems = value.length;
    return { kind: "array", items: value.map((item) => build(item, depth + 1, embedDepth)) };
  };
  return { root: build(input, 0, 0), stats };
}
function parseTree(valueJson) {
  let parsed;
  try {
    parsed = JSON.parse(valueJson);
  } catch {
    return "parse_failed";
  }
  try {
    return buildTree(parsed);
  } catch (error) {
    if (error instanceof ReturnTooDeep) return "too_deep";
    throw error;
  }
}
var Tally = class {
  cutStrings = 0;
  cutChars = 0;
  omittedItems = 0;
  omittedKeys = 0;
  collapsedValues = 0;
  embeddedJson = 0;
  cutAt = /* @__PURE__ */ new Map();
  itemsAt = /* @__PURE__ */ new Map();
  keysAt = /* @__PURE__ */ new Map();
  collapsedAt = /* @__PURE__ */ new Map();
  cut(path23, chars) {
    this.cutStrings += 1;
    this.cutChars += chars;
    bump(this.cutAt, path23);
  }
  items(path23, count) {
    this.omittedItems += count;
    bump(this.itemsAt, path23, count);
  }
  keys(path23, count) {
    this.omittedKeys += count;
    bump(this.keysAt, path23, count);
  }
  collapsed(path23) {
    this.collapsedValues += 1;
    bump(this.collapsedAt, path23);
  }
};
var Sink = class {
  constructor(limit, collect) {
    this.limit = limit;
    this.parts = collect ? [] : void 0;
  }
  bytes = 0;
  parts;
  push(text, bytes = utf8Length(text)) {
    this.bytes += bytes;
    if (this.bytes > this.limit) throw OVER_BUDGET;
    this.parts?.push(text);
  }
  remaining() {
    return this.limit - this.bytes;
  }
  text() {
    return this.parts?.join("") ?? "";
  }
};
function render(root, limits, budget, tally) {
  const sink = new Sink(budget, tally !== void 0);
  new Renderer(limits, tally).emit(root, { depth: 0, path: tally ? "$" : void 0 }, sink);
  return sink.text();
}
var Renderer = class {
  constructor(limits, tally) {
    this.limits = limits;
    this.tally = tally;
  }
  emit(node, at, sink) {
    if (node.kind === "primitive") sink.push(node.text, node.text.length);
    else if (node.kind === "string") this.emitString(node, at, sink);
    else this.emitContainer(node, at, sink);
  }
  shownWhole(node) {
    return node.atomic || node.bytes <= this.limits.L;
  }
  emitString(node, at, sink) {
    if (!node.embedded && this.shownWhole(node)) {
      const whole = wholeJson(node);
      sink.push(whole.text, whole.bytes);
      return;
    }
    sink.push(JSON.stringify(this.stringText(node, at, sink)));
  }
  /** The string's text after shortening, before JSON escaping. */
  stringText(node, at, sink) {
    const embedded = node.embedded;
    if (!embedded) return this.shownWhole(node) ? node.value : this.cutString(node, at.path);
    const inner = new Sink(sink.remaining(), true);
    const path23 = at.path === void 0 ? void 0 : `${at.path}<json>`;
    this.emit(embedded.root, { depth: at.depth + 1, path: path23 }, inner);
    if (this.tally) this.tally.embeddedJson += 1;
    const trail = embedded.trail ? this.stringText(embedded.trail, at, sink) : "";
    return `${embedded.lead}${inner.text()}${trail}`;
  }
  /** Keeps the start and end of a string within L bytes, marker included. */
  cutString(node, path23) {
    const keep = Math.max(0, this.limits.L - utf8Length(cutMarker(node.codePoints)));
    const head = takeStart(node.value, Math.ceil(keep / 2));
    const tail = takeEnd(node.value, keep - head.bytes, head.end);
    const cut = node.codePoints - head.codePoints - tail.codePoints;
    this.tally?.cut(path23, cut);
    return `${node.value.slice(0, head.end)}${cutMarker(cut)}${node.value.slice(tail.start)}`;
  }
  emitContainer(node, at, sink) {
    const length = childCount(node);
    if (length > 0 && at.depth >= this.limits.D) {
      this.tally?.collapsed(at.path);
      sink.push(JSON.stringify(summary(node, length)));
      return;
    }
    const kept = keptRange(length, node.kind === "array" ? this.limits.Ka : this.limits.Ko);
    const [open, close] = BRACKETS[node.kind];
    sink.push(open, 1);
    for (let index = 0; index < kept.head; index++) {
      if (index > 0) sink.push(",", 1);
      this.emitChild(node, index, at, sink);
    }
    if (kept.tailStart > kept.head) {
      sink.push(",", 1);
      this.emitOmitted(node, kept, at.path, sink);
      for (let index = kept.tailStart; index < length; index++) {
        sink.push(",", 1);
        this.emitChild(node, index, at, sink);
      }
    }
    sink.push(close, 1);
  }
  emitChild(node, index, at, sink) {
    const depth = at.depth + 1;
    if (node.kind === "array") {
      const path24 = at.path === void 0 ? void 0 : `${at.path}[*]`;
      this.emit(node.items[index], { depth, path: path24 }, sink);
      return;
    }
    const entry = node.entries[index];
    sink.push(entry.keyText, entry.keyBytes);
    const path23 = at.path === void 0 ? void 0 : keyPath(at.path, entry.key);
    this.emit(entry.value, { depth, path: path23 }, sink);
  }
  /** The marker standing for the children between the kept start and end. */
  emitOmitted(node, kept, path23, sink) {
    const omitted = kept.tailStart - kept.head;
    if (node.kind === "array") {
      sink.push(
        JSON.stringify(`\u2026[${omitted} items omitted: index ${kept.head}\u2013${kept.tailStart - 1}]\u2026`)
      );
      this.tally?.items(path23, omitted);
      return;
    }
    node.markerKey ??= omittedKeysMarker(node.entries);
    sink.push(`${JSON.stringify(node.markerKey)}:${JSON.stringify(`[${omitted} keys omitted]`)}`);
    this.tally?.keys(path23, omitted);
  }
};
var BRACKETS = { array: ["[", "]"], object: ["{", "}"] };
function keptRange(length, cap) {
  if (length <= cap) return { head: length, tailStart: length };
  return { head: Math.ceil(cap / 2), tailStart: length - Math.floor(cap / 2) };
}
function childCount(node) {
  return node.kind === "array" ? node.items.length : node.entries.length;
}
function summary(node, length) {
  return node.kind === "array" ? `[array of ${length} items]` : `[object with ${length} keys]`;
}
function wholeJson(node) {
  if (node.whole) return node.whole;
  const text = JSON.stringify(node.value);
  const whole = { text, bytes: utf8Length(text) };
  if (node.bytes <= WHOLE_CACHE_MAX_BYTES) node.whole = whole;
  return whole;
}
function cutMarker(chars) {
  return `\u2026[${chars} chars cut]\u2026`;
}
function omittedKeysMarker(entries) {
  const keys = new Set(entries.map((entry) => entry.key));
  let marker = "\u2026";
  while (keys.has(marker)) marker += "\u2026";
  return marker;
}
var IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
function keyPath(path23, key) {
  return IDENTIFIER.test(key) ? `${path23}.${key}` : `${path23}[${JSON.stringify(key)}]`;
}
function bump(counts, path23, by = 1) {
  const key = path23 ?? "$";
  counts.set(key, (counts.get(key) ?? 0) + by);
}
var LimitSearch = class {
  constructor(root, budget, clock) {
    this.root = root;
    this.budget = budget;
    this.clock = clock;
  }
  fits(limits) {
    this.clock.passes += 1;
    try {
      render(this.root, limits, this.budget);
      return true;
    } catch (error) {
      if (error === OVER_BUDGET) return false;
      throw error;
    }
  }
  /** Largest value in [low, high] that fits, or undefined when `low` does not. */
  largest(low, high, limitsFor) {
    let lo = low;
    let hi = Math.max(low, high);
    if (!this.fits(limitsFor(lo))) return void 0;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (this.fits(limitsFor(mid))) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
};
function chooseLimits(search, stats) {
  const floor = LIMITS.minStringBytes;
  const fewest = LIMITS.minChildren;
  const longest = Math.min(stats.maxStringBytes, Math.max(0, search.budget));
  const unlimited = { Ka: UNLIMITED, Ko: UNLIMITED, D: UNLIMITED };
  const withLargestL = (limits) => ({
    ...limits,
    L: search.largest(floor, longest, (L) => ({ ...limits, L })) ?? floor
  });
  const largestItems = (limits) => search.largest(fewest, stats.maxArrayItems, (Ka) => ({ ...limits, Ka })) ?? fewest;
  const largestKeys = (limits) => search.largest(fewest, stats.maxObjectKeys, (Ko) => ({ ...limits, Ko })) ?? fewest;
  const strings = () => {
    const L = search.largest(floor, longest, (value) => ({ ...unlimited, L: value }));
    return L === void 0 ? void 0 : { limits: { ...unlimited, L }, phase: "strings" };
  };
  const arrayItems = () => {
    const Ka = search.largest(fewest, stats.maxArrayItems, (value) => ({
      ...unlimited,
      L: floor,
      Ka: value
    }));
    return Ka === void 0 ? void 0 : { limits: withLargestL({ ...unlimited, Ka }), phase: "array_items" };
  };
  const objectKeys = () => {
    const Ko = search.largest(fewest, stats.maxObjectKeys, (value) => ({
      L: floor,
      Ka: fewest,
      Ko: value,
      D: UNLIMITED
    }));
    if (Ko === void 0) return void 0;
    const Ka = largestItems({ L: floor, Ko, D: UNLIMITED });
    return { limits: withLargestL({ Ka, Ko, D: UNLIMITED }), phase: "object_keys" };
  };
  const depth = () => {
    const D = search.largest(1, stats.maxDepth, (value) => ({
      L: floor,
      Ka: fewest,
      Ko: fewest,
      D: value
    }));
    if (D === void 0) return void 0;
    const Ko = largestKeys({ L: floor, Ka: fewest, D });
    const Ka = largestItems({ L: floor, Ko, D });
    return { limits: withLargestL({ Ka, Ko, D }), phase: "depth" };
  };
  return strings() ?? arrayItems() ?? objectKeys() ?? depth();
}
function shortenUnchecked(valueJson, budget, clock) {
  const bytes = utf8Length(valueJson);
  if (bytes <= budget) return { text: valueJson, report: emptyReport("none", clock) };
  if (bytes > LIMITS.maxParseBytes) return headResult(valueJson, budget, "parse_failed", clock);
  const tree = parseTree(valueJson);
  if (typeof tree === "string") return headResult(valueJson, budget, tree, clock);
  const chosen = chooseLimits(new LimitSearch(tree.root, budget, clock), tree.stats);
  if (!chosen) return headResult(valueJson, budget, "skeleton_over_budget", clock);
  const tally = new Tally();
  const text = render(tree.root, chosen.limits, budget, tally);
  return { text, report: structuredReport(chosen, tally, clock) };
}
function emptyReport(mode, clock) {
  return {
    mode,
    cutStrings: 0,
    cutChars: 0,
    omittedItems: 0,
    omittedKeys: 0,
    collapsedValues: 0,
    embeddedJson: 0,
    cutStringPaths: [],
    omittedItemPaths: [],
    omittedKeyPaths: [],
    collapsedPaths: [],
    passes: clock.passes,
    elapsedMs: performance.now() - clock.startedAt
  };
}
function headResult(valueJson, budget, headReason, clock) {
  return {
    text: truncateUtf83(valueJson, Math.max(0, budget)),
    report: { ...emptyReport("head", clock), headReason }
  };
}
function structuredReport({ limits, phase }, tally, clock) {
  const finite = (key, value) => value === UNLIMITED ? {} : { [key]: value };
  return {
    ...emptyReport("structured", clock),
    phase,
    stringLimitBytes: limits.L,
    ...finite("arrayItemLimit", limits.Ka),
    ...finite("objectKeyLimit", limits.Ko),
    ...finite("depthLimit", limits.D),
    cutStrings: tally.cutStrings,
    cutChars: tally.cutChars,
    omittedItems: tally.omittedItems,
    omittedKeys: tally.omittedKeys,
    collapsedValues: tally.collapsedValues,
    embeddedJson: tally.embeddedJson,
    cutStringPaths: topPaths(tally.cutAt),
    omittedItemPaths: topPaths(tally.itemsAt),
    omittedKeyPaths: topPaths(tally.keysAt),
    collapsedPaths: topPaths(tally.collapsedAt)
  };
}
function topPaths(counts) {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, PATHS_REPORTED).map(([path23, count]) => ({ path: path23, count }));
}
function isJsonWhitespace(code) {
  return code === 32 || code === 9 || code === 10 || code === 13;
}
function jsonValueEnd(text, start) {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 34) index = closingQuote(text, index);
    else if (code === 123 || code === 91) depth += 1;
    else if (code === 125 || code === 93) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}
function closingQuote(text, open) {
  for (let index = open + 1; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 92) index += 1;
    else if (code === 34) return index;
  }
  return text.length;
}
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function isLowSurrogate(code) {
  return code >= 56320 && code <= 57343;
}
function codePointAt(text, index) {
  const code = text.charCodeAt(index);
  if (code < 128) return { units: 1, bytes: 1 };
  if (code < 2048) return { units: 1, bytes: 2 };
  if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(index + 1))) {
    return { units: 2, bytes: 4 };
  }
  return { units: 1, bytes: 3 };
}
function measure(text) {
  let bytes = 0;
  let codePoints = 0;
  for (let index = 0; index < text.length; ) {
    const next = codePointAt(text, index);
    bytes += next.bytes;
    codePoints += 1;
    index += next.units;
  }
  return { bytes, codePoints };
}
function utf8Length(text) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 128) bytes += 1;
    else if (code < 2048) bytes += 2;
    else if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(index + 1))) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}
function takeStart(text, maxBytes) {
  let end = 0;
  let bytes = 0;
  let codePoints = 0;
  while (end < text.length) {
    const next = codePointAt(text, end);
    if (bytes + next.bytes > maxBytes) break;
    bytes += next.bytes;
    end += next.units;
    codePoints += 1;
  }
  return { end, bytes, codePoints };
}
function takeEnd(text, maxBytes, floor) {
  let start = text.length;
  let bytes = 0;
  let codePoints = 0;
  while (start > floor) {
    const index = start - 1 > floor && isSurrogatePairEnd(text, start - 1) ? start - 2 : start - 1;
    const next = codePointAt(text, index);
    if (bytes + next.bytes > maxBytes) break;
    bytes += next.bytes;
    start = index;
    codePoints += 1;
  }
  return { start, codePoints };
}
function isSurrogatePairEnd(text, index) {
  return isLowSurrogate(text.charCodeAt(index)) && isHighSurrogate(text.charCodeAt(index - 1));
}
function truncateUtf83(value, maximumBytes) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= maximumBytes) return value;
  return new TextDecoder().decode(bytes.slice(0, Math.max(0, maximumBytes)), { stream: true });
}

// src/utils/subcall-scheduler.ts
var PtcSubcallScheduler = class {
  constructor(maxConcurrent = 16) {
    this.maxConcurrent = maxConcurrent;
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error("PtcSubcallScheduler requires at least one parallel slot.");
    }
  }
  queue = [];
  active = /* @__PURE__ */ new Set();
  drainWaiters = /* @__PURE__ */ new Set();
  closed = false;
  run(mode, task, signal) {
    if (this.closed) return Promise.reject(new Error("PTC subcall scheduler is closed."));
    if (signal?.aborted)
      return Promise.reject(signal.reason ?? new Error("PTC subcall cancelled."));
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const item = {
        mode: mode ?? "sequential",
        task,
        resolve,
        reject,
        controller,
        ...signal ? {
          removeAbortListener: forwardAbort(signal, controller, () => {
            const index = this.queue.indexOf(item);
            if (index >= 0) {
              this.queue.splice(index, 1);
              reject(signal.reason ?? new Error("PTC subcall cancelled."));
              this.notifyDrained();
              this.pump();
            }
          })
        } : {}
      };
      this.queue.push(item);
      this.pump();
    });
  }
  stop(reason = new Error("PTC subcall scheduler stopped.")) {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.queue.splice(0)) {
      item.removeAbortListener?.();
      item.controller.abort(reason);
      item.reject(reason);
    }
    for (const item of this.active) item.controller.abort(reason);
    this.notifyDrained();
  }
  async drain() {
    if (this.queue.length === 0 && this.active.size === 0) return;
    await new Promise((resolve) => this.drainWaiters.add(resolve));
  }
  pump() {
    if (this.closed || this.activeSequential()) return;
    for (; ; ) {
      const next = this.queue[0];
      if (!next) {
        this.notifyDrained();
        return;
      }
      if (next.mode === "sequential") {
        if (this.active.size > 0) return;
        this.start(this.queue.shift());
        return;
      }
      if (this.active.size >= this.maxConcurrent) return;
      this.start(this.queue.shift());
    }
  }
  start(item) {
    this.active.add(item);
    item.completion = this.executeTask(item);
  }
  async executeTask(item) {
    try {
      if (item.controller.signal.aborted) throw item.controller.signal.reason;
      item.resolve(await item.task(item.controller.signal));
    } catch (error) {
      item.reject(error);
    } finally {
      item.removeAbortListener?.();
      this.active.delete(item);
      this.notifyDrained();
      this.pump();
    }
  }
  activeSequential() {
    for (const item of this.active) if (item.mode === "sequential") return true;
    return false;
  }
  notifyDrained() {
    if (this.queue.length !== 0 || this.active.size !== 0) return;
    for (const resolve of this.drainWaiters) resolve();
    this.drainWaiters.clear();
  }
};
function forwardAbort(source, target, onAbort) {
  const abort = () => {
    target.abort(source.reason);
    onAbort();
  };
  source.addEventListener("abort", abort, { once: true });
  return () => source.removeEventListener("abort", abort);
}

// src/commands/ptc.ts
var registeredPtcDispatcher;
function registerPtcDispatcher(fn) {
  registeredPtcDispatcher = fn;
}
var PTC_SYNC_COMPUTE_TIMEOUT_MS = 1e3;
var PTC_MAX_WALL_CLOCK_MS = 6e5;
var PTC_MAX_CONCURRENT_TOOL_CALLS = 16;
var PTC_MAX_BRIDGE_MESSAGE_BYTES2 = 16 * 1024 * 1024;
var PTC_MAX_STORE_VALUE_BYTES = 4 * 1024 * 1024;
var PTC_STORE_FILENAME = "ptc-store.jsonl";
var PTC_HISTORY_FILENAME = "ptc_history.json";
var PTC_TOOL_CALL_LIMIT_EXCEEDED = "PTC_TOOL_CALL_LIMIT_EXCEEDED";
var PTC_RESULT_TOO_LARGE = "PTC_RESULT_TOO_LARGE";
function isCrossRealmPlainObject(value, vmObjProto) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null || vmObjProto !== void 0 && proto === vmObjProto;
}
function isPtcJsonValue(value, vmObjProto, depth = 0) {
  if (depth > 100) return false;
  if (value === null || value === void 0 || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isPtcJsonValue(value[i], vmObjProto, depth + 1)) return false;
    }
    return true;
  }
  if (!isCrossRealmPlainObject(value, vmObjProto)) return false;
  const ownKeys = Object.getOwnPropertyNames(value);
  for (const key of ownKeys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return false;
    if (!isPtcJsonValue(value[key], vmObjProto, depth + 1)) return false;
  }
  return true;
}
function normalizeHostJsonValue(value, vmObjProto) {
  if (value === void 0) return null;
  if (!isPtcJsonValue(value, vmObjProto)) {
    throw new Error(
      "PTC return value must be JSON-serializable (finite numbers, plain objects/arrays, depth <= 100, no __proto__/constructor/prototype keys)."
    );
  }
  const serialized = JSON.stringify(value);
  if (serialized === void 0) return null;
  return JSON.parse(serialized);
}
function loadCommittedStore(cwd) {
  const storePath = path19.join(getStateDir(cwd), PTC_STORE_FILENAME);
  const map = /* @__PURE__ */ new Map();
  if (!fs18.existsSync(storePath)) return map;
  try {
    const raw = fs18.readFileSync(storePath, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        if (rec && typeof rec.key === "string") {
          map.set(rec.key, rec);
        }
      } catch {
      }
    }
  } catch {
  }
  return map;
}
function commitStagedStore(cwd, stagedWrites) {
  if (stagedWrites.length === 0) return;
  const stateDir = getStateDir(cwd);
  fs18.mkdirSync(stateDir, { recursive: true });
  const storePath = path19.join(stateDir, PTC_STORE_FILENAME);
  const existing = fs18.existsSync(storePath) ? fs18.readFileSync(storePath, "utf8") : "";
  const lines = stagedWrites.map((rec) => JSON.stringify(rec)).join("\n") + "\n";
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  atomicWriteBufferSync(storePath, Buffer.from(`${existing}${prefix}${lines}`, "utf8"));
}
function appendPtcHistory(cwd, entry) {
  try {
    const stateDir = getStateDir(cwd);
    fs18.mkdirSync(stateDir, { recursive: true });
    const historyPath = path19.join(stateDir, PTC_HISTORY_FILENAME);
    let list = [];
    if (fs18.existsSync(historyPath)) {
      try {
        const parsed = JSON.parse(fs18.readFileSync(historyPath, "utf8"));
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    list.push(entry);
    const trimmed = list.slice(-20);
    atomicWriteBufferSync(historyPath, Buffer.from(JSON.stringify(trimmed, null, 2) + "\n", "utf8"));
  } catch {
  }
}
function loadPtcPayload(args, ctx) {
  const fileFlag = extractFlagValue(args, "--file", "-f");
  if (fileFlag) {
    const { absPath } = resolveWorkspacePath(ctx.cwd, fileFlag);
    if (!fs18.existsSync(absPath)) {
      throw new Error(`PTC script file not found: ${fileFlag}`);
    }
    const raw = fs18.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "");
    if (fileFlag.toLowerCase().endsWith(".json")) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && typeof parsed.code === "string") {
        return parsed;
      }
      throw new Error(`JSON file "${fileFlag}" must contain a string "code" property.`);
    }
    return { code: raw };
  }
  const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
  if (payload.source !== "none" && payload.raw.trim().length > 0) {
    const trimmed = payload.raw.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed;
          if (typeof obj.code === "string") {
            return {
              code: obj.code,
              timeout_ms: typeof obj.timeout_ms === "number" ? obj.timeout_ms : void 0,
              args: obj.args,
              description: typeof obj.description === "string" ? obj.description : void 0
            };
          }
        }
      } catch {
      }
    }
    return { code: payload.raw };
  }
  const valueFlags = /* @__PURE__ */ new Set(["--args-file", "--file", "-f", "--timeout", "--max-calls", "--max-bytes"]);
  const positionals = getPositionalArgs(args, valueFlags);
  if (positionals.length > 0) {
    return { code: positionals.join(" ") };
  }
  throw new Error(
    "Expected JS script body or JSON `{ code, timeout_ms?, args?, description? }` via --args-file <path>, --file <script.mjs>, or --stdin."
  );
}
function asRecord(input) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input;
  }
  return {};
}
function getStringField(obj, ...keys) {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return void 0;
}
function formatChildArgSummary(toolName, input) {
  if (typeof input === "string") return `${toolName}(${JSON.stringify(input.slice(0, 80))})`;
  const obj = asRecord(input);
  const p = getStringField(obj, "path", "file_path", "filePath", "command", "cmd", "name", "id");
  return p ? `${toolName}(${p.slice(0, 80)})` : `${toolName}(...)`;
}
function formatCompletedBeforeFailure(mutations) {
  if (mutations.length === 0) return "";
  const lines = [
    "[Completed before failure \u2014 DO NOT redo]:",
    ...mutations.map(
      (m) => `  #${m.index} ${m.summary} (exit ${m.exitCode})`
    )
  ];
  return lines.join("\n");
}
async function handlePtc(args, ctx) {
  if (!registeredPtcDispatcher) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: "Error: PTC dispatcher is not initialized.\n"
    };
  }
  const dispatch = registeredPtcDispatcher;
  let payload;
  try {
    payload = loadPtcPayload(args, ctx);
  } catch (err) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: `Error: ${err instanceof Error ? err.message : String(err)}
`
    };
  }
  const timeoutSecFlag = extractFlagValue(args, "--timeout");
  const defaultWallClockMs = ctx.config.ptc?.maxWallClockMs ?? 12e4;
  let wallClockMs = defaultWallClockMs;
  if (timeoutSecFlag !== void 0) {
    const sec = Number.parseFloat(timeoutSecFlag);
    if (Number.isFinite(sec) && sec > 0) wallClockMs = Math.trunc(sec * 1e3);
  } else if (typeof payload.timeout_ms === "number" && Number.isFinite(payload.timeout_ms) && payload.timeout_ms > 0) {
    wallClockMs = Math.trunc(payload.timeout_ms);
  }
  wallClockMs = Math.max(500, Math.min(PTC_MAX_WALL_CLOCK_MS, wallClockMs));
  const maxCallsFlag = extractFlagValue(args, "--max-calls");
  const maxToolCalls = Math.max(
    1,
    Number.parseInt(maxCallsFlag ?? String(ctx.config.ptc?.maxToolCalls ?? 100), 10) || 100
  );
  const maxBytesFlag = extractFlagValue(args, "--max-bytes");
  const maxOuterResultBytes = Math.max(
    2048,
    Number.parseInt(maxBytesFlag ?? String(ctx.config.ptc?.maxOuterResultBytes ?? 65536), 10) || 65536
  );
  const maxConsoleBytes = Math.max(1024, ctx.config.ptc?.maxConsoleBytes ?? 16384);
  const ptcRunId = `ptc-${Date.now().toString(36)}-${crypto7.randomBytes(3).toString("hex")}`;
  const scheduler = new PtcSubcallScheduler(PTC_MAX_CONCURRENT_TOOL_CALLS);
  const abortController = new AbortController();
  const activeGuestTimers = /* @__PURE__ */ new Set();
  const committedStore = loadCommittedStore(ctx.cwd);
  const stagedStore = /* @__PURE__ */ new Map();
  const stagedOrder = [];
  const consoleLines = [];
  let consoleBytesUsed = 0;
  let consoleTruncated = false;
  const appendConsole = (level, vals) => {
    if (consoleTruncated) return;
    const rendered = vals.map((v) => {
      if (typeof v === "string") return v;
      try {
        return JSON.stringify(v);
      } catch {
        return String(v);
      }
    }).join(" ");
    const line = level === "log" ? rendered : `[${level}] ${rendered}`;
    const lineBytes = utf8Bytes(line) + 1;
    if (consoleBytesUsed + lineBytes > maxConsoleBytes) {
      const rem = maxConsoleBytes - consoleBytesUsed;
      if (rem > 32) {
        consoleLines.push(truncateUtf82(line, rem - 28) + " [console output truncated]");
      } else {
        consoleLines.push("[console output truncated]");
      }
      consoleTruncated = true;
      return;
    }
    consoleLines.push(line);
    consoleBytesUsed += lineBytes;
  };
  let admittedToolCalls = 0;
  const completedMutations = [];
  const mutatedFilesSet = /* @__PURE__ */ new Set();
  const invokeChild = async (toolLabel, cmd, cmdArgs, mode, options) => {
    const callIdx = admittedToolCalls + 1;
    const callId = `${ptcRunId}-c${callIdx}`;
    if (admittedToolCalls >= maxToolCalls) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: PTC_TOOL_CALL_LIMIT_EXCEEDED,
          message: `PTC refused this call after reaching the ${maxToolCalls}-call limit; it was not executed.`,
          toolCallId: callId
        }
      };
    }
    if (abortController.signal.aborted) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: "PTC_ABORTED",
          message: "PTC execution timed out or was cancelled.",
          toolCallId: callId
        }
      };
    }
    admittedToolCalls += 1;
    try {
      const res = await scheduler.run(
        mode,
        async (signal) => {
          const childCtx = {
            ...ctx,
            json: false,
            stdinText: options?.stdinText,
            ptcInternal: true,
            abortSignal: signal
          };
          return await dispatch(cmd, cmdArgs, childCtx);
        },
        abortController.signal
      );
      if (options?.mutating) {
        completedMutations.push({
          index: callIdx,
          tool: toolLabel,
          summary: formatChildArgSummary(toolLabel, options.summaryInput),
          exitCode: res.exitCode,
          filePath: options.filePath
        });
        if (res.exitCode === 0 && options.filePath) {
          mutatedFilesSet.add(options.filePath);
        }
      }
      const stdout = (res.stdout ?? "").trimEnd();
      const stderr = (res.stderr ?? "").trimEnd();
      const output = [stdout, stderr].filter(Boolean).join("\n");
      const isError = res.exitCode !== 0;
      const spillMatch = /<persisted-output[^>]*\bpath="([^"]+)"/.exec(output);
      const truncated = Boolean(spillMatch);
      let data = res.data !== void 0 ? res.data : {};
      if (res.data === void 0 && stdout.startsWith("{")) {
        try {
          data = JSON.parse(stdout);
        } catch {
          data = {};
        }
      }
      const childResult = {
        status: isError ? "failed" : truncated ? "truncated" : "complete",
        isError,
        exitCode: res.exitCode,
        output,
        data,
        truncation: spillMatch ? { truncated: true, fullOutputPath: spillMatch[1] } : { truncated },
        ...isError ? {
          error: {
            code: `EXIT_${res.exitCode}`,
            message: stderr || stdout || `${toolLabel} exited with code ${res.exitCode}`,
            toolCallId: callId
          }
        } : {}
      };
      const serializedSize = utf8Bytes(JSON.stringify(childResult));
      if (serializedSize > PTC_MAX_BRIDGE_MESSAGE_BYTES2) {
        return {
          status: "failed",
          isError: true,
          exitCode: res.exitCode,
          output: "",
          data: {},
          truncation: { truncated: true },
          error: {
            code: PTC_RESULT_TOO_LARGE,
            message: `PTC child result is ${serializedSize} bytes, over the ${PTC_MAX_BRIDGE_MESSAGE_BYTES2}-byte per-call limit, so it was not delivered; the tool itself ran. Narrow the arguments and retry.`,
            toolCallId: callId
          }
        };
      }
      return childResult;
    } catch (err) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: "PTC_CHILD_ERROR",
          message: err instanceof Error ? err.message : String(err),
          toolCallId: callId
        }
      };
    }
  };
  const makeSubcommandGroup = (cmdName, parallelSubs, mutatingSubs, subHelpers) => {
    const fn = async (input) => {
      const obj = asRecord(input);
      const sub = getStringField(obj, "action", "sub", "subcommand", "op") ?? "";
      const extraArgs = Array.isArray(obj.args) ? obj.args.map(String) : [];
      const helper = subHelpers[sub];
      if (helper) {
        const built = helper(input);
        const mode2 = parallelSubs.has(built.sub) ? "parallel" : "sequential";
        return invokeChild(`${cmdName}.${built.sub}`, cmdName, [built.sub, ...built.args], mode2, {
          stdinText: built.stdinText,
          mutating: mutatingSubs.has(built.sub),
          summaryInput: input
        });
      }
      const mode = parallelSubs.has(sub) ? "parallel" : "sequential";
      const stdinText = typeof obj.stdin === "string" ? obj.stdin : obj.payload !== void 0 ? JSON.stringify(obj.payload) : void 0;
      return invokeChild(
        sub ? `${cmdName}.${sub}` : cmdName,
        cmdName,
        sub ? [sub, ...extraArgs] : extraArgs,
        mode,
        { stdinText, mutating: mutatingSubs.has(sub), summaryInput: input }
      );
    };
    for (const [subName, builder] of Object.entries(subHelpers)) {
      fn[subName] = async (input) => {
        const built = builder(input);
        const mode = parallelSubs.has(built.sub) ? "parallel" : "sequential";
        return invokeChild(`${cmdName}.${built.sub}`, cmdName, [built.sub, ...built.args], mode, {
          stdinText: built.stdinText,
          mutating: mutatingSubs.has(built.sub),
          summaryInput: input
        });
      };
    }
    return fn;
  };
  const tools = {
    // --- PARALLEL READ / INTEL TOOLS ---
    read: async (input) => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath") ?? "";
      const a = target ? [target] : [];
      if (obj.offset !== void 0) a.push("--offset", String(obj.offset));
      if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
      if (obj.noDedup || obj.no_dedup) a.push("--no-dedup");
      return invokeChild("read", "read", a, "parallel", { summaryInput: input });
    },
    grep: async (input, extraOpts) => {
      const obj = typeof input === "string" ? { ...asRecord(extraOpts), pattern: input } : asRecord(input);
      const pat = getStringField(obj, "pattern", "query") ?? "";
      const a = pat ? [pat] : [];
      const p = getStringField(obj, "path", "dir");
      if (p) a.push(p);
      const mode = getStringField(obj, "mode", "outputMode");
      if (mode) a.push("-m", mode);
      const g = getStringField(obj, "glob");
      if (g) a.push("-g", g);
      const t = getStringField(obj, "type", "fileType");
      if (t) a.push("-t", t);
      if (obj.ignoreCase || obj.ignore_case) a.push("-i");
      if (obj.multiline) a.push("-U");
      if (obj.onlyMatching || obj.only_matching) a.push("-o");
      if (obj.context !== void 0) a.push("-C", String(obj.context));
      if (obj.before !== void 0) a.push("-B", String(obj.before));
      if (obj.after !== void 0) a.push("-A", String(obj.after));
      if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
      if (obj.offset !== void 0) a.push("--offset", String(obj.offset));
      return invokeChild("grep", "grep", a, "parallel", { summaryInput: input });
    },
    glob: async (input, extraOpts) => {
      const obj = typeof input === "string" ? { ...asRecord(extraOpts), pattern: input } : asRecord(input);
      const pat = getStringField(obj, "pattern") ?? "**/*";
      const a = [pat];
      const dir = getStringField(obj, "dir", "path");
      if (dir) a.push(dir);
      const sort = getStringField(obj, "sort");
      if (sort) a.push("--sort", sort);
      if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
      return invokeChild("glob", "glob", a, "parallel", { summaryInput: input });
    },
    outline: async (input) => {
      const a = [];
      if (typeof input === "string") {
        a.push(input);
      } else if (Array.isArray(input)) {
        a.push(...input.map(String));
      } else {
        const obj = asRecord(input);
        const paths = Array.isArray(obj.paths) ? obj.paths.map(String) : getStringField(obj, "path", "file_path", "filePath") ? [getStringField(obj, "path", "file_path", "filePath")] : [];
        a.push(...paths);
        const mode = getStringField(obj, "mode");
        if (mode) a.push("--mode", mode);
        if (obj.maxBytes !== void 0) a.push("--max-bytes", String(obj.maxBytes));
        if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
      }
      return invokeChild("outline", "outline", a, "parallel", { summaryInput: input });
    },
    skeleton: async (input) => {
      const a = [];
      if (typeof input === "string") {
        a.push(input);
      } else if (Array.isArray(input)) {
        a.push(...input.map(String));
      } else {
        const obj = asRecord(input);
        const paths = Array.isArray(obj.paths) ? obj.paths.map(String) : getStringField(obj, "path", "file_path", "filePath") ? [getStringField(obj, "path", "file_path", "filePath")] : [];
        a.push(...paths);
        if (obj.maxBytes !== void 0) a.push("--max-bytes", String(obj.maxBytes));
      }
      a.push("--mode", "skeleton");
      return invokeChild("skeleton", "outline", a, "parallel", { summaryInput: input });
    },
    symbol: async (input, extraOpts) => {
      const obj = typeof input === "string" ? { ...asRecord(extraOpts), name: input } : asRecord(input);
      const name = getStringField(obj, "name", "symbol", "pattern") ?? "";
      const a = name ? [name] : [];
      const p = getStringField(obj, "path");
      if (p) a.push(p);
      if (obj.enclosing) a.push("--enclosing");
      if (obj.ignoreCase || obj.ignore_case) a.push("-i");
      const g = getStringField(obj, "glob");
      if (g) a.push("-g", g);
      const t = getStringField(obj, "type", "fileType");
      if (t) a.push("-t", t);
      if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
      return invokeChild("symbol", "symbol", a, "parallel", { summaryInput: input });
    },
    related: async (input) => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const p = getStringField(obj, "path", "filePath", "file_path") ?? "";
      const a = p ? [p] : [];
      const root = getStringField(obj, "searchRoot", "root");
      if (root) a.push("--path", root);
      return invokeChild("related", "related", a, "parallel", { summaryInput: input });
    },
    slices: async (input) => {
      return invokeChild("slices", "slices", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? {}),
        summaryInput: input
      });
    },
    search: async (input) => {
      return invokeChild("search", "search", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? []),
        summaryInput: input
      });
    },
    batch_search: async (input) => {
      return invokeChild("batch_search", "batch_search", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? []),
        summaryInput: input
      });
    },
    pack: async (input) => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const target = getStringField(obj, "path", "target") ?? "";
      const a = target ? [target] : [];
      if (obj.budget !== void 0) a.push("--budget", String(obj.budget));
      if (obj.deps === true) a.push("--deps");
      if (obj.deps === false) a.push("--no-deps");
      return invokeChild("pack", "pack", a, "parallel", { summaryInput: input });
    },
    stat: async (input) => {
      const paths = typeof input === "string" ? [input] : Array.isArray(input) ? input.map(String) : Array.isArray(asRecord(input).paths) ? asRecord(input).paths.map(String) : getStringField(asRecord(input), "path", "file_path") ? [getStringField(asRecord(input), "path", "file_path")] : [];
      return invokeChild("stat", "stat", paths, "parallel", { summaryInput: input });
    },
    media: makeSubcommandGroup(
      "media",
      /* @__PURE__ */ new Set(["info", "check"]),
      /* @__PURE__ */ new Set(["sheet", "thumb"]),
      {
        info: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.recursive) a.push("--recursive");
          return { sub: "info", args: a };
        },
        check: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.recursive) a.push("--recursive");
          return { sub: "check", args: a };
        },
        sheet: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.cols !== void 0) a.push("--cols", String(obj.cols));
          if (obj.rows !== void 0) a.push("--rows", String(obj.rows));
          if (obj.maxKb !== void 0) a.push("--max-kb", String(obj.maxKb));
          if (obj.outDir) a.push("--out-dir", String(obj.outDir));
          if (obj.recursive) a.push("--recursive");
          return { sub: "sheet", args: a };
        },
        thumb: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const targets = Array.isArray(obj.paths) ? obj.paths.map(String) : [getStringField(obj, "target", "path") ?? "."];
          const a = [...targets];
          if (obj.maxDim !== void 0) a.push("--max-dim", String(obj.maxDim));
          if (obj.maxKb !== void 0) a.push("--max-kb", String(obj.maxKb));
          if (obj.outDir) a.push("--out-dir", String(obj.outDir));
          return { sub: "thumb", args: a };
        }
      }
    ),
    // --- HYBRID PARALLEL/SEQUENTIAL COMMAND GROUPS ---
    ctx: makeSubcommandGroup(
      "ctx",
      /* @__PURE__ */ new Set(["search", "stats"]),
      /* @__PURE__ */ new Set(["index", "purge"]),
      {
        search: (input) => {
          const obj = typeof input === "string" ? { query: input } : asRecord(input);
          const q = getStringField(obj, "query", "pattern") ?? "";
          const a = q ? [q] : [];
          if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
          return { sub: "search", args: a };
        },
        stats: () => ({ sub: "stats", args: [] }),
        index: (input) => {
          const obj = typeof input === "string" ? { path: input } : asRecord(input);
          const p = getStringField(obj, "path");
          return { sub: "index", args: p ? [p] : [] };
        },
        purge: () => ({ sub: "purge", args: [] })
      }
    ),
    todo: makeSubcommandGroup(
      "todo",
      /* @__PURE__ */ new Set(["read"]),
      /* @__PURE__ */ new Set(["write", "clear"]),
      {
        read: () => ({ sub: "read", args: [] }),
        write: (input) => ({
          sub: "write",
          args: ["--stdin"],
          stdinText: JSON.stringify(input ?? [])
        }),
        clear: () => ({ sub: "clear", args: [] })
      }
    ),
    memory: makeSubcommandGroup(
      "memory",
      /* @__PURE__ */ new Set(["list", "read", "check"]),
      /* @__PURE__ */ new Set(["write", "remove"]),
      {
        list: () => ({ sub: "list", args: [] }),
        read: (input) => {
          const name = typeof input === "string" ? input : getStringField(asRecord(input), "name", "key") ?? "";
          return { sub: "read", args: name ? [name] : [] };
        },
        check: () => ({ sub: "check", args: [] }),
        write: (input) => {
          const obj = asRecord(input);
          const name = getStringField(obj, "name", "key") ?? "";
          const content = getStringField(obj, "content", "value") ?? "";
          const a = name ? [name, "--stdin"] : ["--stdin"];
          return { sub: "write", args: a, stdinText: content };
        },
        remove: (input) => {
          const name = typeof input === "string" ? input : getStringField(asRecord(input), "name", "key") ?? "";
          return { sub: "remove", args: name ? [name] : [] };
        }
      }
    ),
    job: makeSubcommandGroup(
      "job",
      /* @__PURE__ */ new Set(["list", "status", "log"]),
      /* @__PURE__ */ new Set(["stop", "clean"]),
      {
        list: (input) => {
          const status = getStringField(asRecord(input), "status");
          return { sub: "list", args: status ? ["--status", status] : [] };
        },
        status: (input) => {
          const id = typeof input === "string" ? input : getStringField(asRecord(input), "id", "jobId") ?? "";
          return { sub: "status", args: id ? [id] : [] };
        },
        log: (input) => {
          const obj = typeof input === "string" ? { id: input } : asRecord(input);
          const id = getStringField(obj, "id", "jobId") ?? "";
          const a = id ? [id] : [];
          if (obj.offset !== void 0) a.push("--offset", String(obj.offset));
          if (obj.limit !== void 0) a.push("--limit", String(obj.limit));
          if (obj.wait !== void 0) a.push("--wait", String(obj.wait));
          return { sub: "log", args: a };
        },
        stop: (input) => {
          const obj = typeof input === "string" ? { id: input } : asRecord(input);
          const id = getStringField(obj, "id", "jobId") ?? "";
          const a = id ? [id] : [];
          const reason = getStringField(obj, "reason");
          if (reason) a.push("--reason", reason);
          return { sub: "stop", args: a };
        },
        clean: (input) => {
          const all = Boolean(asRecord(input).all);
          return { sub: "clean", args: all ? ["--all"] : [] };
        }
      }
    ),
    // --- SEQUENTIAL MUTATING / EXEC TOOLS ---
    edit: async (input) => {
      const obj = asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath");
      const a = [];
      if (target) a.push(target);
      if (obj.replaceAll || obj.replace_all) a.push("--replace-all");
      if (obj.force) a.push("--force");
      if (obj.diff) a.push("--diff");
      a.push("--stdin");
      return invokeChild("edit", "edit", a, "sequential", {
        stdinText: JSON.stringify(obj),
        mutating: true,
        summaryInput: input,
        filePath: target
      });
    },
    write: async (input) => {
      const obj = asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath") ?? "";
      const content = typeof obj.content === "string" ? obj.content : "";
      const a = target ? [target] : [];
      if (obj.force) a.push("--force");
      a.push("--stdin");
      return invokeChild("write", "write", a, "sequential", {
        stdinText: content,
        mutating: true,
        summaryInput: input,
        filePath: target || void 0
      });
    },
    patch: async (input) => {
      const obj = typeof input === "string" ? { patch: input } : asRecord(input);
      const text = typeof obj.patch === "string" ? obj.patch : typeof obj.content === "string" ? obj.content : "";
      const a = [];
      if (obj.dryRun || obj.dry_run) a.push("--dry-run");
      if (obj.force) a.push("--force");
      if (obj.diff) a.push("--diff");
      a.push("--stdin");
      return invokeChild("patch", "patch", a, "sequential", {
        stdinText: text,
        mutating: !obj.dryRun && !obj.dry_run,
        summaryInput: input
      });
    },
    run: async (input) => {
      const obj = typeof input === "string" ? { command: input } : asRecord(input);
      const cmdStr = getStringField(obj, "command", "cmd") ?? "";
      const a = [];
      if (obj.timeout !== void 0) a.push("--timeout", String(obj.timeout));
      if (obj.allowDestructive || obj.allow_destructive) a.push("--allow-destructive");
      a.push("--stdin");
      return invokeChild("run", "run", a, "sequential", {
        stdinText: cmdStr,
        mutating: true,
        summaryInput: cmdStr
      });
    }
  };
  const guestConsole = {
    log: (...vals) => appendConsole("log", vals),
    info: (...vals) => appendConsole("info", vals),
    warn: (...vals) => appendConsole("warn", vals),
    error: (...vals) => appendConsole("error", vals)
  };
  let vmObjectProto;
  const storeFn = (key, value, desc) => {
    if (typeof key !== "string" || key.trim().length === 0) {
      throw new Error("store(key, value, desc?) requires a non-empty string key.");
    }
    if (!isPtcJsonValue(value, vmObjectProto)) {
      throw new Error(
        `store("${key}", ...) value must be JSON-serializable with no reserved keys (__proto__/constructor/prototype).`
      );
    }
    const cleanVal = value === void 0 ? null : JSON.parse(JSON.stringify(value));
    const jsonBytes = utf8Bytes(JSON.stringify(cleanVal));
    if (jsonBytes > PTC_MAX_STORE_VALUE_BYTES) {
      throw new Error(
        `store("${key}", ...) value (${jsonBytes} bytes) exceeds ${PTC_MAX_STORE_VALUE_BYTES}-byte limit.`
      );
    }
    const rec = {
      key: key.trim(),
      value: cleanVal,
      ...typeof desc === "string" && desc.trim().length > 0 ? { desc: desc.trim() } : {},
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      bytes: jsonBytes
    };
    stagedStore.set(rec.key, rec);
    stagedOrder.push(rec);
    return { key: rec.key, bytes: jsonBytes };
  };
  const loadFn = (key) => {
    if (typeof key !== "string" || key.trim().length === 0) return void 0;
    const k = key.trim();
    const rec = stagedStore.get(k) ?? committedStore.get(k);
    if (!rec) return void 0;
    return structuredClone(rec.value);
  };
  const safeSetTimeout = (fn, ms = 0) => {
    const delay = Math.max(0, Math.min(wallClockMs, Number(ms) || 0));
    const t = setTimeout(() => {
      activeGuestTimers.delete(t);
      if (!abortController.signal.aborted) {
        try {
          fn();
        } catch {
        }
      }
    }, delay);
    activeGuestTimers.add(t);
    return activeGuestTimers.size;
  };
  const sandbox = {
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    structuredClone,
    atob,
    btoa,
    setTimeout: safeSetTimeout,
    clearTimeout: () => {
    },
    __gwh_tools: tools,
    __gwh_console: guestConsole,
    __gwh_store: storeFn,
    __gwh_load: loadFn,
    __gwh_args: payload.args !== void 0 ? structuredClone(payload.args) : void 0,
    __gwh_run: void 0
  };
  const vmCtx = vm.createContext(sandbox, {
    name: "gwh-ptc-sandbox",
    codeGeneration: { strings: false, wasm: false }
  });
  vmObjectProto = vm.runInContext("Object.prototype", vmCtx);
  let timedOut = false;
  let guestError;
  let rawReturnValue = void 0;
  const cleanupTimers = () => {
    for (const t of activeGuestTimers) clearTimeout(t);
    activeGuestTimers.clear();
  };
  const wallTimer = setTimeout(() => {
    timedOut = true;
    const err = new Error(`PTC execution exceeded wall-clock timeout (${wallClockMs}ms).`);
    abortController.abort(err);
    scheduler.stop(err);
  }, wallClockMs);
  try {
    const script = new vm.Script(
      `__gwh_run = (async (tools, console, store, load, args) => {
${payload.code}
})(__gwh_tools, __gwh_console, __gwh_store, __gwh_load, __gwh_args);`,
      {
        filename: "gwh-ptc.js",
        importModuleDynamically: () => {
          throw new Error("Dynamic import() is disabled inside gwh ptc sandbox.");
        }
      }
    );
    script.runInContext(vmCtx, { timeout: PTC_SYNC_COMPUTE_TIMEOUT_MS });
    const runPromise = Promise.resolve(sandbox.__gwh_run);
    const timeoutPromise = new Promise((_resolve, reject) => {
      abortController.signal.addEventListener(
        "abort",
        () => reject(abortController.signal.reason ?? new Error("PTC execution timed out.")),
        { once: true }
      );
    });
    rawReturnValue = await Promise.race([runPromise, timeoutPromise]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (timedOut || /Script execution timed out/i.test(msg)) {
      timedOut = true;
      guestError = msg;
      abortController.abort(err);
      scheduler.stop(err);
    } else {
      guestError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
  } finally {
    clearTimeout(wallTimer);
    cleanupTimers();
    if (!timedOut) {
      await scheduler.drain();
    }
  }
  const storeCommitted = !timedOut && stagedOrder.length > 0;
  if (storeCommitted) {
    try {
      commitStagedStore(ctx.cwd, stagedOrder);
    } catch {
    }
  }
  const statusLabel = timedOut ? "timed_out" : guestError ? "failed" : "completed";
  appendPtcHistory(ctx.cwd, {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    description: payload.description,
    status: statusLabel,
    toolCalls: admittedToolCalls,
    mutatedFiles: [...mutatedFilesSet]
  });
  const consoleText = consoleLines.join("\n");
  const failureSummary = (timedOut || guestError) && completedMutations.length > 0 ? formatCompletedBeforeFailure(completedMutations) : "";
  if (timedOut || guestError) {
    const errPayload = {
      status: statusLabel,
      error: guestError ?? "PTC execution failed.",
      toolCalls: admittedToolCalls,
      storeCommitted,
      stagedKeysDiscarded: timedOut ? [...stagedStore.keys()] : [],
      console: consoleText,
      completedBeforeFailureSummary: failureSummary || void 0,
      completedMutations
    };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stdout: JSON.stringify(errPayload, null, 2) + "\n",
        data: errPayload,
        reminderEvent: completedMutations.length > 0 ? { mutated: true } : void 0
      };
    }
    const stderrParts = [`Error: PTC ${statusLabel}: ${guestError ?? "unknown error"}`];
    if (consoleText) stderrParts.push(`--- console ---
${consoleText}`);
    if (failureSummary) stderrParts.push(failureSummary);
    if (timedOut && stagedStore.size > 0) {
      stderrParts.push(
        `[ptc store] Discarded ${stagedStore.size} uncommitted key(s) due to timeout.`
      );
    }
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: stderrParts.join("\n") + "\n",
      data: errPayload,
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : void 0
    };
  }
  let cleanReturn;
  try {
    cleanReturn = normalizeHostJsonValue(rawReturnValue, vmObjectProto);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const failParts = [`Error: Invalid PTC return value: ${msg}`];
    if (failureSummary) failParts.push(failureSummary);
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: failParts.join("\n") + "\n",
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : void 0
    };
  }
  const returnJson = JSON.stringify(cleanReturn);
  const returnBytes = utf8Bytes(returnJson);
  let shownJson = returnJson;
  let shortenReport;
  let spillResult;
  let truncationNotice = "";
  if (returnBytes > maxOuterResultBytes) {
    const shortenBudget = Math.max(512, maxOuterResultBytes - PTC_RETURN_NOTICE_RESERVE_BYTES);
    const shortened = shortenPtcReturnValue(returnJson, shortenBudget);
    shownJson = shortened.text;
    shortenReport = shortened.report;
    spillResult = await spillPtcReturnValue(
      { sessionId: "gwh", turnId: ptcRunId, toolCallId: ptcRunId },
      returnJson,
      createHarnessPtcArtifactWriter(ctx.cwd)
    );
    truncationNotice = ptcReturnTruncationNotice(
      utf8Bytes(shownJson),
      returnBytes,
      spillResult,
      shortenReport
    );
  }
  const storedKeys = storeCommitted ? [...stagedStore.keys()] : [];
  const dataPayload = {
    status: "completed",
    toolCalls: admittedToolCalls,
    storedKeys,
    console: consoleText,
    result: spillResult ? JSON.parse(safeJsonFallback(shownJson)) : cleanReturn,
    truncated: Boolean(spillResult),
    ...spillResult && "path" in spillResult ? { spillPath: spillResult.path, artifactId: spillResult.artifactId } : {},
    ...truncationNotice ? { truncationNotice } : {}
  };
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(dataPayload, null, 2) + "\n",
      data: dataPayload,
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : void 0
    };
  }
  const outParts = [];
  if (consoleText) {
    outParts.push(`--- console ---
${consoleText}`);
  }
  if (spillResult) {
    outParts.push(shownJson);
    outParts.push(truncationNotice);
  } else {
    const pretty = JSON.stringify(cleanReturn, null, 2);
    outParts.push(utf8Bytes(pretty) <= maxOuterResultBytes ? pretty : returnJson);
  }
  if (storedKeys.length > 0) {
    outParts.push(`[ptc store committed: ${storedKeys.join(", ")}]`);
  }
  return {
    exitCode: EXIT_CODES.OK,
    stdout: outParts.join("\n") + "\n",
    data: dataPayload,
    reminderEvent: completedMutations.length > 0 ? { mutated: true } : void 0
  };
}
function safeJsonFallback(text) {
  try {
    JSON.parse(text);
    return text;
  } catch {
    return JSON.stringify(text);
  }
}
var ptcCommands = {
  ptc: handlePtc
};

// src/commands/state.ts
import { spawnSync as spawnSync5 } from "node:child_process";
import fs19 from "node:fs";
import path20 from "node:path";
var MEMORY_MAX_LINES = 200;
var VALID_MEMORY_TYPES = /* @__PURE__ */ new Set(["user", "feedback", "project", "reference", "environment"]);
var VALID_TODO_STATUS = /* @__PURE__ */ new Set(["pending", "in_progress", "completed"]);
var VALID_TODO_PRIORITY = /* @__PURE__ */ new Set(["high", "medium", "low"]);
var SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
var SKIP_WALK_DIRS = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "reference",
  "dist",
  "__pycache__",
  ".venv",
  "venv"
]);
function formatTimestampCompact(date = /* @__PURE__ */ new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
function validateSafeSlug(raw, label) {
  const cleaned = raw.trim().replace(/\.md$/i, "");
  if (!cleaned || cleaned.includes("/") || cleaned.includes("\\") || cleaned.includes("..") || !SAFE_SLUG_RE.test(cleaned)) {
    throw new Error(`Invalid ${label} name "${raw}". Use letters, digits, hyphens, underscores, or dots (no path separators).`);
  }
  return cleaned;
}
var CTX_CHUNK_MAX_LINES = 80;
var CTX_CHUNK_OVERLAP = 10;
var CTX_MAX_DIR_FILES = 200;
function getKbPath(cwd) {
  return path20.join(getStateDir(cwd), "kb.sqlite");
}
async function openKb(cwd) {
  const { DatabaseSync: SqliteDatabaseSync } = await import("node:sqlite");
  const stateDir = getStateDir(cwd);
  fs19.mkdirSync(stateDir, { recursive: true });
  const db = new SqliteDatabaseSync(getKbPath(cwd));
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_meta (
      source TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      chunks INTEGER NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks USING fts5(
      source,
      path,
      line_range,
      heading,
      content,
      tokenize='unicode61'
    );
  `);
  return db;
}
function chunkTextLines(text) {
  const lines = text.split("\n");
  if (lines.length === 0) return [];
  const headingIndices = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const mdHeading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (mdHeading) {
      headingIndices.push({ index: i, title: mdHeading[2].trim().slice(0, 120) });
    }
  }
  const sections = [];
  if (headingIndices.length > 0) {
    if (headingIndices[0].index > 0) {
      sections.push({ start: 0, end: headingIndices[0].index, heading: "(preamble)" });
    }
    for (let h = 0; h < headingIndices.length; h += 1) {
      const start = headingIndices[h].index;
      const end = h + 1 < headingIndices.length ? headingIndices[h + 1].index : lines.length;
      sections.push({ start, end, heading: headingIndices[h].title });
    }
  } else {
    sections.push({ start: 0, end: lines.length, heading: "" });
  }
  const chunks = [];
  for (const sec of sections) {
    const total = sec.end - sec.start;
    if (total <= CTX_CHUNK_MAX_LINES) {
      const slice = lines.slice(sec.start, sec.end).join("\n");
      if (slice.trim().length > 0) {
        chunks.push({
          startLine: sec.start + 1,
          endLine: sec.end,
          heading: sec.heading,
          content: slice
        });
      }
      continue;
    }
    const step = Math.max(1, CTX_CHUNK_MAX_LINES - CTX_CHUNK_OVERLAP);
    for (let pos = sec.start; pos < sec.end; pos += step) {
      const endPos = Math.min(sec.end, pos + CTX_CHUNK_MAX_LINES);
      const slice = lines.slice(pos, endPos).join("\n");
      if (slice.trim().length > 0) {
        chunks.push({
          startLine: pos + 1,
          endLine: endPos,
          heading: sec.heading,
          content: slice
        });
      }
      if (endPos >= sec.end) break;
    }
  }
  return chunks;
}
function collectFilesForIndex(absDir, cwd) {
  const results = [];
  function walk(dir) {
    if (results.length >= CTX_MAX_DIR_FILES) return;
    let entries;
    try {
      entries = fs19.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= CTX_MAX_DIR_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      const full = path20.join(dir, entry.name);
      if (!isPathInside(cwd, full)) continue;
      if (entry.isDirectory()) {
        if (path20.basename(dir) === ".harness" && entry.name === "state") continue;
        walk(full);
      } else if (entry.isFile()) {
        results.push({ absPath: full, displayPath: toDisplayPath(cwd, full) });
      }
    }
  }
  walk(absDir);
  return results;
}
function buildFts5Query(rawQuery) {
  const tokens = rawQuery.trim().split(/\s+/).map((t) => t.replace(/"/g, "").trim()).filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" ");
}
function hasSignificantSymbolPunctuation(rawQuery) {
  return rawQuery.trim().split(/\s+/).some((token) => /[+#.@$%^&*=<>~\\/:|!?]/.test(token));
}
function escapeSqlLike(term) {
  return term.replace(/[\\%_]/g, "\\$&");
}
function runSingleCtxQuery(db, rawQuery, sourceFilter, limit) {
  const ftsQuery = buildFts5Query(rawQuery);
  if (!ftsQuery) return [];
  const forceExactLike = hasSignificantSymbolPunctuation(rawQuery);
  let rows = [];
  if (!forceExactLike) {
    try {
      if (sourceFilter) {
        const stmt = db.prepare(`
          SELECT source, path, line_range, heading,
                 snippet(kb_chunks, 4, '[', ']', '\u2026', 20) AS snippet,
                 bm25(kb_chunks) AS score
          FROM kb_chunks
          WHERE kb_chunks MATCH ? AND (source = ? OR source LIKE ?)
          ORDER BY score ASC
          LIMIT ?
        `);
        rows = stmt.all(ftsQuery, sourceFilter, `${sourceFilter}%`, limit);
      } else {
        const stmt = db.prepare(`
          SELECT source, path, line_range, heading,
                 snippet(kb_chunks, 4, '[', ']', '\u2026', 20) AS snippet,
                 bm25(kb_chunks) AS score
          FROM kb_chunks
          WHERE kb_chunks MATCH ?
          ORDER BY score ASC
          LIMIT ?
        `);
        rows = stmt.all(ftsQuery, limit);
      }
    } catch {
      rows = [];
    }
  }
  if (rows.length === 0) {
    const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length > 0) {
      const whereParts = terms.map(
        () => "(LOWER(content) LIKE ? ESCAPE '\\' OR LOWER(heading) LIKE ? ESCAPE '\\')"
      );
      const params = [];
      for (const term of terms) {
        const pattern = `%${escapeSqlLike(term)}%`;
        params.push(pattern, pattern);
      }
      let sql = `SELECT source, path, line_range, heading, content FROM kb_chunks WHERE ${whereParts.join(" AND ")}`;
      if (sourceFilter) {
        sql += " AND (source = ? OR source LIKE ?)";
        params.push(sourceFilter, `${sourceFilter}%`);
      }
      sql += " LIMIT ?";
      params.push(limit);
      const fallbackRows = db.prepare(sql).all(...params);
      const firstTerm = terms[0];
      return fallbackRows.map((row) => {
        const content = String(row.content ?? "");
        const lower = content.toLowerCase();
        const idx = lower.indexOf(firstTerm);
        let snippet;
        if (idx >= 0) {
          const start = Math.max(0, idx - 60);
          const end = Math.min(content.length, idx + firstTerm.length + 100);
          snippet = `${start > 0 ? "\u2026" : ""}${content.slice(start, end).replace(/\s+/g, " ")}${end < content.length ? "\u2026" : ""}`;
        } else {
          snippet = content.slice(0, 160).replace(/\s+/g, " ");
        }
        return {
          source: String(row.source ?? ""),
          path: String(row.path ?? ""),
          line_range: String(row.line_range ?? ""),
          heading: String(row.heading ?? ""),
          snippet,
          score: 0
        };
      });
    }
  }
  return rows.map((row) => ({
    source: String(row.source ?? ""),
    path: String(row.path ?? ""),
    line_range: String(row.line_range ?? ""),
    heading: String(row.heading ?? ""),
    snippet: String(row.snippet ?? "").replace(/\s+/g, " ").trim(),
    score: typeof row.score === "number" ? Number(row.score.toFixed(4)) : 0
  }));
}
async function handleCtx(args, ctx) {
  const sub = args[0] ?? "stats";
  const rest = args.slice(1);
  if (sub === "index") {
    const sourceLabel = extractFlagValue(rest, "--source", "-s");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--source", "-s"]));
    const targetArg = positionals[0];
    if (!targetArg) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh ctx index <path> [--source <label>]"
      };
    }
    const resolved = resolveWorkspacePath(ctx.cwd, targetArg);
    if (!fs19.existsSync(resolved.absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Path not found: ${resolved.displayPath}`
      };
    }
    const stat2 = fs19.statSync(resolved.absPath);
    const filesToIndex = stat2.isDirectory() ? collectFilesForIndex(resolved.absPath, ctx.cwd) : [{ absPath: resolved.absPath, displayPath: resolved.displayPath }];
    const effectiveSource = sourceLabel?.trim() || resolved.displayPath;
    const db = await openKb(ctx.cwd);
    let totalChunks = 0;
    let indexedFiles = 0;
    let skippedFiles = 0;
    try {
      db.exec("BEGIN");
      if (stat2.isDirectory()) {
        db.prepare("DELETE FROM kb_chunks WHERE source = ?").run(effectiveSource);
      } else {
        db.prepare("DELETE FROM kb_chunks WHERE source = ? AND path = ?").run(
          effectiveSource,
          resolved.displayPath
        );
      }
      const insertChunk = db.prepare(
        "INSERT INTO kb_chunks (source, path, line_range, heading, content) VALUES (?, ?, ?, ?, ?)"
      );
      for (const file of filesToIndex) {
        let decodedText;
        try {
          decodedText = readDecodedTextFile(file.absPath, file.displayPath).text;
        } catch (err) {
          if (!stat2.isDirectory()) {
            db.exec("ROLLBACK");
            throw err;
          }
          skippedFiles += 1;
          continue;
        }
        const chunks = chunkTextLines(decodedText);
        for (const chunk of chunks) {
          insertChunk.run(
            effectiveSource,
            file.displayPath,
            `${chunk.startLine}-${chunk.endLine}`,
            chunk.heading,
            chunk.content
          );
          totalChunks += 1;
        }
        indexedFiles += 1;
      }
      const sourceCountRow = db.prepare("SELECT COUNT(*) AS cnt FROM kb_chunks WHERE source = ?").get(effectiveSource);
      const sourceTotalChunks = Number(sourceCountRow?.cnt ?? totalChunks);
      db.prepare(
        "INSERT OR REPLACE INTO kb_meta (source, path, chunks, indexed_at) VALUES (?, ?, ?, ?)"
      ).run(effectiveSource, resolved.displayPath, sourceTotalChunks, (/* @__PURE__ */ new Date()).toISOString());
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
      }
      throw err;
    } finally {
      db.close();
    }
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            source: effectiveSource,
            path: resolved.displayPath,
            indexedFiles,
            skippedFiles,
            chunks: totalChunks
          },
          null,
          2
        )
      };
    }
    const skipNote = skippedFiles > 0 ? `, skipped ${skippedFiles} binary/unreadable` : "";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Indexed ${totalChunks} chunk(s) from ${indexedFiles} file(s) at ${resolved.displayPath} (source: "${effectiveSource}"${skipNote}).`
    };
  }
  if (sub === "search") {
    const sourceFilter = extractFlagValue(rest, "--source", "-s");
    const limitRaw = extractFlagValue(rest, "--limit", "-n");
    const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 8) : 8;
    const queries = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--source", "-s", "--limit", "-n"]));
    if (queries.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh ctx search <query...> [--source <filter>] [--limit 8]"
      };
    }
    const kbPath = getKbPath(ctx.cwd);
    if (!fs19.existsSync(kbPath)) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: ctx.json ? JSON.stringify({ queries, results: [] }, null, 2) : "Knowledge base is empty. Index files first with `gwh ctx index <path>`."
      };
    }
    const db = await openKb(ctx.cwd);
    const grouped = [];
    try {
      for (const q of queries) {
        const hits = runSingleCtxQuery(db, q, sourceFilter, limit);
        grouped.push({ query: q, hits });
      }
    } finally {
      db.close();
    }
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ sourceFilter: sourceFilter ?? null, results: grouped }, null, 2)
      };
    }
    const lines = [];
    for (const group of grouped) {
      lines.push(`### Query: "${group.query}" (${group.hits.length} hit(s))`);
      if (group.hits.length === 0) {
        lines.push("  (no matches)");
        continue;
      }
      for (const hit of group.hits) {
        const headingPart = hit.heading ? ` [${hit.heading}]` : "";
        lines.push(`- ${hit.path}:${hit.line_range} (${hit.source})${headingPart} \u2014 ${hit.snippet}`);
      }
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }
  if (sub === "stats") {
    const kbPath = getKbPath(ctx.cwd);
    if (!fs19.existsSync(kbPath)) {
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify({ exists: false, sources: [], totalChunks: 0, dbBytes: 0 }, null, 2)
        };
      }
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "KB stats: 0 sources, 0 chunks, 0 bytes (not initialized yet)."
      };
    }
    const db = await openKb(ctx.cwd);
    let sources = [];
    let totalChunks = 0;
    try {
      sources = db.prepare("SELECT source, path, chunks, indexed_at FROM kb_meta ORDER BY indexed_at DESC").all();
      const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM kb_chunks").get();
      totalChunks = Number(countRow?.cnt ?? 0);
    } finally {
      db.close();
    }
    const dbBytes = fs19.statSync(kbPath).size;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            exists: true,
            dbPath: toDisplayPath(ctx.cwd, kbPath),
            dbBytes,
            sourceCount: sources.length,
            totalChunks,
            sources
          },
          null,
          2
        )
      };
    }
    const lines = [
      `KB stats: ${sources.length} source(s), ${totalChunks} chunk(s), ${dbBytes} bytes (${toDisplayPath(ctx.cwd, kbPath)})`
    ];
    for (const s of sources) {
      lines.push(`- ${s.source}: ${s.chunks} chunk(s) (${s.path}, indexed ${s.indexed_at})`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }
  if (sub === "purge") {
    if (!hasFlag(rest, "--confirm")) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Refusing to purge FTS5 knowledge base without `--confirm` flag."
      };
    }
    const kbPath = getKbPath(ctx.cwd);
    if (fs19.existsSync(kbPath)) {
      const db = await openKb(ctx.cwd);
      try {
        db.exec("DELETE FROM kb_chunks; DELETE FROM kb_meta; VACUUM;");
      } finally {
        db.close();
      }
    }
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify({ purged: true }, null, 2) };
    }
    return { exitCode: EXIT_CODES.OK, stdout: "Purged FTS5 knowledge base (.harness/state/kb.sqlite)." };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown ctx subcommand: "${sub}". Available: index, search, stats, purge`
  };
}
function formatTodoTable(todos) {
  const counts = {
    total: todos.length,
    pending: todos.filter((t) => t.status === "pending").length,
    in_progress: todos.filter((t) => t.status === "in_progress").length,
    completed: todos.filter((t) => t.status === "completed").length
  };
  if (todos.length === 0) {
    return "No todos.\nSummary: total=0 pending=0 in_progress=0 completed=0";
  }
  const badge = (status) => {
    switch (status) {
      case "in_progress":
        return "[>]";
      case "completed":
        return "[x]";
      case "pending":
        return "[ ]";
    }
  };
  const lines = todos.map((item, idx) => {
    const prio = item.priority ? ` (${item.priority})` : "";
    return `${idx + 1}. ${badge(item.status)} ${item.content}${prio}`;
  });
  lines.push(
    `Summary: total=${counts.total} pending=${counts.pending} in_progress=${counts.in_progress} completed=${counts.completed}`
  );
  return lines.join("\n");
}
async function handleTodo(args, ctx) {
  const sub = args[0] ?? "read";
  const rest = args.slice(1);
  if (sub === "read" || sub === "list") {
    const todos = loadTodos(ctx.cwd);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            total: todos.length,
            pending: todos.filter((t) => t.status === "pending").length,
            in_progress: todos.filter((t) => t.status === "in_progress").length,
            completed: todos.filter((t) => t.status === "completed").length,
            todos
          },
          null,
          2
        )
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: formatTodoTable(todos) };
  }
  if (sub === "write") {
    let rawPayload;
    try {
      rawPayload = loadJsonPayload(rest, ctx, { fallbackToPipedStdin: true });
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: err instanceof Error ? err.message : String(err)
      };
    }
    const list = Array.isArray(rawPayload) ? rawPayload : typeof rawPayload === "object" && rawPayload !== null && Array.isArray(rawPayload.todos) ? rawPayload.todos : null;
    if (!list) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Expected a JSON array of todo items: [{"content": "...", "status": "pending|in_progress|completed", "priority": "high|medium|low"}]'
      };
    }
    const normalized = [];
    let inProgressCount = 0;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (typeof item !== "object" || item === null) {
        return { exitCode: EXIT_CODES.ERROR, stderr: `Todo item #${i + 1} must be an object.` };
      }
      const rec = item;
      const content = typeof rec.content === "string" ? rec.content.trim() : "";
      if (!content) {
        return { exitCode: EXIT_CODES.ERROR, stderr: `Todo item #${i + 1} has empty "content".` };
      }
      const status = rec.status;
      if (!VALID_TODO_STATUS.has(status)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Todo item #${i + 1} has invalid status "${String(rec.status)}". Allowed: pending, in_progress, completed.`
        };
      }
      if (status === "in_progress") inProgressCount += 1;
      let priority;
      if (rec.priority !== void 0) {
        if (!VALID_TODO_PRIORITY.has(rec.priority)) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Todo item #${i + 1} has invalid priority "${String(rec.priority)}". Allowed: high, medium, low.`
          };
        }
        priority = rec.priority;
      }
      normalized.push(priority ? { content, status, priority } : { content, status });
    }
    if (inProgressCount > 1) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Todo invariant violated: at most 1 item may be "in_progress" (got ${inProgressCount}). Finish or pause the active task first.`
      };
    }
    saveTodos(ctx.cwd, normalized);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ updated: true, count: normalized.length, todos: normalized }, null, 2),
        reminderEvent: { command: "todo", subcommand: "write", todoUpdated: true }
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: formatTodoTable(normalized),
      reminderEvent: { command: "todo", subcommand: "write", todoUpdated: true }
    };
  }
  if (sub === "clear") {
    saveTodos(ctx.cwd, []);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: ctx.json ? JSON.stringify({ cleared: true, total: 0 }) : "Cleared todos (total=0).",
      reminderEvent: { command: "todo", subcommand: "clear", todoUpdated: true }
    };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown todo subcommand: "${sub}". Available: read, write, clear`
  };
}
function getMemoryDir(cwd) {
  return path20.join(getHarnessDir(cwd), "memory");
}
function getMemoryIndexPath(cwd) {
  return path20.join(getMemoryDir(cwd), "MEMORY.md");
}
var MEMORY_INDEX_HEADER = [
  "# Project Memory Index",
  "",
  "> One-line pointers to durable cross-session facts (max 200 lines). Read the linked file before acting on it; always verify remembered facts against current workspace files.",
  ""
];
function ensureMemoryIndexLines(indexPath) {
  if (!fs19.existsSync(indexPath)) {
    return [...MEMORY_INDEX_HEADER];
  }
  const raw = fs19.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.length > 0 ? lines : [...MEMORY_INDEX_HEADER];
}
function updateMemoryIndexPointer(cwd, entry) {
  const indexPath = getMemoryIndexPath(cwd);
  const lines = ensureMemoryIndexLines(indexPath);
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const shortDesc = entry.description.replace(/\s+/g, " ").trim().slice(0, 140);
  const pointerLine = `- [${entry.type}] [${entry.name}](${entry.name}.md) (${today}) \u2014 ${shortDesc}`;
  const linkNeedle = `(${entry.name}.md)`;
  const existingIdx = lines.findIndex((l) => l.includes(linkNeedle));
  if (existingIdx >= 0) {
    lines[existingIdx] = pointerLine;
  } else {
    lines.push(pointerLine);
  }
  let trimmedOld = 0;
  while (lines.length > MEMORY_MAX_LINES) {
    const oldestPointerIdx = lines.findIndex((l) => l.trimStart().startsWith("- ["));
    if (oldestPointerIdx >= 0 && oldestPointerIdx < lines.length - 1) {
      lines.splice(oldestPointerIdx, 1);
      trimmedOld += 1;
    } else {
      lines.shift();
      trimmedOld += 1;
    }
  }
  atomicWriteTextSync(indexPath, `${lines.join("\n")}
`, "utf-8", "\n");
  return { lineCount: lines.length, trimmedOld };
}
function removeMemoryIndexPointer(cwd, name) {
  const indexPath = getMemoryIndexPath(cwd);
  if (!fs19.existsSync(indexPath)) return false;
  const lines = ensureMemoryIndexLines(indexPath);
  const linkNeedle = `(${name}.md)`;
  const filtered = lines.filter((l) => !l.includes(linkNeedle));
  if (filtered.length === lines.length) return false;
  atomicWriteTextSync(indexPath, `${filtered.join("\n")}
`, "utf-8", "\n");
  return true;
}
async function handleMemory(args, ctx) {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  const memDir = getMemoryDir(ctx.cwd);
  const indexPath = getMemoryIndexPath(ctx.cwd);
  if (sub === "list") {
    const items = [];
    if (fs19.existsSync(memDir)) {
      const files = fs19.readdirSync(memDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith(".md") && d.name.toUpperCase() !== "MEMORY.MD").sort((a, b) => a.name.localeCompare(b.name));
      for (const file of files) {
        const full = path20.join(memDir, file.name);
        try {
          const content = fs19.readFileSync(full, "utf8");
          const fm = parseSkillFrontmatter(content);
          items.push({
            name: fm.name || file.name.slice(0, -3),
            type: fm.raw.type || "unknown",
            description: fm.description || "(no description)",
            path: toDisplayPath(ctx.cwd, full)
          });
        } catch {
          items.push({
            name: file.name.slice(0, -3),
            type: "error",
            description: "(unreadable)",
            path: toDisplayPath(ctx.cwd, full)
          });
        }
      }
    }
    const indexLineCount = fs19.existsSync(indexPath) ? fs19.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n").trimEnd().split("\n").length : 0;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            count: items.length,
            indexLines: indexLineCount,
            indexMaxLines: MEMORY_MAX_LINES,
            memories: items
          },
          null,
          2
        )
      };
    }
    if (items.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `No memory files in .harness/memory/ (MEMORY.md: ${indexLineCount}/${MEMORY_MAX_LINES} lines).`
      };
    }
    const lines = [
      `Memories (${items.length} file(s), MEMORY.md: ${indexLineCount}/${MEMORY_MAX_LINES} lines):`,
      ...items.map((m) => `- [${m.type}] ${m.name}: ${m.description} (${m.path})`)
    ];
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }
  if (sub === "read") {
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set());
    const rawName = positionals[0];
    if (!rawName) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh memory read <name>" };
    }
    let slug;
    try {
      slug = validateSafeSlug(rawName, "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    const target = path20.join(memDir, `${slug}.md`);
    const resolved = resolveWorkspacePath(ctx.cwd, toDisplayPath(ctx.cwd, target));
    if (!fs19.existsSync(resolved.absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Memory not found: ${slug} (.harness/memory/${slug}.md)`
      };
    }
    const content = fs19.readFileSync(resolved.absPath, "utf8");
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ name: slug, path: resolved.displayPath, content }, null, 2)
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: content.trimEnd() };
  }
  if (sub === "write") {
    let payload;
    try {
      payload = loadJsonPayload(rest, ctx, { fallbackToPipedStdin: true });
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    let slug;
    try {
      slug = validateSafeSlug(String(payload.name ?? ""), "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    const description = typeof payload.description === "string" ? payload.description.trim() : "";
    const type = typeof payload.type === "string" ? payload.type.trim().toLowerCase() : "";
    const rawBody = typeof payload.body === "string" ? payload.body.trim() : "";
    if (!description) {
      return { exitCode: EXIT_CODES.ERROR, stderr: 'Memory payload requires non-empty "description".' };
    }
    if (!VALID_MEMORY_TYPES.has(type)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid memory type "${type}". Allowed: user, feedback, project, reference, environment.`
      };
    }
    if (!rawBody) {
      return { exitCode: EXIT_CODES.ERROR, stderr: 'Memory payload requires non-empty "body".' };
    }
    const bodyParts = [rawBody];
    const why = payload.why?.trim();
    const howToApply = (payload.howToApply ?? payload.how_to_apply)?.trim();
    if (why && !/\*\*?Why:\*\*?/i.test(rawBody)) {
      bodyParts.push(`**Why:** ${why}`);
    }
    if (howToApply && !/\*\*?How to apply:\*\*?/i.test(rawBody)) {
      bodyParts.push(`**How to apply:** ${howToApply}`);
    }
    const safeDescYaml = description.replace(/\r?\n/g, " ");
    const fileContent = [
      "---",
      `name: ${slug}`,
      `description: ${safeDescYaml}`,
      `type: ${type}`,
      "---",
      "",
      bodyParts.join("\n\n"),
      ""
    ].join("\n");
    fs19.mkdirSync(memDir, { recursive: true });
    const targetPath = path20.join(memDir, `${slug}.md`);
    atomicWriteTextSync(targetPath, fileContent, "utf-8", "\n");
    const { lineCount, trimmedOld } = updateMemoryIndexPointer(ctx.cwd, {
      name: slug,
      type,
      description: safeDescYaml
    });
    const displayPath = toDisplayPath(ctx.cwd, targetPath);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: slug, type, path: displayPath, indexLines: lineCount, trimmedOld },
          null,
          2
        )
      };
    }
    const trimNote = trimmedOld > 0 ? ` (trimmed ${trimmedOld} oldest index line(s) to stay <=${MEMORY_MAX_LINES})` : "";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Saved memory "${slug}" (${type}) to ${displayPath}; MEMORY.md now ${lineCount}/${MEMORY_MAX_LINES} lines${trimNote}.`
    };
  }
  if (sub === "remove" || sub === "delete" || sub === "rm") {
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set());
    const rawName = positionals[0];
    if (!rawName) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh memory remove <name>" };
    }
    let slug;
    try {
      slug = validateSafeSlug(rawName, "memory");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    const targetPath = path20.join(memDir, `${slug}.md`);
    const existed = fs19.existsSync(targetPath);
    if (existed) {
      fs19.unlinkSync(targetPath);
    }
    const removedFromIndex = removeMemoryIndexPointer(ctx.cwd, slug);
    if (!existed && !removedFromIndex) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Memory not found: "${slug}".`
      };
    }
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ name: slug, deletedFile: existed, removedFromIndex }, null, 2)
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Removed memory "${slug}" (file deleted: ${existed}, index updated: ${removedFromIndex}).`
    };
  }
  if (sub === "check") {
    const errors = [];
    const warnings = [];
    let lineCount = 0;
    const referencedFiles = /* @__PURE__ */ new Set();
    if (!fs19.existsSync(memDir)) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: ctx.json ? JSON.stringify({ ok: true, lineCount: 0, errors: [], warnings: [] }, null, 2) : "Memory check: OK (.harness/memory/ not initialized yet)."
      };
    }
    if (!fs19.existsSync(indexPath)) {
      warnings.push("MEMORY.md index file does not exist yet.");
    } else {
      const raw = fs19.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
      const lines = raw.trimEnd().split("\n");
      lineCount = raw.trim().length === 0 ? 0 : lines.length;
      if (lineCount > MEMORY_MAX_LINES) {
        errors.push(`MEMORY.md has ${lineCount} lines (exceeds hard cap of ${MEMORY_MAX_LINES}).`);
      }
      const linkRe = /\]\(([^)]+\.md)\)/g;
      for (let i = 0; i < lines.length; i += 1) {
        let m;
        while ((m = linkRe.exec(lines[i])) !== null) {
          const linked = m[1].trim();
          referencedFiles.add(linked);
          const resolvedLink = path20.resolve(memDir, linked);
          if (!isPathInside(memDir, resolvedLink)) {
            errors.push(`MEMORY.md line ${i + 1}: link "${linked}" escapes .harness/memory/.`);
          } else if (!fs19.existsSync(resolvedLink)) {
            errors.push(`MEMORY.md line ${i + 1}: broken link to missing file "${linked}".`);
          }
        }
      }
    }
    const mdFiles = fs19.readdirSync(memDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith(".md") && d.name.toUpperCase() !== "MEMORY.MD").map((d) => d.name).sort();
    for (const fileName of mdFiles) {
      if (!referencedFiles.has(fileName)) {
        warnings.push(`Orphan memory file not linked from MEMORY.md: ${fileName}`);
      }
      const content = fs19.readFileSync(path20.join(memDir, fileName), "utf8");
      const fm = parseSkillFrontmatter(content);
      if (!fm.hasFrontmatter) {
        errors.push(`${fileName}: missing YAML frontmatter.`);
      } else {
        if (!fm.name) errors.push(`${fileName}: missing frontmatter "name".`);
        if (!fm.description) errors.push(`${fileName}: missing frontmatter "description".`);
        const memType = (fm.raw.type ?? "").toLowerCase();
        if (!VALID_MEMORY_TYPES.has(memType)) {
          errors.push(`${fileName}: invalid frontmatter type "${fm.raw.type ?? ""}".`);
        }
      }
    }
    if (ctx.json) {
      return {
        exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            ok: errors.length === 0,
            lineCount,
            maxLines: MEMORY_MAX_LINES,
            fileCount: mdFiles.length,
            errors,
            warnings
          },
          null,
          2
        )
      };
    }
    const out = [
      `Memory check: ${errors.length === 0 ? "PASS" : "FAIL"} (${mdFiles.length} file(s), MEMORY.md ${lineCount}/${MEMORY_MAX_LINES} lines, ${errors.length} error(s), ${warnings.length} warning(s))`,
      ...errors.map((e) => `[ERROR] ${e}`),
      ...warnings.map((w) => `[WARN]  ${w}`)
    ];
    return {
      exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: out.join("\n")
    };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown memory subcommand: "${sub}". Available: list, read, write, remove, check`
  };
}
function getWorkingMemoryRoot(cwd) {
  return path20.join(getHarnessDir(cwd), "working-memory");
}
function listWorkingMemoryTasks(cwd) {
  const wmRoot = getWorkingMemoryRoot(cwd);
  if (!fs19.existsSync(wmRoot)) return [];
  const entries = fs19.readdirSync(wmRoot, { withFileTypes: true });
  const tasks = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const taskDir = path20.join(wmRoot, entry.name);
    const specPath = path20.join(taskDir, "spec.md");
    const evidencePath = path20.join(taskDir, "evidence.md");
    let mtimeMs = 0;
    let specBytes = 0;
    let evidenceBytes = 0;
    try {
      mtimeMs = fs19.statSync(taskDir).mtimeMs;
      if (fs19.existsSync(specPath)) {
        const s = fs19.statSync(specPath);
        specBytes = s.size;
        mtimeMs = Math.max(mtimeMs, s.mtimeMs);
      }
      if (fs19.existsSync(evidencePath)) {
        const e = fs19.statSync(evidencePath);
        evidenceBytes = e.size;
        mtimeMs = Math.max(mtimeMs, e.mtimeMs);
      }
    } catch {
      continue;
    }
    tasks.push({ task: entry.name, dir: taskDir, mtimeMs, specBytes, evidenceBytes });
  }
  tasks.sort((a, b) => b.mtimeMs - a.mtimeMs || a.task.localeCompare(b.task));
  return tasks;
}
function buildSpecTemplate(task) {
  return [
    `# Working Memory Spec \u2014 ${task}`,
    "",
    "> **Rule:** Record ONLY current accepted truth here. Put failed attempts, contradictions, and open questions in `evidence.md`.",
    "",
    "## Goal",
    "- (define exact outcome and acceptance criteria)",
    "",
    "## Accepted Decisions",
    "- ",
    "",
    "## Active Constraints",
    "- ",
    "",
    "## Verification Criteria",
    "- ",
    ""
  ].join("\n");
}
function buildEvidenceTemplate(task) {
  return [
    `# Working Memory Evidence \u2014 ${task}`,
    "",
    "> **Rule:** Record observations, failed attempts, contradictions, hypotheses, and unresolved questions here.",
    "",
    "## Verified Observations",
    "- ",
    "",
    "## Failed Attempts & Contradictions",
    "- ",
    "",
    "## Open Items",
    "- ",
    ""
  ].join("\n");
}
async function handleWm(args, ctx) {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  if (sub === "list") {
    const tasks = listWorkingMemoryTasks(ctx.cwd);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            count: tasks.length,
            tasks: tasks.map((t) => ({
              task: t.task,
              path: toDisplayPath(ctx.cwd, t.dir),
              specBytes: t.specBytes,
              evidenceBytes: t.evidenceBytes,
              updatedAt: new Date(t.mtimeMs).toISOString()
            }))
          },
          null,
          2
        )
      };
    }
    if (tasks.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "No working-memory tasks. Initialize one with `gwh wm init <task>`."
      };
    }
    const lines = [
      `Working Memory Tasks (${tasks.length}):`,
      ...tasks.map(
        (t) => `- ${t.task} (spec.md: ${t.specBytes}B, evidence.md: ${t.evidenceBytes}B, updated ${new Date(t.mtimeMs).toISOString()})`
      )
    ];
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }
  if (sub === "init") {
    const force = hasFlag(rest, "--force");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set());
    const rawTask = positionals[0];
    if (!rawTask) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh wm init <task> [--force]" };
    }
    let task;
    try {
      task = validateSafeSlug(rawTask, "working-memory task");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    const taskDir = path20.join(getWorkingMemoryRoot(ctx.cwd), task);
    fs19.mkdirSync(taskDir, { recursive: true });
    const specPath = path20.join(taskDir, "spec.md");
    const evidencePath = path20.join(taskDir, "evidence.md");
    const created = [];
    if (force || !fs19.existsSync(specPath)) {
      atomicWriteTextSync(specPath, buildSpecTemplate(task), "utf-8", "\n");
      created.push(toDisplayPath(ctx.cwd, specPath));
    }
    if (force || !fs19.existsSync(evidencePath)) {
      atomicWriteTextSync(evidencePath, buildEvidenceTemplate(task), "utf-8", "\n");
      created.push(toDisplayPath(ctx.cwd, evidencePath));
    }
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            task,
            dir: toDisplayPath(ctx.cwd, taskDir),
            created
          },
          null,
          2
        )
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: created.length > 0 ? `Initialized working memory "${task}": ${created.join(", ")}` : `Working memory "${task}" already exists at ${toDisplayPath(ctx.cwd, taskDir)} (use --force to reset).`
    };
  }
  if (sub === "show") {
    const fileFilter = extractFlagValue(rest, "--file")?.toLowerCase();
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--file"]));
    let task = positionals[0];
    if (!task) {
      const tasks = listWorkingMemoryTasks(ctx.cwd);
      if (tasks.length === 0) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: "No working-memory tasks found. Create one via `gwh wm init <task>`."
        };
      }
      task = tasks[0].task;
    } else {
      try {
        task = validateSafeSlug(task, "working-memory task");
      } catch (err) {
        return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
      }
    }
    const taskDir = path20.join(getWorkingMemoryRoot(ctx.cwd), task);
    if (!fs19.existsSync(taskDir)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Working memory task not found: "${task}".`
      };
    }
    if (fileFilter && fileFilter !== "spec" && fileFilter !== "evidence") {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid --file "${fileFilter}". Allowed: spec, evidence.`
      };
    }
    const specPath = path20.join(taskDir, "spec.md");
    const evidencePath = path20.join(taskDir, "evidence.md");
    const specText = fs19.existsSync(specPath) ? fs19.readFileSync(specPath, "utf8").trimEnd() : "(missing)";
    const evidenceText = fs19.existsSync(evidencePath) ? fs19.readFileSync(evidencePath, "utf8").trimEnd() : "(missing)";
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            task,
            spec: fileFilter === "evidence" ? void 0 : specText,
            evidence: fileFilter === "spec" ? void 0 : evidenceText
          },
          null,
          2
        )
      };
    }
    const parts = [];
    if (!fileFilter || fileFilter === "spec") {
      parts.push(`=== ${toDisplayPath(ctx.cwd, specPath)} ===
${specText}`);
    }
    if (!fileFilter || fileFilter === "evidence") {
      parts.push(`=== ${toDisplayPath(ctx.cwd, evidencePath)} ===
${evidenceText}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: parts.join("\n\n") };
  }
  if (sub === "update") {
    const fileKind = extractFlagValue(rest, "--file")?.toLowerCase();
    const contentFlag = extractFlagValue(rest, "--content");
    const append = hasFlag(rest, "--append");
    const positionals = getPositionalArgs(rest, /* @__PURE__ */ new Set(["--file", "--content", "--args-file"]));
    const rawTask = positionals[0];
    if (!rawTask || fileKind !== "spec" && fileKind !== "evidence") {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh wm update <task> --file spec|evidence [--append] [--stdin | --args-file <path> | --content <text>]"
      };
    }
    let task;
    try {
      task = validateSafeSlug(rawTask, "working-memory task");
    } catch (err) {
      return { exitCode: EXIT_CODES.ERROR, stderr: err instanceof Error ? err.message : String(err) };
    }
    let text = contentFlag ?? "";
    if (!text) {
      const payload = loadPayloadInput(rest, ctx, { fallbackToPipedStdin: true });
      text = payload.raw;
    }
    if (text.trim().length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "No content provided. Pass --stdin, --args-file <path>, or --content <text>."
      };
    }
    const taskDir = path20.join(getWorkingMemoryRoot(ctx.cwd), task);
    fs19.mkdirSync(taskDir, { recursive: true });
    const specPath = path20.join(taskDir, "spec.md");
    const evidencePath = path20.join(taskDir, "evidence.md");
    if (!fs19.existsSync(specPath)) atomicWriteTextSync(specPath, buildSpecTemplate(task), "utf-8", "\n");
    if (!fs19.existsSync(evidencePath)) {
      atomicWriteTextSync(evidencePath, buildEvidenceTemplate(task), "utf-8", "\n");
    }
    const targetPath = fileKind === "spec" ? specPath : evidencePath;
    const normalizedInput = text.replace(/\r\n/g, "\n").trimEnd();
    let nextContent;
    if (append) {
      const current = fs19.readFileSync(targetPath, "utf8").replace(/\r\n/g, "\n").trimEnd();
      nextContent = `${current}

${normalizedInput}
`;
    } else {
      nextContent = `${normalizedInput}
`;
    }
    atomicWriteTextSync(targetPath, nextContent, "utf-8", "\n");
    const displayPath = toDisplayPath(ctx.cwd, targetPath);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ task, file: fileKind, mode: append ? "append" : "replace", path: displayPath }, null, 2)
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `${append ? "Appended to" : "Updated"} ${displayPath}.`
    };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown wm subcommand: "${sub}". Available: init, show, update, list`
  };
}
function runGitReadOnly(cwd, gitArgs) {
  try {
    const res = spawnSync5("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 5e3,
      windowsHide: true
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}
function findRecentModifiedFiles(cwd, topN = 5) {
  const absCwd = path20.resolve(cwd);
  const found = [];
  function walk(dir, depth) {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs19.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      const full = path20.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".harness") {
          continue;
        }
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = fs19.statSync(full);
          found.push({ path: toDisplayPath(absCwd, full), mtimeMs: st.mtimeMs });
        } catch {
        }
      }
    }
  }
  walk(absCwd, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, topN).map((f) => ({
    path: f.path,
    mtimeIso: new Date(f.mtimeMs).toISOString()
  }));
}
function detectGitBranch(cwd) {
  const inside = runGitReadOnly(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") {
    return { isRepo: false, branch: null, unborn: false };
  }
  const headBranch = runGitReadOnly(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (headBranch) {
    return { isRepo: true, branch: headBranch, unborn: false };
  }
  const symBranch = runGitReadOnly(cwd, ["symbolic-ref", "--short", "HEAD"]);
  return { isRepo: true, branch: symBranch || "HEAD", unborn: true };
}
var SECRET_REDACTION_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{24,}/gi,
  /((?:api[_-]?key|secret|password|passwd|access[_-]?token)\s*[:=]\s*["']?)[^\s"'`)\],;\n]{8,}/gi
];
function redactSecrets(text) {
  let result = text;
  let redactionCount = 0;
  for (const pattern of SECRET_REDACTION_PATTERNS) {
    result = result.replace(pattern, (...matchArgs) => {
      redactionCount += 1;
      const maybePrefix = matchArgs[1];
      if (typeof maybePrefix === "string" && maybePrefix.length > 0 && matchArgs.length >= 4) {
        return `${maybePrefix}[REDACTED_SECRET]`;
      }
      return "[REDACTED_SECRET]";
    });
  }
  return { redactedText: result, redactionCount };
}
async function handleHandoff(args, ctx) {
  const noteFlag = extractFlagValue(args, "--note");
  const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: false });
  const customNote = (noteFlag ?? payload.raw ?? "").trim();
  const gitInfo = detectGitBranch(ctx.cwd);
  const branch = gitInfo.isRepo ? `${gitInfo.branch ?? "HEAD"}${gitInfo.unborn ? " (unborn)" : ""}` : null;
  const gitStatus = gitInfo.isRepo ? runGitReadOnly(ctx.cwd, ["status", "--short"]) : null;
  const diffStat = gitInfo.isRepo ? runGitReadOnly(ctx.cwd, gitInfo.unborn ? ["diff", "--cached", "--stat"] : ["diff", "--stat"]) : null;
  const recentFiles = findRecentModifiedFiles(ctx.cwd, 5);
  const todos = loadTodos(ctx.cwd);
  const inProgressTodos = todos.filter((t) => t.status === "in_progress");
  const pendingTodos = todos.filter((t) => t.status === "pending");
  const completedCount = todos.filter((t) => t.status === "completed").length;
  const wmTasks = listWorkingMemoryTasks(ctx.cwd);
  const memIndexExists = fs19.existsSync(getMemoryIndexPath(ctx.cwd));
  const runHistory = loadRunHistory(ctx.cwd).slice(-10);
  const failingRuns = runHistory.filter((r) => r.isError);
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);
  const activeOrUnreadJobs = [...jobsSummary.running, ...jobsSummary.unreadCompleted];
  const lastVerify = loadVerifyLast(ctx.cwd);
  const allSkills = discoverSkills(ctx.cwd, ctx.globalHome);
  const hintTokens = [
    ...inProgressTodos.map((t) => t.content),
    ...pendingTodos.slice(0, 3).map((t) => t.content),
    ...recentFiles.map((f) => path20.basename(f.path))
  ].join(" ");
  const suggested = hintTokens.trim().length > 0 ? searchSkillsCatalog(hintTokens, allSkills, 5).map((h) => h.skill.name) : [];
  const defaultCore = ["using-harness", "verification-before-completion"].filter(
    (name) => allSkills.some((s) => s.name === name)
  );
  const suggestedSkills = [.../* @__PURE__ */ new Set([...defaultCore, ...suggested])].slice(0, 6);
  const generatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const ts = formatTimestampCompact();
  const outPath = path20.join(getStateDir(ctx.cwd), `handoff-${ts}.md`);
  const displayOutPath = toDisplayPath(ctx.cwd, outPath);
  const rawDocLines = [
    `# Session Handoff Package (${generatedAt})`,
    "",
    "Resume this task in a fresh Gemini Web **Task Mode** chat by running `gwh boot` first, then following the 9-section handoff below without re-asking settled questions.",
    "",
    "## Auto-Collected Workspace Snapshot",
    `- **Workspace**: \`${path20.resolve(ctx.cwd).replace(/\\/g, "/")}\``,
    `- **Git Branch**: ${branch ?? "(not a git repository)"}`,
    `- **Git Status**: ${gitStatus ? `
\`\`\`text
${gitStatus.split("\n").slice(0, 25).join("\n")}
\`\`\`` : "clean / n/a"}`,
    `- **Git Diff Stat**: ${diffStat ? `
\`\`\`text
${diffStat}
\`\`\`` : "none"}`,
    `- **Top-5 Recently Modified Files**:`,
    ...recentFiles.length > 0 ? recentFiles.map((f) => `  - \`${f.path}\` (${f.mtimeIso})`) : ["  - (none detected)"],
    `- **Unverified Dirty Files**: ${dirtyFiles.length > 0 ? dirtyFiles.map((f) => `\`${f}\``).join(", ") : "none"}`,
    `- **Last Verify Verdict**: ${lastVerify ? `**${lastVerify.verdict}** (reviewTier=\`${lastVerify.reviewTier}\`, ${lastVerify.checks.filter((c) => c.passed).length}/${lastVerify.checks.length} cmds passed, ${lastVerify.doneChecks.filter((d) => d.status === "passed").length}/${lastVerify.doneChecks.length} assertions passed, ${lastVerify.timestamp})${lastVerify.nextAction ? ` \u2014 Next: ${lastVerify.nextAction}` : ""}` : "(no verify run recorded yet)"}`,
    `- **Background Jobs (Running / Unread)**: ${activeOrUnreadJobs.length > 0 ? activeOrUnreadJobs.slice(0, 6).map((j) => `\`${j.id}\` [${j.status}${j.unreadCompleted ? ":unread" : ""}] \`${j.command.slice(0, 60)}\``).join(", ") : "none"}`,
    `- **Working Memory Pointers**: ${wmTasks.length > 0 ? wmTasks.slice(0, 5).map((t) => `\`.harness/working-memory/${t.task}/{spec.md,evidence.md}\``).join(", ") : "(none)"}`,
    `- **Long-Term Memory Index**: ${memIndexExists ? "`.harness/memory/MEMORY.md`" : "(not created)"}`,
    `- **Recent Command Evidence (${runHistory.length} latest)**:`,
    ...runHistory.length > 0 ? runHistory.map(
      (r) => `  - [${r.isError ? "FAIL" : "OK"} exit=${r.exitCode}] \`${r.command}\` (${r.timestamp})`
    ) : ["  - (no recent `gwh run` history)"],
    `- **Suggested Harness Skills**: ${suggestedSkills.length > 0 ? suggestedSkills.map((s) => `\`${s}\``).join(", ") : "(run `gwh skills list`)"}`,
    "",
    "---",
    "",
    "## 1. Primary Request and Intent",
    customNote || "- [Fill in / preserve user's primary goal and explicit acceptance criteria]",
    "",
    "## 2. Key Technical Concepts",
    "- [List key architectural decisions, constraints, runtimes, and contracts]",
    "",
    "## 3. Files and Code Sections",
    ...recentFiles.length > 0 ? recentFiles.map((f) => `- \`${f.path}\` \u2014 [summarize importance / changes made]`) : ["- [List key files inspected or modified]"],
    ...dirtyFiles.length > 0 ? [`- Pending verification: ${dirtyFiles.map((f) => `\`${f}\``).join(", ")}`] : [],
    "",
    "## 4. Errors and Fixes",
    ...failingRuns.length > 0 ? failingRuns.map((r) => `- Failed command \`${r.command}\` (exit ${r.exitCode}) \u2014 [record root cause & fix]`) : ["- No recent command failures recorded in `run_history.json`."],
    "",
    "## 5. Problem Solving",
    ...wmTasks.length > 0 ? wmTasks.slice(0, 3).map((t) => {
      const specPath = path20.join(t.dir, "spec.md");
      const firstLine = fs19.existsSync(specPath) ? stripMarkdownFrontmatter(fs19.readFileSync(specPath, "utf8")).split("\n").find((l) => l.trim().length > 0 && !l.startsWith("#") && !l.startsWith(">"))?.trim() ?? "" : "";
      return `- Active working memory \`${t.task}\` (\`.harness/working-memory/${t.task}/spec.md\`, \`evidence.md\`)${firstLine ? `: ${firstLine.slice(0, 120)}` : ""}`;
    }) : ["- [Document solved problems and ongoing hypotheses; use `gwh wm init <task>` for complex tasks]"],
    "",
    "## 6. All User Messages & Verbatim Constraints",
    "- [Preserve all user-role messages, scope limits, and security/style rules verbatim here \u2014 never attribute assistant text as user approval]",
    "",
    "## 7. Pending Tasks",
    ...pendingTodos.length > 0 ? pendingTodos.map((t) => `- [ ] ${t.content}${t.priority ? ` (${t.priority})` : ""}`) : ["- (no pending todos)"],
    `- (Completed todos so far: ${completedCount})`,
    "",
    "## 8. Current Work",
    ...inProgressTodos.length > 0 ? inProgressTodos.map((t) => `- Active in_progress task: **${t.content}**`) : ["- No `in_progress` todo currently marked."],
    `- Branch: \`${branch ?? "n/a"}\`; dirty unverified files: ${dirtyFiles.length}`,
    "",
    "## 9. Optional Next Step",
    "1. In the fresh Gemini Web **Task Mode** session, run `gwh boot` first.",
    ...wmTasks.length > 0 ? [`2. Inspect working memory: \`gwh wm show ${wmTasks[0].task}\`.`] : ["2. Check todos with `gwh todo read`."],
    ...dirtyFiles.length > 0 ? ["3. Run `gwh verify` to verify modified files before claiming completion."] : ["3. Continue directly from the verbatim next-step quote below:"],
    '- Verbatim resume anchor: "[paste exact next action / quote from last turn]"',
    ""
  ];
  const { redactedText, redactionCount } = redactSecrets(rawDocLines.join("\n"));
  const redactionBanner = redactionCount === 0 ? "**Secret Redaction Check**: PASS (0 potential secret patterns detected)" : `**Secret Redaction Check**: REDACTED (${redactionCount} potential secret pattern(s) masked as \`[REDACTED_SECRET]\`)`;
  const finalDoc = `${redactedText}
---
${redactionBanner}
Saved to: \`${displayOutPath}\`
`;
  atomicWriteTextSync(outPath, finalDoc, "utf-8", "\n");
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          path: displayOutPath,
          branch,
          recentFiles,
          openTodos: inProgressTodos.length + pendingTodos.length,
          dirtyFiles: dirtyFiles.length,
          runningJobs: jobsSummary.running.map((j) => ({ id: j.id, status: j.status, command: j.command })),
          unreadJobs: jobsSummary.unreadCompleted.map((j) => ({ id: j.id, status: j.status, command: j.command })),
          lastVerify: lastVerify ? { verdict: lastVerify.verdict, reviewTier: lastVerify.reviewTier, timestamp: lastVerify.timestamp, nextAction: lastVerify.nextAction ?? null } : null,
          workingMemoryTasks: wmTasks.map((t) => t.task),
          suggestedSkills,
          redactionCount,
          content: finalDoc
        },
        null,
        2
      ),
      suppressReminders: true
    };
  }
  return {
    exitCode: EXIT_CODES.OK,
    stdout: finalDoc,
    suppressReminders: true
  };
}
var stateCommands = {
  ctx: handleCtx,
  todo: handleTodo,
  memory: handleMemory,
  wm: handleWm,
  handoff: handleHandoff
};

// src/commands/verify.ts
import { spawn as spawn5, spawnSync as spawnSync6 } from "node:child_process";
import fs20 from "node:fs";
import path21 from "node:path";

// src/utils/done-checks.ts
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
var MARK = /\s*⟦check:(\{.*\})⟧\s*$/u;
var MAX_CHECK_BYTES = 32 * 1024 * 1024;
function nonEmptyStrings(value) {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim().length > 0);
}
function isDoneCheck(value) {
  if (typeof value !== "object" || value === null) return false;
  const check = value;
  if (typeof check.file !== "string" || !check.file.trim()) return false;
  switch (check.kind) {
    case "file_exists":
    case "json_valid":
      return true;
    case "contains":
    case "heading":
      return nonEmptyStrings(check.all);
    case "not_contains":
      return nonEmptyStrings(check.any);
    case "regex":
      if (typeof check.pattern !== "string" || check.pattern.length === 0) return false;
      if (check.flags !== void 0 && typeof check.flags !== "string") return false;
      try {
        new RegExp(check.pattern, typeof check.flags === "string" ? check.flags : "u");
        return true;
      } catch {
        return false;
      }
    default:
      return false;
  }
}
function parseCriterion(raw) {
  const match = MARK.exec(raw);
  if (!match?.[1]) return { text: raw.trim() };
  try {
    const check = JSON.parse(match[1]);
    if (isDoneCheck(check)) return { text: raw.slice(0, match.index).trim(), check };
  } catch {
  }
  return { text: raw.trim() };
}
function matchDeliverable(file, delivered, allowDirectWorkspacePath = true) {
  const name = file.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (delivered.length > 0) {
    const exact = delivered.find((p) => p.replace(/\\/g, "/").replace(/^\.\//, "") === name);
    if (exact) return exact;
    const suffix = delivered.filter((p) => p.replace(/\\/g, "/").endsWith(`/${name}`));
    if (suffix.length === 1) return suffix[0];
    const named = delivered.filter((p) => basename(p) === basename(name));
    if (named.length === 1) return named[0];
  }
  return allowDirectWorkspacePath ? name : void 0;
}
function errorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : void 0;
}
function deliverableReader(workspaceDir) {
  return async (targetPath) => {
    let absPath;
    try {
      const resolved = resolveWorkspacePath(workspaceDir, targetPath);
      if (!isPathInside(workspaceDir, resolved.absPath)) {
        return { unreadable: "failed", error: "path escapes workspace" };
      }
      absPath = resolved.absPath;
    } catch (err) {
      return {
        unreadable: "failed",
        error: err instanceof Error ? err.message : String(err)
      };
    }
    try {
      const info = await stat(absPath);
      if (!info.isFile()) return { unreadable: "failed", error: "not a regular file" };
      if (info.size > MAX_CHECK_BYTES) return { unreadable: "too_large", bytes: info.size };
      return (await readFile(absPath)).toString("utf8");
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return void 0;
      return { unreadable: "failed", error: code ?? String(error) };
    }
  };
}
function megabytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function uncheckedDetail(file, matchedPath, result) {
  if (matchedPath === void 0) return `No delivered file matched "${file}"; unchecked.`;
  if (!result) return `File "${matchedPath}" does not exist on disk.`;
  if (result.unreadable === "too_large") {
    return `File "${matchedPath}" is ${megabytes(result.bytes ?? 0)} (> ${megabytes(MAX_CHECK_BYTES)} limit); unchecked.`;
  }
  return `Failed reading "${matchedPath}" (${result.error ?? "unknown error"}); unchecked.`;
}
function extractMarkdownHeadings(text) {
  return text.split(/\r?\n/u).map((line) => /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line)?.[1]).filter((line) => line !== void 0);
}
function evaluateCheckOutcome(check, content) {
  switch (check.kind) {
    case "file_exists":
      return "";
    case "contains": {
      const missing = check.all.filter((needle) => !content.includes(needle));
      return missing.length > 0 ? `missing: ${missing.join(", ")}` : "";
    }
    case "not_contains": {
      const found = check.any.filter((needle) => content.includes(needle));
      return found.length > 0 ? `forbidden text found: ${found.join(", ")}` : "";
    }
    case "heading": {
      const titles = extractMarkdownHeadings(content);
      const missing = check.all.filter((needle) => !titles.some((t) => t.includes(needle)));
      return missing.length > 0 ? `missing heading(s): ${missing.join(", ")}` : "";
    }
    case "regex": {
      const re = new RegExp(check.pattern, check.flags ?? "u");
      return re.test(content) ? "" : `regex /${check.pattern}/${check.flags ?? "u"} did not match`;
    }
    case "json_valid": {
      try {
        JSON.parse(content.replace(/^\uFEFF/, ""));
        return "";
      } catch (err) {
        return `invalid JSON: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
}
function failedCheck(result) {
  return !result.passed && !result.unchecked;
}
function formatDefaultCriterionLabel(check) {
  switch (check.kind) {
    case "file_exists":
      return `file_exists(${check.file})`;
    case "contains":
      return `contains(${check.file}: ${check.all.join(", ")})`;
    case "not_contains":
      return `not_contains(${check.file}: ${check.any.join(", ")})`;
    case "heading":
      return `heading(${check.file}: ${check.all.join(", ")})`;
    case "regex":
      return `regex(${check.file}: /${check.pattern}/${check.flags ?? "u"})`;
    case "json_valid":
      return `json_valid(${check.file})`;
  }
}
async function runSingleCheck(criterion, check, delivered, read, options) {
  const matchedPath = matchDeliverable(
    check.file,
    delivered,
    options?.allowDirectWorkspacePath ?? true
  );
  const content = matchedPath === void 0 ? void 0 : await read(matchedPath);
  if (check.kind === "file_exists") {
    if (content !== void 0 && (typeof content === "string" || content.unreadable === "too_large")) {
      return { criterion, check, passed: true, detail: "" };
    }
    if (content === void 0 && options?.missingFileIsFailure) {
      return {
        criterion,
        check,
        passed: false,
        detail: `Required file missing on disk: ${matchedPath ?? check.file}`
      };
    }
  }
  if (typeof content !== "string") {
    const detail2 = uncheckedDetail(check.file, matchedPath, content);
    if (content === void 0 && options?.missingFileIsFailure) {
      return { criterion, check, passed: false, detail: detail2 };
    }
    return { criterion, check, passed: false, unchecked: true, detail: detail2 };
  }
  const detail = evaluateCheckOutcome(check, content);
  return { criterion, check, passed: detail === "", detail };
}
async function runDoneChecks(criteria, delivered, read, options) {
  const results = [];
  for (const raw of criteria) {
    const { text, check } = parseCriterion(raw);
    if (!check) continue;
    results.push(await runSingleCheck(text || formatDefaultCriterionLabel(check), check, delivered, read, options));
  }
  return results;
}
async function runTypedDoneChecks(checks, delivered, read, options) {
  const results = [];
  for (const check of checks) {
    results.push(
      await runSingleCheck(formatDefaultCriterionLabel(check), check, delivered, read, options)
    );
  }
  return results;
}

// src/utils/evidence-brief.ts
var MAX_VERIFICATION_BRIEF_CHARS = 14e3;
var MAX_CLAIM_CHARS = 2e3;
var MAX_CHANGE_CHARS = 4e3;
var MAX_COMMANDS_CHARS = 3500;
var MAX_DIFF_STAT_CHARS = 2e3;
var MAX_CHANGE_ITEMS = 100;
function safeJsonStringify(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}
function truncateText(value, maxChars) {
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return "\u2026".slice(0, Math.max(0, maxChars));
  return `${value.slice(0, maxChars - 1)}\u2026`;
}
function boundIndex(items, maxChars, truncated = false) {
  const result = { items: items.slice(), total: items.length, truncated };
  while (safeJsonStringify(result).length > maxChars && result.items.length > 0) {
    result.items.splice(Math.floor(result.items.length / 2), 1);
    result.truncated = true;
  }
  return result;
}
function capDirtyFiles(dirtyFiles) {
  let truncated = dirtyFiles.length > MAX_CHANGE_ITEMS;
  const kept = dirtyFiles.slice(0, MAX_CHANGE_ITEMS).map((p) => {
    const trimmed = truncateText(p, 300);
    if (trimmed !== p) truncated = true;
    return trimmed;
  });
  let serialized = safeJsonStringify({ dirtyFiles: kept, truncated });
  while (serialized.length > MAX_CHANGE_CHARS && kept.length > 0) {
    kept.splice(Math.floor(kept.length / 2), 1);
    truncated = true;
    serialized = safeJsonStringify({ dirtyFiles: kept, truncated });
  }
  return { dirtyFiles: kept, truncated };
}
function fitBrief(brief) {
  let serialized = safeJsonStringify(brief);
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    brief.coverage.briefTruncated = true;
  }
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.ptcEvidence.items.length > 0) {
    brief.ptcEvidence.items.splice(Math.floor(brief.ptcEvidence.items.length / 2), 1);
    brief.ptcEvidence.truncated = true;
    serialized = safeJsonStringify(brief);
  }
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.commandEvidence.items.length > 0) {
    brief.commandEvidence.items.splice(Math.floor(brief.commandEvidence.items.length / 2), 1);
    brief.commandEvidence.truncated = true;
    serialized = safeJsonStringify(brief);
  }
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.changes.dirtyFiles.length > 0) {
    brief.changes.dirtyFiles.splice(Math.floor(brief.changes.dirtyFiles.length / 2), 1);
    brief.changes.truncated = true;
    serialized = safeJsonStringify(brief);
  }
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.git.diffStat) {
    delete brief.git.diffStat;
    serialized = safeJsonStringify(brief);
  }
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.openTodos.length > 0) {
    brief.openTodos.pop();
    serialized = safeJsonStringify(brief);
  }
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.activeJobs.length > 0) {
    brief.activeJobs.pop();
    serialized = safeJsonStringify(brief);
  }
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.baseRef) {
    delete brief.baseRef;
    serialized = safeJsonStringify(brief);
  }
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    const overflow = serialized.length - MAX_VERIFICATION_BRIEF_CHARS;
    brief.claim = truncateText(brief.claim, Math.max(1, brief.claim.length - overflow - 16));
    serialized = safeJsonStringify(brief);
  }
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    brief.lastVerify = null;
    serialized = safeJsonStringify(brief);
  }
  return { serialized, truncated: brief.coverage.briefTruncated };
}
function assembleHarnessEvidenceBrief(input) {
  const claimRaw = input.claim?.trim() || "No explicit completion claim was supplied.";
  const claim = truncateText(claimRaw, MAX_CLAIM_CHARS);
  const baseRefRaw = input.baseRef?.trim();
  const baseRef = baseRefRaw ? truncateText(baseRefRaw, 128) : void 0;
  const diffStatRaw = input.gitDiffStat?.trim();
  const diffStat = diffStatRaw ? truncateText(diffStatRaw, MAX_DIFF_STAT_CHARS) : void 0;
  const changes = capDirtyFiles(input.dirtyFiles);
  const cmdItems = input.commands.map((c) => ({
    provenance: "harness_state",
    timestamp: c.timestamp,
    command: truncateText(c.command, 400),
    exitCode: c.exitCode,
    isError: c.isError
  }));
  const commandEvidence = boundIndex(cmdItems, MAX_COMMANDS_CHARS);
  const ptcItems = (input.ptcRuns ?? []).map((p) => ({
    provenance: "harness_state",
    timestamp: p.timestamp,
    ...p.description ? { description: truncateText(p.description, 200) } : {},
    status: p.status,
    toolCalls: p.toolCalls,
    ...p.mutatedFiles && p.mutatedFiles.length > 0 ? { mutatedFiles: p.mutatedFiles.slice(0, 12).map((f) => truncateText(f, 200)) } : {}
  }));
  const ptcEvidence = boundIndex(ptcItems, 2e3);
  const lastVerify = input.lastVerify ? {
    provenance: "harness_state",
    ...input.lastVerify,
    ...input.lastVerify.nextAction ? { nextAction: truncateText(input.lastVerify.nextAction, 300) } : {}
  } : null;
  const activeJobs = (input.activeJobs ?? []).slice(0, 12).map((j) => ({
    id: j.id,
    status: j.status,
    command: truncateText(j.command, 160)
  }));
  const openTodos = (input.openTodos ?? []).slice(0, 15).map((t) => ({
    status: t.status,
    content: truncateText(t.content, 200)
  }));
  const brief = {
    version: 2,
    provenance: "harness_state",
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    workspace: truncateText(input.workspace, 300),
    claim,
    ...baseRef ? { baseRef } : {},
    git: {
      branch: input.gitBranch ?? null,
      ...diffStat ? { diffStat } : {}
    },
    reviewTier: input.reviewTier,
    lastVerify,
    changes,
    commandEvidence,
    ptcEvidence,
    activeJobs,
    openTodos,
    coverage: {
      briefTruncated: claimRaw.length > MAX_CLAIM_CHARS || (baseRefRaw?.length ?? 0) > 128 || (diffStatRaw?.length ?? 0) > MAX_DIFF_STAT_CHARS || changes.truncated || commandEvidence.truncated || ptcEvidence.truncated,
      omittedContent: "Raw file contents, full stdout/stderr bodies, and reasoning prose are omitted. Grounded exclusively in harness-owned .harness/state/ and read-only git metadata."
    }
  };
  const fitted = fitBrief(brief);
  return {
    serializedBrief: fitted.serialized,
    briefChars: fitted.serialized.length,
    truncated: fitted.truncated
  };
}

// src/utils/review-tier.ts
var HEAVY_TIER_BYTES = 2e5;
var REVIEW_TIER_LIMITS = {
  light: { files: 3, bytes: 1500, judgment: 2 },
  heavy: { bytes: HEAVY_TIER_BYTES, manyFiles: 20, manyFilesBytes: 1e5 }
};
function reviewTier(signals) {
  const { light, heavy } = REVIEW_TIER_LIMITS;
  if (signals.totalBytes >= heavy.bytes || signals.fileCount >= heavy.manyFiles && signals.totalBytes >= heavy.manyFilesBytes) {
    return "heavy";
  }
  if (signals.fileCount <= light.files && signals.totalBytes <= light.bytes && signals.judgmentCriteria <= light.judgment) {
    return "light";
  }
  return "standard";
}

// src/commands/verify.ts
var DEFAULT_VERIFY_CMD_TIMEOUT_MS = 18e4;
var MERGE_CONFLICT_LINE_RE = /^(?:<{7}(?:\s|$)|={7}$|>{7}(?:\s|$))/m;
var BACKTICK_PATH_RE = /`([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,8})`/g;
function commandExistsOnPath(cmd) {
  try {
    const checker = process.platform === "win32" ? "where.exe" : "which";
    const res = spawnSync6(checker, [cmd], {
      encoding: "utf8",
      timeout: 3e3,
      windowsHide: true
    });
    return res.status === 0;
  } catch {
    return false;
  }
}
function buildPs5WrappedCommand(command) {
  const prefix = "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ";
  return `${prefix}${command}`;
}
async function runVerifyShellCommand(command, cwd, timeoutMs, abortSignal) {
  const start = Date.now();
  const env = applyExecutionTextEnv({ ...process.env });
  return await new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const child = isWin ? spawn5(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", buildPs5WrappedCommand(command)],
      { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    ) : spawn5("/bin/sh", ["-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const chunks = [];
    let timedOut = false;
    let settled = false;
    child.stdout?.on("data", (d) => chunks.push(d));
    child.stderr?.on("data", (d) => chunks.push(d));
    const finish = (exitCode, extraNote) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      const raw = decodeExecutionOutputBuffer(Buffer.concat(chunks)).trim();
      const combined = extraNote ? raw ? `${raw}
${extraNote}` : extraNote : raw;
      resolve({
        command,
        exitCode,
        passed: exitCode === 0 && !timedOut,
        durationMs: Date.now() - start,
        ...combined ? { output: combined } : {}
      });
    };
    const onAbort = () => {
      timedOut = true;
      void terminateProcessTree(child).finally(() => finish(124, "Verification command aborted."));
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(child).finally(
        () => finish(124, `Verification command timed out after ${Math.round(timeoutMs / 1e3)}s.`)
      );
    }, timeoutMs);
    child.on("error", (err) => {
      finish(1, `Failed to spawn command: ${err.message}`);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}
function detectNodeVerifyCommands(cwd) {
  const pkgPath = path21.join(cwd, "package.json");
  if (!fs20.existsSync(pkgPath)) return null;
  let pkg = {};
  try {
    pkg = JSON.parse(fs20.readFileSync(pkgPath, "utf8"));
  } catch {
    return null;
  }
  let pm = "npm";
  if (fs20.existsSync(path21.join(cwd, "pnpm-lock.yaml"))) pm = "pnpm";
  else if (fs20.existsSync(path21.join(cwd, "yarn.lock"))) pm = "yarn";
  else if (fs20.existsSync(path21.join(cwd, "bun.lock")) || fs20.existsSync(path21.join(cwd, "bun.lockb"))) {
    pm = "bun";
  }
  const runScript = (name) => {
    if (pm === "npm") return name === "test" ? "npm test" : `npm run ${name}`;
    return `${pm} run ${name}`;
  };
  const scripts = pkg.scripts ?? {};
  const commands = [];
  if (typeof scripts.typecheck === "string" && scripts.typecheck.trim()) {
    commands.push(runScript("typecheck"));
  } else if (fs20.existsSync(path21.join(cwd, "tsconfig.json"))) {
    commands.push("npx tsc --noEmit");
  }
  if (typeof scripts.lint === "string" && scripts.lint.trim()) {
    commands.push(runScript("lint"));
  }
  if (typeof scripts.test === "string" && scripts.test.trim() && !/no test specified/i.test(scripts.test)) {
    commands.push(runScript("test"));
  }
  if (typeof scripts.build === "string" && scripts.build.trim()) {
    commands.push(runScript("build"));
  }
  if (commands.length === 0) return null;
  return { stack: `node/${pm}`, commands };
}
function detectPythonVerifyCommands(cwd) {
  const pyprojectPath = path21.join(cwd, "pyproject.toml");
  const hasPyMarkers = fs20.existsSync(pyprojectPath) || fs20.existsSync(path21.join(cwd, "pytest.ini")) || fs20.existsSync(path21.join(cwd, "requirements.txt")) || fs20.existsSync(path21.join(cwd, "setup.py"));
  if (!hasPyMarkers) return null;
  const commands = [];
  const hasTestsDir = fs20.existsSync(path21.join(cwd, "tests"));
  const pyprojectText = fs20.existsSync(pyprojectPath) ? fs20.readFileSync(pyprojectPath, "utf8") : "";
  const hasPytestHint = hasTestsDir || fs20.existsSync(path21.join(cwd, "pytest.ini")) || /\[tool\.pytest/i.test(pyprojectText);
  if (hasPytestHint) {
    if (commandExistsOnPath("pytest")) {
      commands.push("pytest");
    } else if (commandExistsOnPath("python")) {
      commands.push("python -m pytest");
    }
  }
  if (commandExistsOnPath("ruff")) {
    commands.push("ruff check .");
  }
  if (commands.length === 0) return null;
  return { stack: "python", commands };
}
function detectGoVerifyCommands(cwd) {
  if (!fs20.existsSync(path21.join(cwd, "go.mod"))) return null;
  return { stack: "go", commands: ["go vet ./...", "go test ./..."] };
}
function detectRustVerifyCommands(cwd) {
  if (!fs20.existsSync(path21.join(cwd, "Cargo.toml"))) return null;
  return { stack: "rust", commands: ["cargo check --all-targets", "cargo test"] };
}
function autoDetectVerifyStack(cwd) {
  return detectNodeVerifyCommands(cwd) ?? detectPythonVerifyCommands(cwd) ?? detectGoVerifyCommands(cwd) ?? detectRustVerifyCommands(cwd);
}
function extractWorkingMemoryCriteria(cwd) {
  const wmRoot = path21.join(getHarnessDir(cwd), "working-memory");
  if (!fs20.existsSync(wmRoot)) {
    return { rawCheckCriteria: [], deliverableFileChecks: [], plainJudgmentCount: 0 };
  }
  const rawCheckCriteria = [];
  const deliverablePaths = /* @__PURE__ */ new Set();
  let plainJudgmentCount = 0;
  let entries;
  try {
    entries = fs20.readdirSync(wmRoot, { withFileTypes: true });
  } catch {
    return { rawCheckCriteria: [], deliverableFileChecks: [], plainJudgmentCount: 0 };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const specPath = path21.join(wmRoot, entry.name, "spec.md");
    if (!fs20.existsSync(specPath)) continue;
    let text;
    try {
      text = fs20.readFileSync(specPath, "utf8").replace(/\r\n/g, "\n");
    } catch {
      continue;
    }
    let inVerificationSection = false;
    for (const line of text.split("\n")) {
      const headingMatch = /^#{1,6}\s+(.+)$/.exec(line.trim());
      if (headingMatch) {
        inVerificationSection = /verification\s+criteria|acceptance\s+criteria|验收标准/i.test(
          headingMatch[1]
        );
        continue;
      }
      if (line.includes("\u27E6check:")) {
        const cleaned = line.replace(/^\s*[-*]\s*(?:\[[ xX]\]\s*)?/, "").trim();
        if (parseCriterion(cleaned).check) {
          rawCheckCriteria.push(cleaned);
          continue;
        }
      }
      if (inVerificationSection) {
        const bullet = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?(.+)$/.exec(line);
        if (!bullet) continue;
        const body = bullet[1].trim();
        if (!body || body === "-" || /^\(.*\)$/.test(body)) continue;
        let foundPath = false;
        let m;
        BACKTICK_PATH_RE.lastIndex = 0;
        while ((m = BACKTICK_PATH_RE.exec(body)) !== null) {
          const candidate = m[1];
          if (!candidate.includes("..")) {
            deliverablePaths.add(candidate);
            foundPath = true;
          }
        }
        if (!foundPath) {
          plainJudgmentCount += 1;
        }
      }
    }
  }
  const deliverableFileChecks = [...deliverablePaths].map((file) => ({
    kind: "file_exists",
    file,
    label: `spec deliverable exists: ${file}`
  }));
  return { rawCheckCriteria, deliverableFileChecks, plainJudgmentCount };
}
function scanDirtyFilesForConflicts(cwd, dirtyFiles) {
  const conflicts = [];
  for (const rel of dirtyFiles) {
    try {
      const { absPath } = resolveWorkspacePath(cwd, rel);
      if (!fs20.existsSync(absPath)) continue;
      const st = fs20.statSync(absPath);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
      const content = fs20.readFileSync(absPath, "utf8");
      if (MERGE_CONFLICT_LINE_RE.test(content)) {
        conflicts.push(rel);
      }
    } catch {
    }
  }
  return conflicts;
}
function sumDirtyFileBytes(cwd, dirtyFiles) {
  let total = 0;
  for (const rel of dirtyFiles) {
    try {
      const { absPath } = resolveWorkspacePath(cwd, rel);
      const st = fs20.statSync(absPath);
      if (st.isFile()) total += st.size;
    } catch {
    }
  }
  return total;
}
function toVerifyDoneCheckOutcome(r) {
  return {
    kind: r.check.kind,
    file: r.check.file,
    label: r.check.label ?? r.criterion,
    status: r.passed ? "passed" : r.unchecked ? "unchecked" : "failed",
    ...r.detail ? { detail: r.detail } : {}
  };
}
async function handleVerify(args, ctx) {
  const allowEmpty = hasFlag(args, "--allow-empty");
  const allowOpenTodos = hasFlag(args, "--allow-open-todos");
  const noAuto = hasFlag(args, "--no-auto");
  const timeoutSecRaw = extractFlagValue(args, "--timeout");
  const timeoutMs = timeoutSecRaw ? Math.max(1e3, (Number.parseFloat(timeoutSecRaw) || 180) * 1e3) : DEFAULT_VERIFY_CMD_TIMEOUT_MS;
  const typedChecks = [...ctx.config.verify.doneChecks];
  for (const rawAssert of extractAllFlagValues(args, "--assert")) {
    let parsed;
    try {
      parsed = parseResilientJson(rawAssert);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid --assert JSON: ${err instanceof Error ? err.message : String(err)}`
      };
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!isDoneCheck(item)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Malformed --assert DoneCheck: ${JSON.stringify(item)}. Required: { kind: "file_exists"|"contains"|"not_contains"|"heading"|"regex"|"json_valid", file: "..." }`
        };
      }
      typedChecks.push(item);
    }
  }
  const assertFileArg = extractFlagValue(args, "--assert-file");
  if (assertFileArg) {
    const { absPath } = resolveWorkspacePath(ctx.cwd, assertFileArg);
    if (!fs20.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `--assert-file not found: ${assertFileArg}`
      };
    }
    let parsed;
    try {
      parsed = parseResilientJson(fs20.readFileSync(absPath, "utf8").replace(/^\uFEFF/, ""));
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid JSON in --assert-file ${assertFileArg}: ${err instanceof Error ? err.message : String(err)}`
      };
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!isDoneCheck(item)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Malformed DoneCheck in ${assertFileArg}: ${JSON.stringify(item)}`
        };
      }
      typedChecks.push(item);
    }
  }
  for (const expectPath of extractAllFlagValues(args, "--expect")) {
    if (expectPath.trim()) {
      typedChecks.push({ kind: "file_exists", file: expectPath.trim() });
    }
  }
  const wmExtracted = extractWorkingMemoryCriteria(ctx.cwd);
  const seenFileExists = new Set(
    typedChecks.filter((c) => c.kind === "file_exists").map((c) => c.file.replace(/\\/g, "/"))
  );
  for (const wmFileCheck of wmExtracted.deliverableFileChecks) {
    const key = wmFileCheck.file.replace(/\\/g, "/");
    if (!seenFileExists.has(key)) {
      seenFileExists.add(key);
      typedChecks.push(wmFileCheck);
    }
  }
  let commands = [...ctx.config.verify.commands];
  let autoDetectedStack;
  if (commands.length === 0 && !noAuto && ctx.config.verify.autoDetect) {
    const detected = autoDetectVerifyStack(ctx.cwd);
    if (detected) {
      commands = detected.commands;
      autoDetectedStack = detected.stack;
    }
  }
  const commandOutcomes = [];
  for (const cmd of commands) {
    const outcome = await runVerifyShellCommand(cmd, ctx.cwd, timeoutMs, ctx.abortSignal);
    commandOutcomes.push(outcome);
  }
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const reader = deliverableReader(ctx.cwd);
  const typedResults = await runTypedDoneChecks(typedChecks, dirtyFiles, reader, {
    allowDirectWorkspacePath: true,
    missingFileIsFailure: false
  });
  const wmCheckResults = await runDoneChecks(wmExtracted.rawCheckCriteria, dirtyFiles, reader, {
    allowDirectWorkspacePath: true,
    missingFileIsFailure: false
  });
  const allDoneCheckResults = [...typedResults, ...wmCheckResults];
  const doneCheckOutcomes = allDoneCheckResults.map(toVerifyDoneCheckOutcome);
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const conflictFiles = scanDirtyFilesForConflicts(ctx.cwd, dirtyFiles);
  const uncheckedCount = allDoneCheckResults.filter((r) => r.unchecked).length;
  const totalDirtyBytes = sumDirtyFileBytes(ctx.cwd, dirtyFiles);
  const computedReviewTier = reviewTier({
    fileCount: dirtyFiles.length,
    totalBytes: totalDirtyBytes,
    judgmentCriteria: uncheckedCount + wmExtracted.plainJudgmentCount
  });
  const failedCmds = commandOutcomes.filter((c) => !c.passed);
  const failedDoneChecks = allDoneCheckResults.filter(failedCheck);
  const totalChecksExecuted = commandOutcomes.length + allDoneCheckResults.length;
  let verdict;
  let nextAction;
  if (failedCmds.length > 0) {
    verdict = "FAIL";
    nextAction = `Fix failing verify command: \`${failedCmds[0].command}\` (exit ${failedCmds[0].exitCode})`;
  } else if (failedDoneChecks.length > 0) {
    verdict = "FAIL";
    nextAction = `Satisfy failed assertion on \`${failedDoneChecks[0].check.file}\`: ${failedDoneChecks[0].detail}`;
  } else if (conflictFiles.length > 0) {
    verdict = "FAIL";
    nextAction = `Resolve merge conflict markers in: ${conflictFiles.join(", ")}`;
  } else if (totalChecksExecuted === 0) {
    verdict = "PARTIAL";
    nextAction = "Configure `verify.commands` in `.harness/config.json` or pass `--assert` / `--expect` checks.";
  } else if (uncheckedCount > 0) {
    verdict = "PARTIAL";
    const firstUnchecked = allDoneCheckResults.find((r) => r.unchecked);
    nextAction = `Inspect unchecked assertion on \`${firstUnchecked.check.file}\`: ${firstUnchecked.detail}`;
  } else if (openTodos.length > 0 && !allowOpenTodos) {
    verdict = "PARTIAL";
    const active = openTodos.find((t) => t.status === "in_progress") ?? openTodos[0];
    nextAction = `Complete or update open todo: "${active.content}" (or pass --allow-open-todos)`;
  } else {
    verdict = "PASS";
  }
  const passed = verdict === "PASS";
  const record = {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    passed,
    verdict,
    reviewTier: computedReviewTier,
    ...autoDetectedStack ? { autoDetectedStack } : {},
    checks: commandOutcomes,
    doneChecks: doneCheckOutcomes,
    openTodos,
    conflictFiles,
    dirtyFilesCount: dirtyFiles.length,
    ...nextAction ? { nextAction } : {}
  };
  saveVerifyLast(ctx.cwd, record);
  if (passed) {
    clearDirtyFiles(ctx.cwd);
  }
  const exitCode = passed || verdict === "PARTIAL" && totalChecksExecuted === 0 && allowEmpty ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  if (ctx.json) {
    return {
      exitCode,
      stdout: JSON.stringify(record, null, 2),
      data: record,
      reminderEvent: { command: "verify", verified: passed }
    };
  }
  const lines = [];
  if (autoDetectedStack) {
    lines.push(`[auto-detected: ${autoDetectedStack}]`);
  }
  lines.push(
    `[review-tier: ${computedReviewTier}] (dirty files: ${dirtyFiles.length}, ${totalDirtyBytes} bytes)`
  );
  for (let i = 0; i < commandOutcomes.length; i += 1) {
    const c = commandOutcomes[i];
    const tag = c.passed ? "[PASS]" : "[FAIL]";
    lines.push(`${tag} (${i + 1}/${commandOutcomes.length}) ${c.command} (${c.durationMs}ms, exit ${c.exitCode})`);
    if (!c.passed && c.output) {
      const formatted = formatErrorWithHeadTail(
        c.output,
        ctx.config.budgets.runErrorHeadBytes,
        ctx.config.budgets.runErrorTailBytes
      );
      lines.push(formatted);
    }
  }
  for (const dc of allDoneCheckResults) {
    const tag = dc.passed ? "[CHECK PASS]" : dc.unchecked ? "[CHECK UNCHECKED]" : "[CHECK FAIL]";
    const label = dc.check.label ?? formatDefaultCriterionLabel(dc.check);
    lines.push(`${tag} ${label}${dc.detail ? ` \u2014 ${dc.detail}` : ""}`);
  }
  if (conflictFiles.length > 0) {
    lines.push(`[CONFLICT] Unresolved merge conflict markers in: ${conflictFiles.join(", ")}`);
  }
  if (openTodos.length > 0) {
    const statusLabel = allowOpenTodos ? "[INFO]" : "[GATE]";
    lines.push(
      `${statusLabel} ${openTodos.length} open todo(s): ${openTodos.slice(0, 3).map((t) => `[${t.status === "in_progress" ? ">" : " "}] ${t.content}`).join("; ")}${openTodos.length > 3 ? " \u2026" : ""}`
    );
  }
  if (totalChecksExecuted === 0) {
    lines.push(
      "[INFO] No verify.commands configured and no project stack auto-detected (use --assert or configure .harness/config.json)."
    );
  }
  lines.push(`VERDICT: ${verdict}`);
  if (nextAction) {
    lines.push(`Next action: ${nextAction}`);
  }
  return {
    exitCode,
    stdout: lines.join("\n"),
    data: record,
    reminderEvent: { command: "verify", verified: passed }
  };
}
function runGitSafe2(cwd, gitArgs) {
  try {
    const res = spawnSync6("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 5e3,
      windowsHide: true
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}
function loadPtcHistory(cwd) {
  const filePath = path21.join(getStateDir(cwd), "ptc_history.json");
  if (!fs20.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs20.readFileSync(filePath, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => typeof item === "object" && item !== null).slice(-20).map((item) => ({
      timestamp: typeof item.timestamp === "string" ? item.timestamp : (/* @__PURE__ */ new Date()).toISOString(),
      ...typeof item.description === "string" ? { description: item.description } : {},
      status: typeof item.status === "string" ? item.status : "unknown",
      toolCalls: typeof item.toolCalls === "number" ? item.toolCalls : 0,
      ...Array.isArray(item.mutatedFiles) ? { mutatedFiles: item.mutatedFiles.filter((f) => typeof f === "string") } : {}
    }));
  } catch {
    return [];
  }
}
async function handleEvidence(args, ctx) {
  const claim = extractFlagValue(args, "--claim");
  const baseRef = extractFlagValue(args, "--base");
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const runHistory = loadRunHistory(ctx.cwd);
  const lastVerify = loadVerifyLast(ctx.cwd);
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const ptcRuns = loadPtcHistory(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);
  const insideGit = runGitSafe2(ctx.cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  let gitBranch = null;
  let gitDiffStat = null;
  if (insideGit) {
    const rev = runGitSafe2(ctx.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (rev) {
      gitBranch = rev;
    } else {
      const sym = runGitSafe2(ctx.cwd, ["symbolic-ref", "--short", "HEAD"]);
      gitBranch = sym ? `${sym} (unborn)` : "HEAD (unborn)";
    }
    const diffArgs = baseRef ? ["diff", "--stat", baseRef] : ["diff", "--stat"];
    gitDiffStat = runGitSafe2(ctx.cwd, diffArgs);
  }
  const totalDirtyBytes = sumDirtyFileBytes(ctx.cwd, dirtyFiles);
  const lastUnchecked = lastVerify?.doneChecks.filter((d) => d.status === "unchecked").length ?? 0;
  const tier = lastVerify?.reviewTier ?? reviewTier({
    fileCount: dirtyFiles.length,
    totalBytes: totalDirtyBytes,
    judgmentCriteria: lastUnchecked
  });
  const assembled = assembleHarnessEvidenceBrief({
    workspace: path21.resolve(ctx.cwd).replace(/\\/g, "/"),
    claim,
    baseRef,
    gitBranch,
    gitDiffStat,
    dirtyFiles,
    commands: runHistory.map((r) => ({
      timestamp: r.timestamp,
      command: r.command,
      exitCode: r.exitCode,
      isError: r.isError
    })),
    ptcRuns,
    lastVerify: lastVerify ? {
      timestamp: lastVerify.timestamp,
      verdict: lastVerify.verdict,
      reviewTier: lastVerify.reviewTier,
      commandsPassed: lastVerify.checks.filter((c) => c.passed).length,
      commandsTotal: lastVerify.checks.length,
      doneChecksPassed: lastVerify.doneChecks.filter((d) => d.status === "passed").length,
      doneChecksFailed: lastVerify.doneChecks.filter((d) => d.status === "failed").length,
      doneChecksUnchecked: lastVerify.doneChecks.filter((d) => d.status === "unchecked").length,
      openTodos: lastVerify.openTodos.length,
      conflictFiles: lastVerify.conflictFiles.length,
      ...lastVerify.nextAction ? { nextAction: lastVerify.nextAction } : {}
    } : null,
    reviewTier: tier,
    activeJobs: [...jobsSummary.running, ...jobsSummary.unreadCompleted].map((j) => ({
      id: j.id,
      status: j.status,
      command: j.command
    })),
    openTodos: openTodos.map((t) => ({ content: t.content, status: t.status }))
  });
  return {
    exitCode: EXIT_CODES.OK,
    stdout: assembled.serializedBrief,
    data: JSON.parse(assembled.serializedBrief),
    suppressReminders: true
  };
}
var verifyCommands = {
  verify: handleVerify,
  evidence: handleEvidence
};

// src/index.ts
var GWH_VERSION = "2.1.2";
var ALL_COMMANDS = {
  ...fsCommands,
  ...searchCommands,
  ...intelCommands,
  ...execCommands,
  ...jobsCommands,
  ...verifyCommands,
  ...mediaCommands,
  ...ptcCommands,
  ...stateCommands,
  ...skillsCommands,
  ...lifecycleCommands
};
var STATEFUL_COMMANDS = /* @__PURE__ */ new Set([
  "read",
  "write",
  "edit",
  "patch",
  "undo",
  "stat",
  "grep",
  "glob",
  "outline",
  "batch",
  "symbol",
  "related",
  "slices",
  "search",
  "batch_search",
  "pack",
  "ptc",
  "run",
  "checks",
  "job",
  "verify",
  "evidence",
  "media",
  "sheet",
  "artifact",
  "ctx",
  "todo",
  "memory",
  "wm",
  "handoff"
]);
var MUTATING_OR_RUN_COMMANDS = /* @__PURE__ */ new Set(["write", "edit", "patch", "run", "checks", "ptc"]);
function normalizeResult(raw) {
  if (typeof raw === "number") {
    return { exitCode: raw };
  }
  return raw;
}
async function dispatchInProcess(cmd, args, ctx) {
  const handler = ALL_COMMANDS[cmd];
  if (!handler) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Unknown command: ${cmd}
` };
  }
  return normalizeResult(await handler(args, ctx));
}
registerBatchDispatcher(dispatchInProcess);
registerPtcDispatcher(dispatchInProcess);
function formatHelp() {
  return [
    `gwh ${GWH_VERSION} \u2014 Gemini Web Harness CLI (Node 24 zero-dep ESM)`,
    "",
    "Usage: gwh <command> [args...] [--json] [--cwd <dir>] [--no-reminders]",
    "",
    "Core FS:",
    "  read <path> [--offset N] [--limit N] [--no-dedup]",
    "  write <path> [--stdin | --args-file <p> | --content-file <p> | --content <s>] [--force]",
    "  edit [path] [--old <s> --new <s>] [--replace-all] [--force] [--diff] [--stdin | --args-file <p>]",
    "  patch [--dry-run] [--diff] [--force] --stdin | --args-file <p>",
    "  undo [list | --steps N | --id <id>]",
    "  stat <path> [path2...]",
    "",
    "Code Intelligence & Search:",
    "  grep <pattern> [path] [-m files|content|count] [-g glob] [-t type] [-i] [-U] [-o] [-C/-A/-B N] [--limit N] [--offset N]",
    "  glob <pattern> [dir] [--sort mtime|path] [--limit N]",
    "  outline <path...> [--mode outline|skeleton] [--max-bytes N]",
    "  symbol <name> [path] [--enclosing] [-i] [-g glob] [-t type] [--limit 40]",
    "  related <filePath> [--path <root>]",
    '  slices [--outlines a,b] [--symbols "a.ts::foo,Cls.m"] [--ranges "a.ts:10-40"] [--args-file <p>|--stdin]',
    "  search | batch_search --args-file <p> | --stdin",
    "  pack <file|dir> [--budget 16000] [--deps]",
    "  batch --stdin | --args-file <p>",
    "",
    "Programmatic Tool Calling:",
    "  ptc [--args-file <p> | --stdin | --file <script.mjs>] [--timeout N] [--max-calls 100]",
    "",
    "Execution, Background Jobs & Verification:",
    "  run [--bg] [--soft-yield [sec]] [--timeout N] [--allow-destructive] [--stdin | --args-file <p>] [--] <cmd...>",
    "  job <list | status <id> | log <id> [--offset N] [--limit N] [--tail N] [--wait ms] | stop <id> | clean [--all]>",
    '  checks [--cmd "name=cmd"]... [--stdin | --args-file <p>]',
    "  verify [--assert <json>] [--assert-file <p>] [--no-auto] [--allow-open-todos] [--allow-empty]",
    '  evidence [--claim "..."] [--base <ref>]',
    "  media <info|check|sheet|thumb> <dir|glob|files...> [--cols 3] [--rows 2] [--max-kb 480] (alias: sheet)",
    "  artifact <list | read <id> [--offset N] [--limit N] | clean>",
    "",
    "State, Knowledge & Continuity:",
    "  ctx <index|search|stats|purge> ...",
    "  todo <read|write|clear> ...",
    "  memory <list|read|write|remove|check> ...",
    "  wm <init|show|update|list> ...",
    "  handoff",
    "",
    "Skills, Workflows & Lifecycle:",
    "  skills <list|search|inspect|read|validate|import|export-zip> ...",
    "  workflows <list|render> ...",
    "  install [--global-home <dir>] [--sync-office] [--skip-shim]",
    "  init [targetDir] [--commit] [--thin] [--with-office] [--standalone] [--force]",
    "  boot [--budget 8000]",
    "",
    "Exit codes: 0=ok, 1=error, 2=stale/unread, 3=ambiguous/not-found, 4=encoding/binary, 5=blocked-destructive",
    ""
  ].join("\n");
}
function inferDefaultCwd(cwdExplicit, initialCwd, command) {
  if (cwdExplicit || command === "init" || command === "install") {
    return initialCwd;
  }
  if (fs21.existsSync(path22.join(initialCwd, ".harness", "config.json"))) {
    return initialCwd;
  }
  let scriptPath;
  try {
    scriptPath = fileURLToPath3(import.meta.url);
  } catch {
    scriptPath = process2.argv[1] ? path22.resolve(process2.argv[1]) : void 0;
  }
  if (!scriptPath) return initialCwd;
  const normalized = path22.resolve(scriptPath).replace(/\\/g, "/");
  const pattern = process2.platform === "win32" ? /\/\.harness\/bin\/gwh\.mjs$/i : /\/\.harness\/bin\/gwh\.mjs$/;
  if (!pattern.test(normalized)) {
    return initialCwd;
  }
  const inferredRoot = path22.resolve(path22.dirname(path22.dirname(path22.dirname(scriptPath))));
  return fs21.existsSync(inferredRoot) ? inferredRoot : initialCwd;
}
function parseTopLevelArgs(argv) {
  let cwd = process2.cwd();
  let cwdExplicit = false;
  let json = false;
  let noReminders = false;
  let showHelp = false;
  let showVersion = false;
  let command;
  const cmdArgs = [];
  let stopStealingGlobalFlags = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!command) {
      if (arg === "--help" || arg === "-h" || arg === "help") {
        showHelp = true;
        continue;
      }
      if (arg === "--version" || arg === "-v") {
        showVersion = true;
        continue;
      }
      if (arg === "--json") {
        json = true;
        continue;
      }
      if (arg === "--no-reminders") {
        noReminders = true;
        continue;
      }
      if (arg === "--cwd" && i + 1 < argv.length) {
        cwd = path22.resolve(argv[i + 1]);
        cwdExplicit = true;
        i += 1;
        continue;
      }
      if (arg.startsWith("--cwd=")) {
        cwd = path22.resolve(arg.slice("--cwd=".length));
        cwdExplicit = true;
        continue;
      }
      command = arg;
      if (command === "run") {
        stopStealingGlobalFlags = true;
      }
    } else {
      if (stopStealingGlobalFlags) {
        cmdArgs.push(arg);
        continue;
      }
      if (arg === "--") {
        stopStealingGlobalFlags = true;
        cmdArgs.push(arg);
        continue;
      }
      if (arg === "--json") {
        json = true;
        continue;
      }
      if (arg === "--no-reminders") {
        noReminders = true;
        continue;
      }
      if (arg === "--cwd" && i + 1 < argv.length) {
        cwd = path22.resolve(argv[i + 1]);
        cwdExplicit = true;
        i += 1;
        continue;
      }
      if (arg.startsWith("--cwd=")) {
        cwd = path22.resolve(arg.slice("--cwd=".length));
        cwdExplicit = true;
        continue;
      }
      cmdArgs.push(arg);
    }
  }
  return { command, cmdArgs, cwd, cwdExplicit, json, noReminders, showHelp, showVersion };
}
async function main() {
  const parsed = parseTopLevelArgs(process2.argv.slice(2));
  if (parsed.command === "__job-worker") {
    const jobId = parsed.cmdArgs[0];
    if (!jobId) process2.exit(1);
    const code = await runJobWorkerEntry(parsed.cwd, jobId);
    process2.exit(code);
  }
  if (parsed.showVersion) {
    process2.stdout.write(`gwh ${GWH_VERSION}
`);
    process2.exit(EXIT_CODES.OK);
  }
  if (parsed.showHelp || !parsed.command) {
    process2.stdout.write(formatHelp());
    process2.exit(EXIT_CODES.OK);
  }
  const handler = ALL_COMMANDS[parsed.command];
  if (!handler) {
    const suggestions = suggestClosestNames(parsed.command, Object.keys(ALL_COMMANDS), 3, 3);
    const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
    process2.stderr.write(
      `Error: Unknown command "${parsed.command}".${hint} Run \`gwh --help\` for usage.
`
    );
    process2.exit(EXIT_CODES.ERROR);
  }
  const effectiveCwd = inferDefaultCwd(parsed.cwdExplicit, parsed.cwd, parsed.command);
  const config = loadConfig(effectiveCwd);
  const ctx = {
    cwd: effectiveCwd,
    globalHome: getGlobalHome(),
    config,
    json: parsed.json
  };
  let result;
  try {
    result = normalizeResult(await handler(parsed.cmdArgs, ctx));
  } catch (err) {
    process2.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}
`);
    process2.exit(EXIT_CODES.ERROR);
  }
  const isStateful = STATEFUL_COMMANDS.has(parsed.command);
  const subcommand = parsed.cmdArgs[0];
  const todoUpdated = parsed.command === "todo" && (subcommand === "write" || subcommand === "clear");
  if (isStateful) {
    try {
      bumpCallCount(ctx.cwd, {
        command: parsed.command,
        mutatingOrRun: MUTATING_OR_RUN_COMMANDS.has(parsed.command) || result.reminderEvent?.mutated === true,
        todoUpdated
      });
    } catch {
    }
  }
  if (result.stdout) {
    process2.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}
`);
  }
  if (result.stderr) {
    process2.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}
`);
  }
  if (isStateful && !parsed.json && !parsed.noReminders && !result.suppressReminders) {
    const event = {
      command: parsed.command,
      subcommand,
      todoUpdated,
      ...result.reminderEvent
    };
    try {
      const reminders = getReminders(ctx.cwd, event, config);
      if (reminders.length > 0) {
        const prefix = result.stdout && !result.stdout.endsWith("\n") ? "\n" : "";
        process2.stdout.write(`${prefix}${reminders.join("\n")}
`);
      }
    } catch {
    }
  }
  process2.exit(result.exitCode);
}
void main();
