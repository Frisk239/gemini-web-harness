import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const distDir = path.join(repoRoot, "dist");

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, "/").replace(/^\/+/, "");
    const nameBuf = Buffer.from(cleanName, "utf8");
    const rawData = entry.data;
    const checksum = crc32(rawData);
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime ?? new Date());

    let method = 0;
    let bodyBuf = rawData;
    if (rawData.length > 0) {
      const deflated = zlib.deflateRawSync(rawData, { level: 6 });
      if (deflated.length < rawData.length) {
        method = 8;
        bodyBuf = deflated;
      }
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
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
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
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
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function collectActivationFiles(rootDir) {
  const entries = [];
  const forbiddenExts = new Set([".ts", ".tsx", ".php", ".pyc", ".exe", ".dll"]);
  function walk(dir) {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (dirent.isSymbolicLink()) continue;
      if (dirent.name === "__pycache__" || dirent.name === ".DS_Store") continue;
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full);
      } else if (dirent.isFile()) {
        const ext = path.extname(dirent.name).toLowerCase();
        if (forbiddenExts.has(ext)) continue;
        const rel = path.relative(rootDir, full).replace(/\\/g, "/");
        const st = fs.statSync(full);
        entries.push({ name: rel, data: fs.readFileSync(full), mtime: st.mtime });
      }
    }
  }
  walk(rootDir);
  return entries;
}

async function build() {
  fs.mkdirSync(distDir, { recursive: true });

  const outFile = path.join(distDir, "gwh.mjs");
  await esbuild.build({
    entryPoints: [path.join(repoRoot, "src", "index.ts")],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    outfile: outFile,
    banner: {
      js: "#!/usr/bin/env node",
    },
    sourcemap: false,
    minify: false,
    logLevel: "info",
  });

  const stats = fs.statSync(outFile);
  console.log(`Built ${path.relative(repoRoot, outFile)} (${(stats.size / 1024).toFixed(1)} KB)`);

  const activationDir = path.join(repoRoot, "templates", "activation-skill");
  const activationSkillFile = path.join(activationDir, "SKILL.md");
  if (fs.existsSync(activationSkillFile)) {
    const entries = collectActivationFiles(activationDir);
    const zipBuf = createZipBuffer(entries);
    const zipPath = path.join(distDir, "gwh-activation-skill.zip");
    fs.writeFileSync(zipPath, zipBuf);
    console.log(
      `Packaged ${path.relative(repoRoot, zipPath)} (${entries.length} file(s), ${zipBuf.length} bytes)`,
    );
  } else {
    console.log(
      "Skipping dist/gwh-activation-skill.zip (templates/activation-skill/SKILL.md not yet present)",
    );
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
