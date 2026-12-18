import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { applyExecutionTextEnv, decodeExecutionOutputBuffer } from "../utils/encoding.js";
import { extractFlagValue, getPositionalArgs, hasFlag } from "../utils/output.js";
import {
  getStateDir,
  PathConfinementError,
  resolveWorkspacePath,
  toDisplayPath,
} from "../utils/paths.js";
import { matchesGlob, walkWorkspaceFiles } from "./search.js";

export const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".gif",
  ".tif",
  ".tiff",
]);

export const IMAGE_BATCH_COUNT_THRESHOLD = 3;
export const IMAGE_BATCH_BYTES_THRESHOLD = 1_500_000; // 1.5 MB

export interface ImageInfoEntry {
  index: number;
  absPath: string;
  relPosix: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  format: string;
}

export function isImageFilePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Scans stdout/text from `gwh run` for mentions of >=3 distinct image paths
 * (e.g. render scripts printing `Saved preview/frame_01.png ... frame_12.png`).
 */
export function detectImageBatchInText(
  cwd: string,
  text: string,
): { count: number; totalBytes?: number; targetHint?: string } | undefined {
  if (!text || text.length === 0) return undefined;
  const rx = /(?:^|[\s"'`(,=])([^\s"'`()<>;|*?]+\.(?:png|jpe?g|webp|bmp|gif|tiff?))\b/gi;
  const unique = new Set<string>();
  const rawList: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const raw = m[1].replace(/\\/g, "/");
    const key = process.platform === "win32" ? raw.toLowerCase() : raw;
    if (!unique.has(key)) {
      unique.add(key);
      rawList.push(raw);
    }
    if (unique.size >= 100) break;
  }
  if (unique.size < IMAGE_BATCH_COUNT_THRESHOLD) return undefined;

  let totalBytes = 0;
  let counted = 0;
  let targetHint: string | undefined;
  for (const rel of rawList) {
    try {
      const { absPath, displayPath } = resolveWorkspacePath(cwd, rel);
      if (fs.existsSync(absPath)) {
        const st = fs.statSync(absPath);
        if (st.isFile()) {
          totalBytes += st.size;
          counted += 1;
          if (!targetHint) {
            const dir = path.posix.dirname(displayPath);
            targetHint = dir && dir !== "." ? dir : displayPath;
          }
        }
      }
    } catch {
      // ignore non-workspace paths
    }
  }
  if (!targetHint && rawList.length > 0) {
    const dir = path.posix.dirname(rawList[0]);
    targetHint = dir && dir !== "." ? dir : undefined;
  }
  return {
    count: unique.size,
    totalBytes: counted > 0 ? totalBytes : undefined,
    targetHint,
  };
}

/**
 * Pure-Node fast image dimension parser reading only the first <=64 KB of a file.
 * Supports PNG, JPEG, WebP, GIF, and BMP with zero external dependencies.
 */
export function probeImageDimensions(absPath: string): {
  width: number | null;
  height: number | null;
  format: string;
} {
  const ext = path.extname(absPath).toLowerCase().replace(/^\./, "") || "unknown";
  let fd: number | null = null;
  try {
    fd = fs.openSync(absPath, "r");
    const buf = Buffer.allocUnsafe(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead);

    // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
    if (
      slice.length >= 24 &&
      slice[0] === 0x89 &&
      slice[1] === 0x50 &&
      slice[2] === 0x4e &&
      slice[3] === 0x47
    ) {
      return {
        width: slice.readUInt32BE(16),
        height: slice.readUInt32BE(20),
        format: "png",
      };
    }

    // GIF: GIF87a / GIF89a
    if (
      slice.length >= 10 &&
      slice[0] === 0x47 &&
      slice[1] === 0x49 &&
      slice[2] === 0x46 &&
      slice[3] === 0x38
    ) {
      return {
        width: slice.readUInt16LE(6),
        height: slice.readUInt16LE(8),
        format: "gif",
      };
    }

    // BMP: BM
    if (slice.length >= 26 && slice[0] === 0x42 && slice[1] === 0x4d) {
      return {
        width: Math.abs(slice.readInt32LE(18)),
        height: Math.abs(slice.readInt32LE(22)),
        format: "bmp",
      };
    }

    // WEBP: RIFF....WEBP
    if (
      slice.length >= 30 &&
      slice.toString("ascii", 0, 4) === "RIFF" &&
      slice.toString("ascii", 8, 12) === "WEBP"
    ) {
      const chunk = slice.toString("ascii", 12, 16);
      if (chunk === "VP8X" && slice.length >= 30) {
        const w = 1 + (slice[24] | (slice[25] << 8) | (slice[26] << 16));
        const h = 1 + (slice[27] | (slice[28] << 8) | (slice[29] << 16));
        return { width: w, height: h, format: "webp" };
      }
      if (chunk === "VP8 " && slice.length >= 30) {
        const w = slice.readUInt16LE(26) & 0x3fff;
        const h = slice.readUInt16LE(28) & 0x3fff;
        return { width: w, height: h, format: "webp" };
      }
      if (chunk === "VP8L" && slice.length >= 25) {
        const bits = slice.readUInt32LE(21);
        const w = (bits & 0x3fff) + 1;
        const h = ((bits >> 14) & 0x3fff) + 1;
        return { width: w, height: h, format: "webp" };
      }
      return { width: null, height: null, format: "webp" };
    }

    // JPEG: FF D8 ... SOF markers
    if (slice.length >= 4 && slice[0] === 0xff && slice[1] === 0xd8) {
      let offset = 2;
      while (offset + 4 <= slice.length) {
        if (slice[offset] !== 0xff) {
          offset++;
          continue;
        }
        while (offset < slice.length && slice[offset] === 0xff) offset++;
        if (offset >= slice.length) break;
        const marker = slice[offset++];
        if (
          marker === 0xd8 ||
          marker === 0xd9 ||
          marker === 0x01 ||
          (marker >= 0xd0 && marker <= 0xd7)
        ) {
          continue;
        }
        if (offset + 2 > slice.length) break;
        const segLen = slice.readUInt16BE(offset);
        if (segLen < 2) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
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
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

function collectTargetImages(
  cwd: string,
  targets: string[],
  recursive: boolean,
): ImageInfoEntry[] {
  const seen = new Map<string, string>();

  const addFile = (absPath: string): void => {
    if (!isImageFilePath(absPath)) return;
    const key = process.platform === "win32" ? absPath.toLowerCase() : absPath;
    if (!seen.has(key)) seen.set(key, absPath);
  };

  for (const rawTarget of targets) {
    const hasWildcard = /[*?[\]{}]/.test(rawTarget);
    if (hasWildcard) {
      const walked = walkWorkspaceFiles(cwd, cwd, { skipReference: true });
      for (const f of walked) {
        if (
          matchesGlob(f.relPosix, rawTarget) ||
          matchesGlob(path.basename(f.relPosix), rawTarget)
        ) {
          addFile(f.absPath);
        }
      }
      continue;
    }

    const { absPath } = resolveWorkspacePath(cwd, rawTarget);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Path not found: ${rawTarget}`);
    }
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      addFile(absPath);
    } else if (stat.isDirectory()) {
      if (recursive) {
        const walked = walkWorkspaceFiles(cwd, absPath, { skipReference: true });
        for (const f of walked) {
          addFile(f.absPath);
        }
      } else {
        const entries = fs.readdirSync(absPath, { withFileTypes: true });
        for (const e of entries) {
          if (e.isSymbolicLink() || !e.isFile()) continue;
          addFile(path.join(absPath, e.name));
        }
      }
    }
  }

  const absList = [...seen.values()].sort((a, b) =>
    naturalCompare(toDisplayPath(cwd, a), toDisplayPath(cwd, b)),
  );

  return absList.map((absPath, idx) => {
    const stat = fs.statSync(absPath);
    const dims = probeImageDimensions(absPath);
    return {
      index: idx + 1,
      absPath,
      relPosix: toDisplayPath(cwd, absPath),
      sizeBytes: stat.size,
      width: dims.width,
      height: dims.height,
      format: dims.format,
    };
  });
}

/**
 * Python Pillow script handling `check`, `sheet`, and `thumb`.
 */
const PILLOW_MEDIA_SCRIPT = String.raw`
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

function runPillowTask(
  cwd: string,
  payload: Record<string, unknown>,
):
  | { ok: true; outputs: Array<Record<string, unknown>>; extra: Record<string, unknown> }
  | { ok: false; error: string } {
  const tmpDir = path.join(getStateDir(cwd), "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const cfgPath = path.join(tmpDir, `media-cfg-${stamp}.json`);
  const pyPath = path.join(tmpDir, `media-run-${stamp}.py`);
  fs.writeFileSync(cfgPath, JSON.stringify(payload, null, 2), "utf8");
  fs.writeFileSync(pyPath, PILLOW_MEDIA_SCRIPT, "utf8");

  try {
    const env = applyExecutionTextEnv(process.env);
    const pythonCmds = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
    let lastError = "python executable not found";
    for (const pyBin of pythonCmds) {
      const res = spawnSync(pyBin, [pyPath, cfgPath], {
        cwd,
        env,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 120_000,
      });
      if (res.error) {
        lastError = res.error.message;
        continue;
      }
      const stdoutText = decodeExecutionOutputBuffer(
        Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? "", "utf8"),
      ).trim();
      const stderrText = decodeExecutionOutputBuffer(
        Buffer.isBuffer(res.stderr) ? res.stderr : Buffer.from(res.stderr ?? "", "utf8"),
      ).trim();

      if (res.status !== 0) {
        lastError = stderrText || stdoutText || `${pyBin} exited with code ${res.status}`;
        continue;
      }

      const lastLine = stdoutText.split(/\r?\n/).filter(Boolean).pop() ?? "";
      const parsed = JSON.parse(lastLine) as Record<string, unknown>;
      if (parsed.ok && Array.isArray(parsed.outputs)) {
        return {
          ok: true,
          outputs: parsed.outputs as Array<Record<string, unknown>>,
          extra: parsed,
        };
      }
      lastError = `Unexpected helper output: ${stdoutText.slice(0, 300)}`;
    }
    return { ok: false, error: lastError };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      fs.unlinkSync(cfgPath);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(pyPath);
    } catch {
      // ignore
    }
  }
}

function handleMediaError(err: unknown): CommandResult {
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}\n` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
  };
}

function formatMediaUsage(): string {
  return [
    "Usage: gwh media <info|check|sheet|thumb> <dir|glob|files...> [options]",
    "  gwh media info  <dir|glob|files...> [--recursive]",
    "  gwh media check <dir|glob|files...> [--recursive]       # Zero-token pixel triage (black/overexposed/flat/duplicate/res mismatch)",
    "  gwh media sheet <dir|glob|files...> [--cols 3] [--rows 2] [--tile-width 600] [--max-kb 480] [--quality 82] [--out-dir .harness/state/previews]",
    "  gwh media thumb <file...> [--max-dim 1280] [--max-kb 320] [--quality 84] [--out-dir .harness/state/previews]",
    "Alias: gwh sheet <dir|glob|files...> [same options as media sheet]",
    "",
  ].join("\n");
}

async function runMediaSubcommand(
  sub: string,
  rest: string[],
  ctx: CliContext,
): Promise<CommandResult> {
  try {
    const valueFlags = new Set([
      "--cols",
      "--rows",
      "--tile-width",
      "--max-kb",
      "--max-dim",
      "--quality",
      "--out-dir",
      "-o",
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
        stderr: `Error: No supported image files found for: ${targets.join(", ")}\n`,
      };
    }

    const totalBytes = images.reduce((acc, i) => acc + i.sizeBytes, 0);

    if (sub === "info") {
      const overBudget =
        images.length >= IMAGE_BATCH_COUNT_THRESHOLD || totalBytes > IMAGE_BATCH_BYTES_THRESHOLD;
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
          bytes: i.sizeBytes,
        })),
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload,
        };
      }
      const lines = [
        `Found ${images.length} image(s) totaling ${formatBytesCompact(totalBytes)}:`,
        ...images.map((i) => {
          const dims = i.width && i.height ? `${i.width}x${i.height}` : "unknown";
          return `  [#${String(i.index).padStart(2, "0")}] ${i.relPosix} | ${dims} | ${i.format} | ${formatBytesCompact(i.sizeBytes)}`;
        }),
      ];
      if (overBudget) {
        lines.push(
          `[BATCH GUARD] ${images.length} images (${formatBytesCompact(totalBytes)}): view at most 2 images per turn sequentially (NEVER batch-read 3+ raw images in one turn). Optional helpers: \`media check ${targets[0]}\`, \`media thumb <files>\`, or \`media sheet ${targets[0]}\`.`,
        );
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }

    if (sub === "check") {
      const res = runPillowTask(ctx.cwd, { mode: "check", items: images });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to run media check via Python Pillow: ${res.error}\nHint: Ensure Python + Pillow (PIL) is installed.\n`,
        };
      }
      const records = res.outputs;
      const anomalies = records.filter(
        (r) => Array.isArray(r.flags) && (r.flags as string[]).length > 0,
      );
      const majorityDim = (res.extra.majorityDim as string | null) ?? null;
      const payload = {
        count: records.length,
        totalBytes,
        majorityDim,
        anomalyCount: anomalies.length,
        records,
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload,
        };
      }
      const lines = [
        `Objective media check: ${records.length} image(s) (${formatBytesCompact(totalBytes)}), majority=${majorityDim ?? "unknown"}, anomalies=${anomalies.length}:`,
        ...records.map((r) => {
          const flags = (r.flags as string[]) ?? [];
          const flagTag = flags.length > 0 ? ` [FLAGS: ${flags.join(", ")}]` : " [OK]";
          const diffStr = r.diffFromPrev !== null && r.diffFromPrev !== undefined ? ` diff=${r.diffFromPrev}` : "";
          return `  [#${String(r.index).padStart(2, "0")}] ${r.path} | ${r.width ?? "?"}x${r.height ?? "?"} | ${formatBytesCompact(Number(r.bytes))} | luma=${r.meanLuma ?? "?"}±${r.stddevLuma ?? "?"}${diffStr}${flagTag}`;
        }),
      ];
      if (records.length >= IMAGE_BATCH_COUNT_THRESHOLD) {
        lines.push(
          `Visual inspection note: inspect at most 2 images per turn sequentially (or optionally pack with \`media sheet ${targets[0]}\` / downscale via \`media thumb\`).`,
        );
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }

    const defaultOutDir = path.join(getStateDir(ctx.cwd), "previews");
    const outDirFlag = extractFlagValue(rest, "--out-dir", "-o");
    const outDirAbs = outDirFlag
      ? resolveWorkspacePath(ctx.cwd, outDirFlag).absPath
      : defaultOutDir;
    const outDirDisplay = toDisplayPath(ctx.cwd, outDirAbs);

    if (sub === "sheet") {
      const cols = Math.max(
        1,
        Math.min(6, Number.parseInt(extractFlagValue(rest, "--cols") ?? "3", 10) || 3),
      );
      const rows = Math.max(
        1,
        Math.min(6, Number.parseInt(extractFlagValue(rest, "--rows") ?? "2", 10) || 2),
      );
      const tileWidth = Math.max(
        160,
        Math.min(1200, Number.parseInt(extractFlagValue(rest, "--tile-width") ?? "600", 10) || 600),
      );
      const maxKb = Math.max(
        64,
        Math.min(2048, Number.parseInt(extractFlagValue(rest, "--max-kb") ?? "480", 10) || 480),
      );
      const quality = Math.max(
        45,
        Math.min(95, Number.parseInt(extractFlagValue(rest, "--quality") ?? "82", 10) || 82),
      );

      const res = runPillowTask(ctx.cwd, {
        mode: "sheet",
        outDir: outDirAbs,
        cols,
        rows,
        tileWidth,
        maxKb,
        quality,
        items: images,
      });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to build contact sheet via Python Pillow: ${res.error}\nHint: Ensure Python + Pillow (PIL) is installed.\n`,
        };
      }

      const sheets = res.outputs.map((o) => ({
        path: toDisplayPath(ctx.cwd, String(o.absPath)),
        width: Number(o.width),
        height: Number(o.height),
        bytes: Number(o.bytes),
        quality: Number(o.quality),
        items: (o.items as Array<{ index: number; source: string }>) ?? [],
      }));
      const outBytes = sheets.reduce((acc, s) => acc + s.bytes, 0);
      const savedPct = totalBytes > 0 ? Math.max(0, (1 - outBytes / totalBytes) * 100) : 0;

      const manifestPath = path.join(outDirAbs, "sheet-manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            createdAt: new Date().toISOString(),
            sourceCount: images.length,
            sourceBytes: totalBytes,
            sheetBytes: outBytes,
            sheets,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );

      const payload = {
        sourceCount: images.length,
        sourceBytes: totalBytes,
        sheetCount: sheets.length,
        sheetBytes: outBytes,
        savedPercent: Number(savedPct.toFixed(1)),
        manifest: toDisplayPath(ctx.cwd, manifestPath),
        sheets,
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload,
        };
      }

      const lines = [
        `Packed ${images.length} image(s) (${formatBytesCompact(totalBytes)}) into ${sheets.length} contact sheet(s) (${formatBytesCompact(outBytes)}, -${savedPct.toFixed(1)}%) in ${outDirDisplay}:`,
        ...sheets.map((s) => {
          const first = s.items[0]?.index ?? 0;
          const last = s.items[s.items.length - 1]?.index ?? 0;
          const range =
            first === last
              ? `#${String(first).padStart(2, "0")}`
              : `#${String(first).padStart(2, "0")}..#${String(last).padStart(2, "0")}`;
          return `  - ${s.path} | ${s.width}x${s.height} | ${formatBytesCompact(s.bytes)} (q=${s.quality}) | covers ${range}`;
        }),
        `Index map saved: ${toDisplayPath(ctx.cwd, manifestPath)}`,
        `Next: Inspect at most 1-2 images per turn; use \`media thumb <file>\` when a single frame needs detailed zoom.`,
      ];
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }

    if (sub === "thumb") {
      const maxDim = Math.max(
        160,
        Math.min(2560, Number.parseInt(extractFlagValue(rest, "--max-dim") ?? "1280", 10) || 1280),
      );
      const maxKb = Math.max(
        32,
        Math.min(1024, Number.parseInt(extractFlagValue(rest, "--max-kb") ?? "320", 10) || 320),
      );
      const quality = Math.max(
        45,
        Math.min(95, Number.parseInt(extractFlagValue(rest, "--quality") ?? "84", 10) || 84),
      );

      const res = runPillowTask(ctx.cwd, {
        mode: "thumb",
        outDir: outDirAbs,
        maxDim,
        maxKb,
        quality,
        items: images,
      });
      if (!res.ok) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Failed to create thumbnails via Python Pillow: ${res.error}\n`,
        };
      }

      const thumbs = res.outputs.map((o) => ({
        index: Number(o.index),
        source: String(o.source),
        path: toDisplayPath(ctx.cwd, String(o.absPath)),
        width: Number(o.width),
        height: Number(o.height),
        bytes: Number(o.bytes),
        quality: Number(o.quality),
      }));
      const outBytes = thumbs.reduce((acc, t) => acc + t.bytes, 0);
      const payload = {
        count: thumbs.length,
        sourceBytes: totalBytes,
        thumbBytes: outBytes,
        thumbs,
      };
      if (ctx.json) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: JSON.stringify(payload, null, 2) + "\n",
          data: payload,
        };
      }
      const lines = [
        `Created ${thumbs.length} thumbnail(s) (${formatBytesCompact(totalBytes)} -> ${formatBytesCompact(outBytes)}) in ${outDirDisplay}:`,
        ...thumbs.map(
          (t) =>
            `  - ${t.path} | ${t.width}x${t.height} | ${formatBytesCompact(t.bytes)} (from ${t.source})`,
        ),
        `Next: Inspect at most 2 thumbnails per turn sequentially.`,
      ];
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: payload };
    }

    return { exitCode: EXIT_CODES.ERROR, stderr: formatMediaUsage() };
  } catch (err) {
    return handleMediaError(err);
  }
}

async function handleMedia(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = (args[0] ?? "").toLowerCase();
  if (!sub || sub === "--help" || sub === "-h") {
    return { exitCode: EXIT_CODES.OK, stdout: formatMediaUsage() };
  }
  return runMediaSubcommand(sub, args.slice(1), ctx);
}

async function handleSheetAlias(args: string[], ctx: CliContext): Promise<CommandResult> {
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    return { exitCode: EXIT_CODES.OK, stdout: formatMediaUsage() };
  }
  return runMediaSubcommand("sheet", args, ctx);
}

export const mediaCommands: Record<string, CommandHandler> = {
  media: handleMedia,
  sheet: handleSheetAlias,
};
