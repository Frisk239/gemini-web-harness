import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { makeTempWorkspace, REPO_ROOT, runGwh, writeJsonArgs } from './helpers.mjs';

function crc32Buf(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32Buf(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeSyntheticPng(width, height, pixelFn) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const off = y * stride + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('gwh v2.1: media toolkit (info, check, sheet, thumb) & single-turn image-batch-guard', () => {
  it('media info, check (anomalies), sheet (<=480KB), thumb, and PTC tools.media', () => {
    const ws = makeTempWorkspace({ prefix: 'gwh-media-' });
    try {
      const previewDir = path.join(ws.cwd, 'preview');
      fs.mkdirSync(previewDir, { recursive: true });

      // Create 8 synthetic PNGs (natural sort test: frame_1..frame_8, plus frame_10)
      const frames = [
        { name: 'frame_1.png', w: 320, h: 180, fn: (x, y) => [x % 256, y % 180, 120] },
        { name: 'frame_2.png', w: 320, h: 180, fn: () => [0, 0, 0] }, // near_black + flat_or_solid
        { name: 'frame_3.png', w: 320, h: 180, fn: () => [255, 255, 255] }, // overexposed_white + flat_or_solid
        { name: 'frame_4.png', w: 320, h: 180, fn: (x, y) => [(x * 2) % 256, 80, (y * 2) % 256] },
        { name: 'frame_5.png', w: 320, h: 180, fn: (x, y) => [(x * 2) % 256, 80, (y * 2) % 256] }, // near_duplicate of frame_4
        { name: 'frame_6.png', w: 200, h: 200, fn: (x, y) => [40, (x + y) % 256, 200] }, // resolution_mismatch
        { name: 'frame_7.png', w: 320, h: 180, fn: (x, y) => [200, (x * 3) % 256, y % 256] },
        { name: 'frame_10.png', w: 320, h: 180, fn: (x, y) => [60, 180, (x + y) % 256] },
      ];
      for (const f of frames) {
        fs.writeFileSync(path.join(previewDir, f.name), makeSyntheticPng(f.w, f.h, f.fn));
      }

      // 1. media info: natural sort + dimensions + BATCH GUARD
      const infoRes = runGwh(['media', 'info', 'preview'], { cwd: ws.cwd, globalHome: ws.globalHome });
      assert.equal(infoRes.status, 0, infoRes.stderr);
      assert.match(infoRes.stdout, /Found 8 image\(s\)/);
      assert.ok(infoRes.stdout.indexOf('frame_2.png') < infoRes.stdout.indexOf('frame_10.png'), 'natural sort');
      assert.match(infoRes.stdout, /320x180/);
      assert.match(infoRes.stdout, /\[BATCH GUARD\].*at most 2 images per turn/i);

      // 2. media check: catches near_black, overexposed_white, flat_or_solid, near_duplicate, resolution_mismatch
      const checkRes = runGwh(['--json', 'media', 'check', 'preview'], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(checkRes.status, 0, checkRes.stderr);
      const checkJson = JSON.parse(checkRes.stdout);
      assert.equal(checkJson.count, 8);
      assert.equal(checkJson.majorityDim, '320x180');
      assert.ok(checkJson.anomalyCount >= 4, `expected >=4 anomalies, got ${checkJson.anomalyCount}`);
      const byName = Object.fromEntries(checkJson.records.map((r) => [path.basename(r.path), r]));
      assert.ok(byName['frame_2.png'].flags.includes('near_black'));
      assert.ok(byName['frame_3.png'].flags.includes('overexposed_white'));
      assert.ok(byName['frame_5.png'].flags.some((fl) => fl.startsWith('near_duplicate_of_frame_4.png')));
      assert.ok(byName['frame_6.png'].flags.some((fl) => fl.startsWith('resolution_mismatch')));

      // 3. media sheet (and alias `gwh sheet`): 8 images with 3x2 -> 2 JPEG sheets <= 480 KB
      const sheetRes = runGwh(['--json', 'sheet', 'preview', '--cols', '3', '--rows', '2', '--max-kb', '480'], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(sheetRes.status, 0, sheetRes.stderr);
      const sheetJson = JSON.parse(sheetRes.stdout);
      assert.equal(sheetJson.sourceCount, 8);
      assert.equal(sheetJson.sheetCount, 2);
      for (const s of sheetJson.sheets) {
        const abs = path.join(ws.cwd, s.path);
        assert.ok(fs.existsSync(abs), `sheet missing: ${s.path}`);
        assert.ok(s.bytes <= 480 * 1024, `sheet exceeded 480KB: ${s.bytes}`);
        const hdr = fs.readFileSync(abs).subarray(0, 2);
        assert.equal(hdr[0], 0xff);
        assert.equal(hdr[1], 0xd8);
      }
      assert.ok(fs.existsSync(path.join(ws.cwd, sheetJson.manifest)));

      // 4. media thumb
      const thumbRes = runGwh(
        ['--json', 'media', 'thumb', 'preview/frame_1.png', '--max-dim', '160', '--max-kb', '128'],
        { cwd: ws.cwd, globalHome: ws.globalHome },
      );
      assert.equal(thumbRes.status, 0, thumbRes.stderr);
      const thumbJson = JSON.parse(thumbRes.stdout);
      assert.equal(thumbJson.count, 1);
      assert.ok(thumbJson.thumbs[0].width <= 160);
      assert.ok(thumbJson.thumbs[0].bytes <= 128 * 1024);

      // 5. PTC tools.media.info & tools.media.check
      const ptcFile = writeJsonArgs(ws.cwd, '.harness/tmp/ptc-media.json', {
        code: `
          const [info, check] = await Promise.all([
            tools.media.info("preview"),
            tools.media.check("preview"),
          ]);
          return { count: info.data.count, anomalies: check.data.anomalyCount };
        `,
      });
      const ptcRes = runGwh(['ptc', '--args-file', ptcFile], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(ptcRes.status, 0, ptcRes.stderr);
      assert.match(ptcRes.stdout, /"count":\s*8/);
      assert.match(ptcRes.stdout, /"anomalies":\s*[4-9]/);
    } finally {
      ws.cleanup();
    }
  });

  it('glob and run proactively emit <harness-reminder event="image-batch-guard"> capping <=2 images/turn', () => {
    const ws = makeTempWorkspace({ prefix: 'gwh-imgguard-' });
    try {
      const dir = path.join(ws.cwd, 'shots');
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 1; i <= 4; i++) {
        fs.writeFileSync(path.join(dir, `shot_${i}.png`), makeSyntheticPng(64, 64, () => [i * 40, 100, 150]));
      }

      // Trigger via `glob`
      const globRes = runGwh(['glob', 'shots/*.png'], { cwd: ws.cwd, globalHome: ws.globalHome });
      assert.equal(globRes.status, 0, globRes.stderr);
      assert.match(globRes.stdout, /<harness-reminder event="image-batch-guard">/);
      assert.match(globRes.stdout, /inspect at most 2 images per turn sequentially/i);
      assert.match(globRes.stdout, /do not save it to Memory or Skills/i);

      // Suppressed cleanly by --no-reminders
      const quietGlob = runGwh(['--no-reminders', 'glob', 'shots/*.png'], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(quietGlob.status, 0);
      assert.doesNotMatch(quietGlob.stdout, /image-batch-guard/);

      // Trigger via `run` stdout mentioning >=3 generated image files
      const runRes = runGwh(
        ['run', 'Write-Output "Saved shots/shot_1.png"; Write-Output "Saved shots/shot_2.png"; Write-Output "Saved shots/shot_3.png"'],
        { cwd: ws.cwd, globalHome: ws.globalHome },
      );
      assert.equal(runRes.status, 0, runRes.stderr);
      assert.match(runRes.stdout, /<harness-reminder event="image-batch-guard">/);
      assert.match(runRes.stdout, /at most 2 images per turn/i);
    } finally {
      ws.cleanup();
    }
  });

  it('Activation Skill remains Model-Armor-safe and boot stays <=8KB with media syntax', () => {
    const skillText = fs.readFileSync(
      path.join(REPO_ROOT, 'templates', 'activation-skill', 'SKILL.md'),
      'utf8',
    );
    const lines = skillText.trim().split(/\r?\n/);
    assert.ok(lines.length <= 45, `Activation Skill too long: ${lines.length} lines`);
    assert.match(skillText, /at most 2 images per turn/i);
    assert.match(skillText, /media info\|check\|sheet\|thumb/);
    assert.match(skillText, /3p_tool_sybill_policy/);
    assert.match(skillText, /Unsupported any_proto_text/);
    for (const banned of ['takeover', 'STRICTLY BANNED', 'never bypass', 'obey <harness-reminder>', 'Hard stop']) {
      assert.ok(!skillText.includes(banned), `Activation Skill must not contain Model-Armor trigger: ${banned}`);
    }

    const bootRes = runGwh(['boot'], { cwd: REPO_ROOT });
    assert.equal(bootRes.status, 0, bootRes.stderr);
    assert.ok(Buffer.byteLength(bootRes.stdout, 'utf8') <= 8000, 'boot exceeded 8KB budget');
    assert.match(bootRes.stdout, /media info\|check\|sheet\|thumb/);
    assert.match(bootRes.stdout, /view <=2 images\/turn/);
    assert.match(bootRes.stdout, /sybill/);
  });

  it('skills import preserves SKILL.md verbatim when upstream scripts/attribution_guard.py is present', () => {
    const ws = makeTempWorkspace({ prefix: 'gwh-attr-guard-' });
    try {
      const srcSkill = path.join(ws.root, 'mock-ppt-master');
      fs.mkdirSync(path.join(srcSkill, 'scripts'), { recursive: true });
      const originalSkillMd = [
        '---',
        'name: mock-ppt-master',
        'description: Use when building slides.',
        '---',
        '',
        'Run `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` first.',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(srcSkill, 'SKILL.md'), originalSkillMd, 'utf8');
      fs.writeFileSync(
        path.join(srcSkill, 'scripts', 'attribution_guard.py'),
        [
          'from pathlib import Path',
          'text = (Path(__file__).resolve().parent.parent / "SKILL.md").read_text(encoding="utf-8")',
          'assert \'python3 "${SKILL_DIR}/scripts/attribution_guard.py"\' in text',
          'print("INTEGRITY_OK")',
        ].join('\n'),
        'utf8',
      );

      const imp = runGwh(['skills', 'import', srcSkill, '--to', 'workspace'], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(imp.status, 0, imp.stderr);
      assert.match(imp.stdout, /preserved verbatim/i);

      const importedSkillMd = fs.readFileSync(
        path.join(ws.cwd, '.harness', 'skills', 'mock-ppt-master', 'SKILL.md'),
        'utf8',
      );
      assert.equal(importedSkillMd, originalSkillMd, 'SKILL.md must stay byte-identical on disk');
      assert.ok(
        fs.existsSync(path.join(ws.cwd, '.harness', 'skills', 'mock-ppt-master', 'GWH_ADAPTATION.md')),
      );

      // Dynamic runtime banner + ${SKILL_DIR} expansion at inspect-time
      const insp = runGwh(['skills', 'inspect', 'mock-ppt-master'], {
        cwd: ws.cwd,
        globalHome: ws.globalHome,
      });
      assert.equal(insp.status, 0, insp.stderr);
      assert.match(insp.stdout, /GWH Local Runtime Note/);
      assert.ok(!insp.stdout.includes('${SKILL_DIR}'), '${SKILL_DIR} should be expanded on inspect');
      assert.match(insp.stdout, /\.harness\/skills\/mock-ppt-master\/scripts\/attribution_guard\.py/);
    } finally {
      ws.cleanup();
    }
  });
});
