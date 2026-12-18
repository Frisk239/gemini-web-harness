import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { makeTempWorkspace, runGwh, writeJsonArgs } from './helpers.mjs';

describe('Search / Outline / Batch / Exec / Checks / Verify / Artifact contracts', () => {
  it('grep, glob, outline, and batch return POSIX paths and skip .git/node_modules', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      fs.mkdirSync(path.join(ws.cwd, 'src', 'nested'), { recursive: true });
      fs.mkdirSync(path.join(ws.cwd, 'node_modules', 'pkg'), { recursive: true });

      fs.writeFileSync(
        path.join(ws.cwd, 'src', 'nested', 'math.ts'),
        [
          'export interface Calculator {',
          '  add(a: number, b: number): number;',
          '}',
          'export function addNumbers(a: number, b: number): number {',
          '  return a + b;',
          '}',
          'export class MathEngine {',
          '  multiply(a: number, b: number) { return a * b; }',
          '}',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(path.join(ws.cwd, 'node_modules', 'pkg', 'index.js'), 'export function addNumbers() {}\n', 'utf8');

      // glob skips node_modules and .git and outputs POSIX forward slashes
      const globRes = runGwh(['glob', '**/*'], ws);
      assert.equal(globRes.status, 0, globRes.stderr);
      assert.match(globRes.stdout, /src\/nested\/math\.ts/);
      assert.doesNotMatch(globRes.stdout, /node_modules/);
      assert.doesNotMatch(globRes.stdout, /src\\nested\\math\.ts/, 'must use POSIX forward slashes');

      // grep defaults to files_with_matches
      const grepFiles = runGwh(['grep', 'addNumbers'], ws);
      assert.equal(grepFiles.status, 0, grepFiles.stderr);
      assert.match(grepFiles.stdout, /src\/nested\/math\.ts/);

      // grep content mode
      const grepContent = runGwh(['grep', 'addNumbers', '-m', 'content'], ws);
      assert.equal(grepContent.status, 0, grepContent.stderr);
      assert.match(grepContent.stdout, /export function addNumbers/);

      // outline extracts TS symbols with line numbers
      const outRes = runGwh(['outline', 'src/nested/math.ts'], ws);
      assert.equal(outRes.status, 0, outRes.stderr);
      assert.match(outRes.stdout, /Calculator/);
      assert.match(outRes.stdout, /addNumbers/);
      assert.match(outRes.stdout, /MathEngine/);

      // batch runs multiple operations in one call
      const batchArgs = writeJsonArgs(ws.cwd, '.harness/tmp/batch.json', [
        { cmd: 'glob', args: ['src/**/*.ts'] },
        { cmd: 'stat', args: ['src/nested/math.ts'] },
      ]);
      const batchRes = runGwh(['batch', '--args-file', batchArgs], ws);
      assert.equal(batchRes.status, 0, batchRes.stderr);
      assert.match(batchRes.stdout, /src\/nested\/math\.ts/);
    } finally {
      ws.cleanup();
    }
  });

  it('run: PowerShell 5.1 UTF-8, empty sentinel, destructive blocklist, sleep block, dual spillover', () => {
    const ws = makeTempWorkspace();
    try {
      // 1. UTF-8 Chinese output
      const utf8Res = runGwh(['run', 'Write-Output "中文输出-OK"'], ws);
      assert.equal(utf8Res.status, 0, utf8Res.stderr);
      assert.match(utf8Res.stdout, /中文输出-OK/);

      // 2. Empty output sentinel
      const emptyRes = runGwh(['run', '$null = 1 + 1'], ws);
      assert.equal(emptyRes.status, 0, emptyRes.stderr);
      assert.match(emptyRes.stdout, /no output/i);

      // 3. Destructive commands blocked (exit code 5)
      for (const dangerous of [
        'git push --force origin main',
        'git reset --hard HEAD~1',
        'git clean -fdx',
        'Remove-Item -Recurse -Force .git',
      ]) {
        const blocked = runGwh(['run', dangerous], ws);
        assert.equal(blocked.status, 5, `expected exit code 5 for blocked command: ${dangerous}, got ${blocked.status}`);
      }

      // 4. Foreground sleep >= 25s blocked
      const sleepBlocked = runGwh(['run', 'Start-Sleep -Seconds 30'], ws);
      assert.notEqual(sleepBlocked.status, 0, 'foreground sleep >= 25s must be blocked');

      // 5. Success spillover (>30KB -> <persisted-output> + readable via artifact)
      const bigOk = runGwh(
        ['run', '1..2000 | ForEach-Object { Write-Output ("LINE_" + $_ + "_" + ("X" * 20)) }'],
        ws,
      );
      assert.equal(bigOk.status, 0, bigOk.stderr);
      assert.match(bigOk.stdout, /<persisted-output\b[^>]*>/i, 'large success output must spill to artifact');
      assert.match(bigOk.stdout, /<\/persisted-output>/i);
      const idMatch = bigOk.stdout.match(/<persisted-output\b[^>]*\bid="([^"]+)"/i);
      assert.ok(idMatch, 'persisted-output must expose artifact id');

      const artList = runGwh(['artifact', 'list'], ws);
      assert.equal(artList.status, 0, artList.stderr);
      assert.match(artList.stdout, new RegExp(idMatch[1]));

      const artRead = runGwh(['artifact', 'read', idMatch[1], '--offset', '1', '--limit', '5'], ws);
      assert.equal(artRead.status, 0, artRead.stderr);
      assert.match(artRead.stdout, /LINE_1_/);
      assert.match(artRead.stdout, /LINE_5_/);

      // 6. Failure truncation (head + tail preserved, middle truncated)
      const bigFail = runGwh(
        [
          'run',
          'Write-Output "HEAD_SENTINEL"; 1..1500 | ForEach-Object { Write-Output ("MID_" + ("Y" * 15)) }; Write-Output "TAIL_ERROR_STACK_SENTINEL"; exit 2',
        ],
        ws,
      );
      assert.notEqual(bigFail.status, 0);
      assert.match(bigFail.stdout + bigFail.stderr, /HEAD_SENTINEL/);
      assert.match(bigFail.stdout + bigFail.stderr, /TAIL_ERROR_STACK_SENTINEL/);
      assert.match(bigFail.stdout + bigFail.stderr, /truncated/i);
    } finally {
      ws.cleanup();
    }
  });

  it('run: post-run stale-read reminder and runaway doom-loop reminder', () => {
    const ws = makeTempWorkspace();
    try {
      const target = path.join(ws.cwd, 'watched.txt');
      fs.writeFileSync(target, 'initial\n', 'utf8');
      assert.equal(runGwh(['read', 'watched.txt'], ws).status, 0);

      // Modify file via gwh run -> should emit <harness-reminder> about stale read
      const modRes = runGwh(['run', 'Set-Content -Path watched.txt -Value "changed-by-run"'], ws);
      assert.equal(modRes.status, 0, modRes.stderr);
      assert.match(modRes.stdout, /<harness-reminder\b[^>]*>/i, 'modifying read file via run should emit harness-reminder');
      assert.match(modRes.stdout, /watched\.txt/);

      // Repeat identical failing/identical command to trigger runaway warning
      runGwh(['run', 'Write-Output "LOOP_SAME"'], ws);
      const second = runGwh(['run', 'Write-Output "LOOP_SAME"'], ws);
      const third = runGwh(['run', 'Write-Output "LOOP_SAME"'], ws);
      assert.match(
        second.stdout + third.stdout,
        /<harness-reminder\b[^>]*>/i,
        'repeated identical command+output should trigger runaway harness-reminder',
      );

      // abab cycle runaway warning
      runGwh(['run', 'Write-Output "CYCLE_A"'], ws);
      runGwh(['run', 'Write-Output "CYCLE_B"'], ws);
      runGwh(['run', 'Write-Output "CYCLE_A"'], ws);
      const cycle4 = runGwh(['run', 'Write-Output "CYCLE_B"'], ws);
      assert.match(
        cycle4.stdout,
        /<harness-reminder\b[^>]*>/i,
        'abab cycle should trigger runaway harness-reminder',
      );
    } finally {
      ws.cleanup();
    }
  });

  it('grep spills outputs >20KB to artifact with <persisted-output>', () => {
    const ws = makeTempWorkspace();
    try {
      const lines = [];
      for (let i = 0; i < 600; i++) {
        lines.push(`MATCH_BIG_${i}_${'Z'.repeat(50)}`);
      }
      fs.writeFileSync(path.join(ws.cwd, 'huge.log'), lines.join('\n') + '\n', 'utf8');

      const res = runGwh(['grep', 'MATCH_BIG_', '-m', 'content', '--limit', '600'], ws);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /<persisted-output\b[^>]*>/i, 'grep output >20KB should spill to artifact');
    } finally {
      ws.cleanup();
    }
  });

  it('checks and verify execute deterministically and clear dirty_files on VERDICT: PASS', () => {
    const ws = makeTempWorkspace();
    try {
      // Create a dirty file via gwh write
      assert.equal(
        runGwh(['write', 'hello.txt', '--stdin'], { ...ws, stdin: 'ok\n' }).status,
        0,
      );

      // checks concurrent execution
      const checksRes = runGwh(
        ['checks', '--cmd', 'c1=Write-Output "PASS1"', '--cmd', 'c2=Write-Output "PASS2"'],
        ws,
      );
      assert.equal(checksRes.status, 0, checksRes.stderr);
      assert.match(checksRes.stdout, /c1/);
      assert.match(checksRes.stdout, /c2/);

      // Configure verify commands in .harness/config.json
      fs.mkdirSync(path.join(ws.cwd, '.harness'), { recursive: true });
      fs.writeFileSync(
        path.join(ws.cwd, '.harness', 'config.json'),
        JSON.stringify(
          {
            verify: {
              commands: [{ name: 'smoke', command: 'Write-Output "VERIFY_OK"' }],
            },
          },
          null,
          2,
        ),
        'utf8',
      );

      const passVerify = runGwh(['verify'], ws);
      assert.equal(passVerify.status, 0, passVerify.stderr);
      assert.match(passVerify.stdout, /VERDICT:\s*PASS/);

      // Dirty files cleared after PASS
      const dirtyFile = path.join(ws.cwd, '.harness', 'state', 'dirty_files.json');
      if (fs.existsSync(dirtyFile)) {
        const parsed = JSON.parse(fs.readFileSync(dirtyFile, 'utf8'));
        const list = Array.isArray(parsed) ? parsed : (parsed.files ?? []);
        assert.equal(list.length, 0, 'dirty_files should be empty after verify PASS');
      }

      // Failing verify command => VERDICT: FAIL
      fs.writeFileSync(
        path.join(ws.cwd, '.harness', 'config.json'),
        JSON.stringify(
          {
            verify: {
              commands: [{ name: 'fail-step', command: 'Write-Output "BROKEN"; exit 1' }],
            },
          },
          null,
          2,
        ),
        'utf8',
      );
      const failVerify = runGwh(['verify'], ws);
      assert.notEqual(failVerify.status, 0);
      assert.match(failVerify.stdout + failVerify.stderr, /VERDICT:\s*FAIL/);
    } finally {
      ws.cleanup();
    }
  });
});
