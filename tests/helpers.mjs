import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..');
export const GWH_BIN = path.join(REPO_ROOT, 'dist', 'gwh.mjs');
export const ACTIVATION_ZIP = path.join(REPO_ROOT, 'dist', 'gwh-activation-skill.zip');

/**
 * Create an isolated temporary workspace (and optional isolated GWH_HOME).
 */
export function makeTempWorkspace(options = {}) {
  const { gitInit = false, isolateGlobalHome = true, prefix = 'gwh-test-' } = options;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });

  const globalHome = isolateGlobalHome ? path.join(root, 'gwh-home') : undefined;
  if (globalHome) {
    fs.mkdirSync(globalHome, { recursive: true });
  }

  if (gitInit) {
    const initRes = spawnSync('git', ['init', '-b', 'main'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (initRes.status !== 0) {
      spawnSync('git', ['init'], { cwd, encoding: 'utf8', windowsHide: true });
    }
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd, encoding: 'utf8', windowsHide: true });
    spawnSync('git', ['config', 'user.name', 'GWH Test'], { cwd, encoding: 'utf8', windowsHide: true });
  }

  const cleanup = () => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Best-effort cleanup on Windows
    }
  };

  return { root, cwd, globalHome, cleanup };
}

/**
 * Invoke dist/gwh.mjs black-box with Node 24.
 */
export function runGwh(args, options = {}) {
  const { cwd = REPO_ROOT, globalHome, env = {}, stdin, timeout = 30000 } = options;
  const mergedEnv = {
    ...process.env,
    ...env,
  };
  if (globalHome !== undefined) {
    mergedEnv.GWH_HOME = globalHome;
  }

  const result = spawnSync(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', GWH_BIN, ...args],
    {
      cwd,
      env: mergedEnv,
      input: stdin,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    },
  );

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

/**
 * Write a JSON args file inside the temp workspace (or return its path) for safe --args-file calls.
 */
export function writeJsonArgs(dir, filename, payload) {
  const filePath = path.join(dir, filename);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

/**
 * Pure-Node ZIP reader supporting STORE (0) and DEFLATE (8) entries.
 * Parses Central Directory headers and returns array of { name, method, compressedSize, uncompressedSize, content }.
 */
export function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);

  // Locate End of Central Directory record (0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid ZIP: EOCD signature not found in ${zipPath}`);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    const sig = buf.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      throw new Error(`Invalid ZIP Central Directory header at offset ${cursor}`);
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    // Read local file header to locate compressed payload
    const localSig = buf.readUInt32LE(localHeaderOffset);
    if (localSig !== 0x04034b50) {
      throw new Error(`Invalid ZIP Local File Header for ${name}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buf.subarray(dataStart, dataStart + compressedSize);

    let content;
    if (method === 0) {
      content = rawData;
    } else if (method === 8) {
      content = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      content,
    });
  }

  return entries;
}
