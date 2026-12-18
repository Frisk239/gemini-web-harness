import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { makeTempWorkspace, runGwh } from './helpers.mjs';

describe('FS / Edit / Patch / Undo / Stat CLI contracts', () => {
  it('enforces strict workspace path confinement (blocks .. escape)', () => {
    const ws = makeTempWorkspace();
    try {
      const outsideFile = path.join(ws.root, 'outside-secret.txt');
      fs.writeFileSync(outsideFile, 'top-secret\n', 'utf8');

      const readEscape = runGwh(['read', '../outside-secret.txt'], ws);
      assert.notEqual(readEscape.status, 0, 'read ../ must be rejected');

      const writeEscape = runGwh(['write', '../outside-write.txt', '--stdin'], {
        ...ws,
        stdin: 'hacked\n',
      });
      assert.notEqual(writeEscape.status, 0, 'write ../ must be rejected');
      assert.equal(fs.existsSync(path.join(ws.root, 'outside-write.txt')), false);

      const editEscape = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: '../outside-secret.txt',
          old_string: 'top-secret',
          new_string: 'pwned',
        }),
      });
      assert.notEqual(editEscape.status, 0, 'edit ../ must be rejected');
      assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'top-secret\n');
    } finally {
      ws.cleanup();
    }
  });

  it('rejects symlink escape outside workspace when symlinks are permitted', () => {
    const ws = makeTempWorkspace();
    try {
      const outsideFile = path.join(ws.root, 'outside-link-target.txt');
      fs.writeFileSync(outsideFile, 'outside content\n', 'utf8');
      const linkPath = path.join(ws.cwd, 'escape-link.txt');
      try {
        fs.symlinkSync(outsideFile, linkPath);
      } catch {
        // Windows without Developer Mode / Admin may disallow file symlinks
        return;
      }

      const res = runGwh(['read', 'escape-link.txt'], ws);
      assert.notEqual(res.status, 0, 'reading symlink escaping workspace must be rejected');
    } finally {
      ws.cleanup();
    }
  });

  it('read: 1-indexed lines, offset/limit, ENOENT suggestions, dedup, and binary rejection', () => {
    const ws = makeTempWorkspace();
    try {
      const target = path.join(ws.cwd, 'sample.txt');
      fs.writeFileSync(target, 'alpha\nbeta\ngamma\ndelta\nepsilon\n', 'utf8');

      // Basic 1-indexed read
      const r1 = runGwh(['read', 'sample.txt'], ws);
      assert.equal(r1.status, 0, r1.stderr);
      assert.match(r1.stdout, /1\talpha/);
      assert.match(r1.stdout, /5\tepsilon/);

      // Duplicate unchanged read returns compact dedup stub
      const rDup = runGwh(['read', 'sample.txt'], ws);
      assert.equal(rDup.status, 0, rDup.stderr);
      assert.doesNotMatch(rDup.stdout, /5\tepsilon/, 'duplicate read should emit compact dedup stub');

      // --no-dedup bypasses dedup
      const rNoDedup = runGwh(['read', 'sample.txt', '--no-dedup'], ws);
      assert.equal(rNoDedup.status, 0, rNoDedup.stderr);
      assert.match(rNoDedup.stdout, /5\tepsilon/);

      // Offset & limit (offset 0 treated as 1; offset 2 limit 2 => lines 2..3)
      const rSlice = runGwh(['read', 'sample.txt', '--offset', '2', '--limit', '2', '--no-dedup'], ws);
      assert.equal(rSlice.status, 0, rSlice.stderr);
      assert.match(rSlice.stdout, /2\tbeta/);
      assert.match(rSlice.stdout, /3\tgamma/);
      assert.doesNotMatch(rSlice.stdout, /4\tdelta/);

      // ENOENT Levenshtein filename suggestion
      const rTypo = runGwh(['read', 'sampl.txt'], ws);
      assert.notEqual(rTypo.status, 0);
      assert.match(rTypo.stdout + rTypo.stderr, /sample\.txt/, 'should suggest close filename');

      // Binary file rejection
      const binPath = path.join(ws.cwd, 'data.bin');
      fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x89, 0x50]));
      const rBin = runGwh(['read', 'data.bin'], ws);
      assert.notEqual(rBin.status, 0, 'binary file read must fail');
    } finally {
      ws.cleanup();
    }
  });

  it('write: enforces read-before-overwrite, preserves CRLF & UTF-8 BOM, supports undo', () => {
    const ws = makeTempWorkspace();
    try {
      // Creating a brand-new file succeeds
      const wNew = runGwh(['write', 'created.txt', '--stdin'], {
        ...ws,
        stdin: 'hello world\nsecond line\n',
      });
      assert.equal(wNew.status, 0, wNew.stderr);
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'created.txt'), 'utf8'), 'hello world\nsecond line\n');

      // Existing unread file with UTF-8 BOM + CRLF
      const bomFile = path.join(ws.cwd, 'win-bom.txt');
      const bomHeader = Buffer.from([0xef, 0xbb, 0xbf]);
      fs.writeFileSync(bomFile, Buffer.concat([bomHeader, Buffer.from('line1\r\nline2\r\n', 'utf8')]));

      // Unread overwrite must be blocked
      const wBlocked = runGwh(['write', 'win-bom.txt', '--stdin'], {
        ...ws,
        stdin: 'updated1\nupdated2\n',
      });
      assert.notEqual(wBlocked.status, 0, 'overwriting unread file must fail');

      // Read first, then overwrite preserves BOM & CRLF
      assert.equal(runGwh(['read', 'win-bom.txt'], ws).status, 0);
      const wOk = runGwh(['write', 'win-bom.txt', '--stdin'], {
        ...ws,
        stdin: 'updated1\nupdated2\n',
      });
      assert.equal(wOk.status, 0, wOk.stderr);

      const rawAfter = fs.readFileSync(bomFile);
      assert.equal(rawAfter[0], 0xef, 'UTF-8 BOM byte 0 preserved');
      assert.equal(rawAfter[1], 0xbb, 'UTF-8 BOM byte 1 preserved');
      assert.equal(rawAfter[2], 0xbf, 'UTF-8 BOM byte 2 preserved');
      assert.equal(rawAfter.subarray(3).toString('utf8'), 'updated1\r\nupdated2\r\n', 'CRLF preserved');

      // Undo restores previous content
      const uRes = runGwh(['undo'], ws);
      assert.equal(uRes.status, 0, uRes.stderr);
      const rawUndo = fs.readFileSync(bomFile);
      assert.equal(rawUndo.subarray(3).toString('utf8'), 'line1\r\nline2\r\n');
    } finally {
      ws.cleanup();
    }
  });

  it('edit: enforces read-before-edit, stale check, uniqueness, and 8-stage matcher cascade', () => {
    const ws = makeTempWorkspace();
    try {
      const f = path.join(ws.cwd, 'code.ts');
      fs.writeFileSync(
        f,
        [
          'export function greet(name: string) {',
          '  const msg = "hello " + name;',
          '  if (name.length > 0) {',
          '    console.log(msg);',
          '    return msg;',
          '  }',
          '  return "empty";',
          '}',
          'const dup = 1;',
          'const dup = 1;',
          '',
        ].join('\n'),
        'utf8',
      );

      // 1. Unread edit blocked
      const unreadEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({ path: 'code.ts', old_string: '"empty"', new_string: '"none"' }),
      });
      assert.notEqual(unreadEdit.status, 0, 'edit before read must fail');

      // Read file first
      assert.equal(runGwh(['read', 'code.ts'], ws).status, 0);

      // 2. Ambiguous edit blocked unless replace_all
      const ambigEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({ path: 'code.ts', old_string: 'const dup = 1;', new_string: 'const dup = 2;' }),
      });
      assert.notEqual(ambigEdit.status, 0, 'ambiguous edit without replace_all must fail');

      // 3. Smart quotes stage
      const smartEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'code.ts',
          old_string: 'return \u201cempty\u201d;',
          new_string: 'return "blank";',
        }),
      });
      assert.equal(smartEdit.status, 0, smartEdit.stderr);
      assert.match(fs.readFileSync(f, 'utf8'), /return "blank";/);

      // 4. Line-number prefix strip stage
      const lineNumEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'code.ts',
          old_string: '2\t  const msg = "hello " + name;',
          new_string: '  const msg = "hi " + name;',
        }),
      });
      assert.equal(lineNumEdit.status, 0, lineNumEdit.stderr);
      assert.match(fs.readFileSync(f, 'utf8'), /const msg = "hi " \+ name;/);

      // 5. Common-indent flexible stage
      const indentEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'code.ts',
          old_string: 'if (name.length > 0) {\n  console.log(msg);\n  return msg;\n}',
          new_string: 'if (name.trim().length > 0) {\n  console.log(msg);\n  return msg;\n}',
        }),
      });
      assert.equal(indentEdit.status, 0, indentEdit.stderr);
      assert.match(fs.readFileSync(f, 'utf8'), /name\.trim\(\)\.length > 0/);

      // 6. replace_all works on exact duplicates
      const repAll = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'code.ts',
          old_string: 'const dup = 1;',
          new_string: 'const dup = 9;',
          replace_all: true,
        }),
      });
      assert.equal(repAll.status, 0, repAll.stderr);
      assert.equal((fs.readFileSync(f, 'utf8').match(/const dup = 9;/g) || []).length, 2);

      // 7. Block-anchor (>=3 lines, >=0.8 similarity) match stage
      const blockEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'code.ts',
          old_string: [
            'export function greet(name: string) {',
            '  const msg = "hi " + name;',
            '  if (name.trim().length > 0) {',
            '    console.log(msg);',
            '    return msg;',
            '  }',
            '  return "blank";',
            '}',
          ].join('\n'),
          new_string: [
            'export function greet(name: string) {',
            '  const msg = "welcome " + name;',
            '  if (name.trim().length > 0) {',
            '    console.log(msg);',
            '    return msg;',
            '  }',
            '  return "blank";',
            '}',
          ].join('\n'),
        }),
      });
      assert.equal(blockEdit.status, 0, blockEdit.stderr);
      assert.match(fs.readFileSync(f, 'utf8'), /welcome /);

      // 8. External modification causes stale-read rejection
      const modified = fs.readFileSync(f, 'utf8') + '// externally added\n';
      fs.writeFileSync(f, modified, 'utf8');
      // Touch mtime slightly forward so mtime definitely differs
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(f, future, future);

      const staleEdit = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({ path: 'code.ts', old_string: '"blank"', new_string: '"stale"' }),
      });
      assert.notEqual(staleEdit.status, 0, 'edit after external modification must fail stale check');
    } finally {
      ws.cleanup();
    }
  });

  it('read/edit preserves GB18030 encoding on Chinese text files', () => {
    const ws = makeTempWorkspace();
    try {
      // GB18030 bytes for "你好世界\n测试文本\n":
      // 你=C4 E3, 好=BA C3, 世=CA C0, 界=BD E7, \n=0A, 测=B2 E2, 试=CA D4, 文=CE C4, 本=B1 BE, \n=0A
      const gbBytes = Buffer.from([
        0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7, 0x0a,
        0xb2, 0xe2, 0xca, 0xd4, 0xce, 0xc4, 0xb1, 0xbe, 0x0a,
      ]);
      const gbFile = path.join(ws.cwd, 'gb18030.txt');
      fs.writeFileSync(gbFile, gbBytes);

      const r = runGwh(['read', 'gb18030.txt'], ws);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /你好世界/);
      assert.match(r.stdout, /测试文本/);

      const e = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({ path: 'gb18030.txt', old_string: '测试文本', new_string: '你好世界' }),
      });
      assert.equal(e.status, 0, e.stderr);
      const afterBytes = fs.readFileSync(gbFile);
      const decoded = new TextDecoder('gb18030').decode(afterBytes);
      assert.equal(decoded, '你好世界\n你好世界\n', 'GB18030 roundtrip preserved');
    } finally {
      ws.cleanup();
    }
  });

  it('patch: 2-phase all-or-nothing atomicity, Add/Update/Move/Delete, dry-run, and undo', () => {
    const ws = makeTempWorkspace();
    try {
      fs.writeFileSync(path.join(ws.cwd, 'a.txt'), 'one\ntwo\nthree\n', 'utf8');
      fs.writeFileSync(path.join(ws.cwd, 'remove-me.txt'), 'bye\n', 'utf8');

      // Read existing files before updating/deleting (read-before-mutate invariant)
      assert.equal(runGwh(['read', 'a.txt'], ws).status, 0);
      assert.equal(runGwh(['read', 'remove-me.txt'], ws).status, 0);

      // Atomicity check: a.txt hunk is valid, missing.txt fails -> a.txt MUST remain untouched!
      const badPatch = [
        '*** Begin Patch',
        '*** Update File: a.txt',
        '@@',
        ' one',
        '-two',
        '+TWO',
        ' three',
        '*** Update File: nonexistent.txt',
        '@@',
        '-foo',
        '+bar',
        '*** End Patch',
      ].join('\n');

      const badRes = runGwh(['patch', '--stdin'], { ...ws, stdin: badPatch });
      assert.notEqual(badRes.status, 0, 'patch with invalid hunk must fail');
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n', 'a.txt must NOT be partially written');

      // Valid multi-file patch (Add + Update + Move + Delete)
      const goodPatch = [
        '*** Begin Patch',
        '*** Add File: added.txt',
        '+hello added',
        '*** Update File: a.txt',
        '*** Move to: b.txt',
        '@@',
        ' one',
        '-two',
        '+TWO',
        ' three',
        '*** Delete File: remove-me.txt',
        '*** End Patch',
      ].join('\n');

      // Dry-run does not mutate filesystem
      const dryRes = runGwh(['patch', '--dry-run', '--stdin'], { ...ws, stdin: goodPatch });
      assert.equal(dryRes.status, 0, dryRes.stderr);
      assert.equal(fs.existsSync(path.join(ws.cwd, 'added.txt')), false);
      assert.equal(fs.existsSync(path.join(ws.cwd, 'a.txt')), true);

      // Actual patch applies cleanly
      const applyRes = runGwh(['patch', '--stdin'], { ...ws, stdin: goodPatch });
      assert.equal(applyRes.status, 0, applyRes.stderr);
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'added.txt'), 'utf8').trim(), 'hello added');
      assert.equal(fs.existsSync(path.join(ws.cwd, 'a.txt')), false);
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'b.txt'), 'utf8'), 'one\nTWO\nthree\n');
      assert.equal(fs.existsSync(path.join(ws.cwd, 'remove-me.txt')), false);

      // stat verifies file metadata
      const statRes = runGwh(['stat', 'b.txt'], ws);
      assert.equal(statRes.status, 0, statRes.stderr);
      assert.match(statRes.stdout, /sha256|size|lines/i);

      // undo list shows backups
      const undoList = runGwh(['undo', 'list'], ws);
      assert.equal(undoList.status, 0, undoList.stderr);
    } finally {
      ws.cleanup();
    }
  });
});
