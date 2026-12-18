import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { makeTempWorkspace, REPO_ROOT, runGwh, writeJsonArgs } from './helpers.mjs';

describe('gwh v2.0 Qualitative Leap (PTC, Code Intel, Detached Jobs, Smart Verify/Evidence, FS Fixes)', () => {
  it('PTC: sandbox isolation, parallel+sequential tools, transactional store/load, spill, and failure mutation summary', () => {
    const ws = makeTempWorkspace();
    try {
      fs.writeFileSync(path.join(ws.cwd, 'alpha.ts'), 'export const alpha = 10;\n', 'utf8');
      fs.writeFileSync(path.join(ws.cwd, 'beta.ts'), 'export const beta = 20;\n', 'utf8');

      // 1. Sandbox isolation + parallel reads + sequential edit + store()
      const script1 = `
        const hasProcess = typeof process !== 'undefined';
        const hasRequire = typeof require !== 'undefined';
        const [r1, r2, g1] = await Promise.all([
          tools.read('alpha.ts'),
          tools.read('beta.ts'),
          tools.grep({ pattern: 'export const', mode: 'files' }),
        ]);
        const editRes = await tools.edit({
          path: 'alpha.ts',
          old_string: 'alpha = 10',
          new_string: 'alpha = ' + args.nextVal,
        });
        store('lastAlpha', { val: args.nextVal, edited: !editRes.isError }, 'alpha update');
        return {
          hasProcess,
          hasRequire,
          readOk: !r1.isError && !r2.isError,
          grepHasBeta: g1.output.includes('beta.ts'),
          editOk: !editRes.isError,
        };
      `;
      const args1 = writeJsonArgs(ws.cwd, '.harness/tmp/ptc1.json', {
        code: script1,
        args: { nextVal: 42 },
        description: 'parallel read + edit + store',
      });
      const res1 = runGwh(['--json', 'ptc', '--args-file', args1], ws);
      assert.equal(res1.status, 0, `ptc #1 failed:\nstdout=${res1.stdout}\nstderr=${res1.stderr}`);
      assert.match(fs.readFileSync(path.join(ws.cwd, 'alpha.ts'), 'utf8'), /alpha = 42/);
      assert.match(res1.stdout, /"hasProcess":\s*false/);
      assert.match(res1.stdout, /"hasRequire":\s*false/);
      assert.match(res1.stdout, /"editOk":\s*true/);

      // 2. Transactional load() across invocations
      const res2 = runGwh(['ptc', '--stdin'], {
        ...ws,
        stdin: `const prev = load('lastAlpha'); return { loadedVal: prev && prev.val };`,
      });
      assert.equal(res2.status, 0, res2.stderr);
      assert.match(res2.stdout, /42/);

      // 3. Large outer return spills to indented .harness/state/artifacts/ptc-*.json
      const resSpill = runGwh(['ptc', '--max-bytes', '2048', '--stdin'], {
        ...ws,
        stdin: `
          const rows = [];
          for (let i = 0; i < 400; i++) rows.push({ id: i, text: 'ROW_PAYLOAD_' + i + '_' + 'X'.repeat(40) });
          return { rows };
        `,
      });
      assert.equal(resSpill.status, 0, resSpill.stderr);
      const artDir = path.join(ws.cwd, '.harness', 'state', 'artifacts');
      const ptcArtifacts = fs.existsSync(artDir)
        ? fs.readdirSync(artDir).filter((f) => f.startsWith('ptc-') && f.endsWith('.json'))
        : [];
      assert.ok(ptcArtifacts.length >= 1, `expected spilled ptc-*.json artifact, stdout:\n${resSpill.stdout}`);
      const spilledRaw = fs.readFileSync(path.join(artDir, ptcArtifacts[0]), 'utf8');
      assert.match(spilledRaw, /\n  "rows":/, 'spilled PTC JSON must be indented for line-oriented artifact reading');

      // 4. Failure after mutating call reports completedBeforeFailureSummary (and commits store on guest error)
      const resFail = runGwh(['ptc', '--stdin'], {
        ...ws,
        stdin: `
          await tools.write({ path: 'mutated-before-crash.txt', content: 'written\\n' });
          store('beforeCrash', { saved: true });
          throw new Error('BOOM_AFTER_WRITE');
        `,
      });
      assert.notEqual(resFail.status, 0, 'thrown guest error must exit non-zero');
      assert.match(
        resFail.stdout + resFail.stderr,
        /mutated-before-crash\.txt/i,
        'failure summary must list completed mutation before error',
      );
      assert.match(resFail.stdout + resFail.stderr, /BOOM_AFTER_WRITE/);
      // Store committed on guest error (MiniMax transactional invariant)
      const resLoadAfterErr = runGwh(['ptc', '--stdin'], {
        ...ws,
        stdin: `return load('beforeCrash');`,
      });
      assert.equal(resLoadAfterErr.status, 0, resLoadAfterErr.stderr);
      assert.match(resLoadAfterErr.stdout, /true/);

      // 5. Timeout discards staged store writes
      const resTimeout = runGwh(['ptc', '--timeout', '1', '--stdin'], {
        ...ws,
        stdin: `
          store('shouldDiscard', { nope: true });
          while (true) {}
        `,
      });
      assert.notEqual(resTimeout.status, 0, 'infinite loop must time out');
      const resCheckDiscard = runGwh(['ptc', '--stdin'], {
        ...ws,
        stdin: `return { found: load('shouldDiscard') !== undefined };`,
      });
      assert.equal(resCheckDiscard.status, 0, resCheckDiscard.stderr);
      assert.match(resCheckDiscard.stdout, /false/);
    } finally {
      ws.cleanup();
    }
  });

  it('Code Intel: symbol (--enclosing), related (4-way), outline --mode skeleton, slices (+read_state edit), search, pack, and upgraded grep', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      fs.mkdirSync(path.join(ws.cwd, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws.cwd, 'tests'), { recursive: true });

      fs.writeFileSync(
        path.join(ws.cwd, 'src', 'math.ts'),
        [
          'export interface MathConfig {',
          '  precision: number;',
          '}',
          '',
          'export function computeTotal(a: number, b: number): number {',
          '  const sum = a + b;',
          '  return sum;',
          '}',
          '',
          'export class Ledger {',
          '  private balance = 0;',
          '  add(amount: number): number {',
          '    this.balance = computeTotal(this.balance, amount);',
          '    return this.balance;',
          '  }',
          '}',
          '',
        ].join('\n'),
        'utf8',
      );

      fs.writeFileSync(
        path.join(ws.cwd, 'src', 'service.ts'),
        [
          'import { computeTotal, Ledger } from "./math.js";',
          '',
          'export function runCheckout(items: number[]): number {',
          '  const ledger = new Ledger();',
          '  let total = 0;',
          '  for (const item of items) {',
          '    total = computeTotal(total, ledger.add(item));',
          '  }',
          '  return total;',
          '}',
          '',
        ].join('\n'),
        'utf8',
      );

      fs.writeFileSync(
        path.join(ws.cwd, 'tests', 'math.test.ts'),
        [
          'import { computeTotal } from "../src/math.js";',
          'console.log(computeTotal(2, 3));',
          '',
        ].join('\n'),
        'utf8',
      );

      spawnSync('git', ['add', '.'], { cwd: ws.cwd, windowsHide: true });
      spawnSync('git', ['commit', '-m', 'init math and service'], { cwd: ws.cwd, windowsHide: true });

      // 1. gwh symbol with --enclosing
      const symRes = runGwh(['symbol', 'computeTotal', '--enclosing'], ws);
      assert.equal(symRes.status, 0, symRes.stderr);
      assert.match(symRes.stdout, /definitions/i);
      assert.match(symRes.stdout, /src\/math\.ts/);
      assert.match(symRes.stdout, /src\/service\.ts/);

      // 2. gwh related (ESM .js -> .ts imports + reverse importers + tests + git co-change)
      const relService = runGwh(['related', 'src/service.ts'], ws);
      assert.equal(relService.status, 0, relService.stderr);
      assert.match(relService.stdout, /src\/math\.ts/, 'related should resolve ./math.js -> src/math.ts');

      const relMath = runGwh(['related', 'src/math.ts'], ws);
      assert.equal(relMath.status, 0, relMath.stderr);
      assert.match(relMath.stdout, /src\/service\.ts/, 'related should find reverse importer src/service.ts');
      assert.match(relMath.stdout, /tests\/math\.test\.ts/, 'related should find matching test file');

      // 3. gwh outline multi-file --mode skeleton
      const skelRes = runGwh(['outline', 'src/math.ts', 'src/service.ts', '--mode', 'skeleton'], ws);
      assert.equal(skelRes.status, 0, skelRes.stderr);
      assert.match(skelRes.stdout, /MathConfig/);
      assert.match(skelRes.stdout, /computeTotal/);
      assert.match(skelRes.stdout, /runCheckout/);

      // 4. gwh slices updates read_state.json so follow-up gwh edit works WITHOUT prior gwh read!
      const slicesRes = runGwh(['slices', '--symbols', 'src/math.ts::computeTotal'], ws);
      assert.equal(slicesRes.status, 0, slicesRes.stderr);
      assert.match(slicesRes.stdout, /const sum = a \+ b;/);

      const editAfterSlices = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'src/math.ts',
          old_string: 'const sum = a + b;',
          new_string: 'const sum = a + b + 0;',
        }),
      });
      assert.equal(
        editAfterSlices.status,
        0,
        `edit after slices must succeed without redundant read:\n${editAfterSlices.stdout}\n${editAfterSlices.stderr}`,
      );

      // 5. gwh search (parallel heterogeneous batch_search)
      const searchArgs = writeJsonArgs(ws.cwd, '.harness/tmp/batch-search.json', [
        { type: 'symbol', pattern: 'Ledger' },
        { type: 'text', pattern: 'runCheckout' },
        { type: 'fuzzy', pattern: 'srv' },
      ]);
      const searchRes = runGwh(['search', '--args-file', searchArgs], ws);
      assert.equal(searchRes.status, 0, searchRes.stderr);
      assert.match(searchRes.stdout, /Ledger/);
      assert.match(searchRes.stdout, /src\/service\.ts/);

      // 6. gwh pack bounded context packager
      const packRes = runGwh(['pack', 'src/service.ts', '--deps', '--budget', '12000'], ws);
      assert.equal(packRes.status, 0, packRes.stderr);
      assert.ok(packRes.stdout.length <= 13000);
      assert.match(packRes.stdout, /runCheckout/);
      assert.match(packRes.stdout, /src\/math\.ts/);

      // 7. Upgraded grep: -o/--only-matching, -U/--multiline, summary header
      const grepO = runGwh(['grep', 'compute[A-Za-z]+', '-o', '-m', 'content'], ws);
      assert.equal(grepO.status, 0, grepO.stderr);
      assert.match(grepO.stdout, /computeTotal/);
      assert.match(grepO.stdout, /Found \d+/i);

      const grepMulti = runGwh(['grep', 'const sum =[^\\n]+\\n\\s+return sum;', '-U', '-m', 'content'], ws);
      assert.equal(grepMulti.status, 0, grepMulti.stderr);
      assert.match(grepMulti.stdout, /src\/math\.ts/);
    } finally {
      ws.cleanup();
    }
  });

  it('Detached Background Jobs: run --bg, --soft-yield, job list/status/log/stop, lookup guidance & Windows tree kill', () => {
    const ws = makeTempWorkspace();
    try {
      // 1. Explicit background job (`run --bg`) + job list/status/log --wait
      const bgStart = runGwh(
        ['--json', 'run', '--bg', 'Write-Output "BG_STEP_1"; Start-Sleep -Milliseconds 300; Write-Output "BG_STEP_2"'],
        ws,
      );
      assert.equal(bgStart.status, 0, `run --bg failed: ${bgStart.stderr}`);
      const bgJson = JSON.parse(bgStart.stdout);
      const jobId = bgJson.jobId ?? bgJson.id;
      assert.ok(jobId, `expected jobId in run --bg output: ${bgStart.stdout}`);

      const listRes = runGwh(['job', 'list'], ws);
      assert.equal(listRes.status, 0, listRes.stderr);
      assert.match(listRes.stdout, new RegExp(jobId));

      // Wait for completion via bounded `job log --wait`
      let combinedLog = '';
      for (let attempt = 0; attempt < 4; attempt++) {
        const logRes = runGwh(['job', 'log', jobId, '--wait', '4000'], ws);
        assert.equal(logRes.status, 0, logRes.stderr);
        combinedLog += logRes.stdout;
        if (combinedLog.includes('BG_STEP_2') && /status:(completed|succeeded|exited|done)/i.test(logRes.stdout)) {
          break;
        }
      }
      assert.match(combinedLog, /BG_STEP_1/);
      assert.match(combinedLog, /BG_STEP_2/);

      const statusDone = runGwh(['job', 'status', jobId], ws);
      assert.equal(statusDone.status, 0, statusDone.stderr);
      assert.match(statusDone.stdout, /exit 0|completed/i);

      // 2. Soft-yield auto-promotion (`--soft-yield 1`) + `job stop` kills spawned child tree cleanly!
      const pidMarker = path.join(ws.cwd, 'child.pid').replace(/\\/g, '/');
      const longCmd = `node -e "const fs=require('fs'); fs.writeFileSync('${pidMarker}', String(process.pid)); setInterval(()=>{}, 1000)"`;
      const yieldRes = runGwh(['--json', 'run', '--soft-yield', '1', longCmd], ws);
      assert.equal(yieldRes.status, 0, `soft-yield should promote cleanly (exit 0), got ${yieldRes.status}: ${yieldRes.stderr}`);
      const yieldJson = JSON.parse(yieldRes.stdout);
      const yJobId = yieldJson.jobId ?? yieldJson.id;
      assert.ok(yJobId, `expected promoted jobId: ${yieldRes.stdout}`);

      // Wait briefly until child node writes its PID (up to 4s)
      const waitEnd = Date.now() + 4000;
      while (!fs.existsSync(path.join(ws.cwd, 'child.pid')) && Date.now() < waitEnd) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
      const childPid = fs.existsSync(path.join(ws.cwd, 'child.pid'))
        ? Number.parseInt(fs.readFileSync(path.join(ws.cwd, 'child.pid'), 'utf8').trim(), 10)
        : 0;

      const stopRes = runGwh(['job', 'stop', yJobId], ws);
      assert.equal(stopRes.status, 0, stopRes.stderr);

      // Confirm spawned grandchild Node PID is actually dead (proving process-tree kill!)
      if (childPid > 0) {
        let alive = true;
        for (let i = 0; i < 15; i++) {
          try {
            process.kill(childPid, 0);
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
          } catch {
            alive = false;
            break;
          }
        }
        assert.equal(alive, false, `grandchild PID ${childPid} must be terminated by job stop tree-kill`);
      }

      // 3. Unknown job stop prints ZCode TASK_STOP_LOOKUP_FAILURE_GUIDANCE
      const badStop = runGwh(['job', 'stop', 'job-does-not-exist-999'], ws);
      assert.notEqual(badStop.status, 0);
      assert.match(badStop.stdout + badStop.stderr, /does not mean the task has completed or stopped/i);
    } finally {
      ws.cleanup();
    }
  });

  it('Smart Verify & Evidence: PARTIAL unconfigured, Node auto-detect, done-checks, spec.md criteria, open-todo & conflict gates, evidence brief', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      // 1. Unconfigured empty workspace -> VERDICT: PARTIAL (not blind FAIL!)
      const partialRes = runGwh(['verify'], ws);
      assert.match(partialRes.stdout + partialRes.stderr, /VERDICT:\s*PARTIAL/);

      // 2. Zero-config Node project auto-detect + done-checks + spec.md ⟦check:...⟧
      fs.writeFileSync(
        path.join(ws.cwd, 'package.json'),
        JSON.stringify(
          {
            name: 'mini-node-pkg',
            version: '1.0.0',
            scripts: { test: 'node -e "console.log(\'AUTO_NODE_TEST_OK\')"' },
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.writeFileSync(
        path.join(ws.cwd, 'report.md'),
        '# Final Report\nStatus: READY_FOR_RELEASE\n',
        'utf8',
      );
      fs.writeFileSync(path.join(ws.cwd, 'data.json'), '{"ok": true}\n', 'utf8');

      // Working memory spec with encoded ⟦check:{...}⟧ + deliverable path
      assert.equal(runGwh(['wm', 'init', 'release-v2'], ws).status, 0);
      assert.equal(
        runGwh(['wm', 'update', 'release-v2', '--file', 'spec', '--stdin'], {
          ...ws,
          stdin: [
            '# Spec',
            '## Verification Criteria',
            '- Deliverable `report.md`',
            '- ⟦check:{"kind":"heading","file":"report.md","all":["Final Report"]}⟧',
          ].join('\n'),
        }).status,
        0,
      );

      // Open todo blocks PASS until --allow-open-todos or completed
      assert.equal(
        runGwh(['todo', 'write', '--stdin'], {
          ...ws,
          stdin: JSON.stringify([{ content: 'Finish docs', status: 'in_progress', priority: 'high' }]),
        }).status,
        0,
      );

      const blockedByTodo = runGwh(
        [
          'verify',
          '--assert',
          JSON.stringify([
            { kind: 'contains', file: 'report.md', all: ['READY_FOR_RELEASE'] },
            { kind: 'json_valid', file: 'data.json' },
          ]),
        ],
        ws,
      );
      assert.notEqual(blockedByTodo.status, 0, 'open todo must block verify PASS');
      assert.match(blockedByTodo.stdout + blockedByTodo.stderr, /Finish docs|open todo/i);

      // Passing with --allow-open-todos succeeds, auto-detects Node test, saves verify_last.json
      const passRes = runGwh(
        [
          '--json',
          'verify',
          '--allow-open-todos',
          '--assert',
          JSON.stringify([
            { kind: 'contains', file: 'report.md', all: ['READY_FOR_RELEASE'] },
            { kind: 'json_valid', file: 'data.json' },
          ]),
        ],
        ws,
      );
      assert.equal(passRes.status, 0, `verify should pass:\n${passRes.stdout}\n${passRes.stderr}`);
      const receipt = JSON.parse(passRes.stdout);
      assert.equal(receipt.verdict, 'PASS');
      assert.ok(['light', 'standard', 'heavy'].includes(receipt.reviewTier), `invalid reviewTier: ${receipt.reviewTier}`);
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'state', 'verify_last.json')), true);

      // 3. Merge conflict marker on dirty file fails verify!
      assert.equal(
        runGwh(['write', 'conflict.txt', '--stdin'], {
          ...ws,
          stdin: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n',
        }).status,
        0,
      );
      const conflictVerify = runGwh(['verify', '--allow-open-todos'], ws);
      assert.notEqual(conflictVerify.status, 0, 'merge conflict marker in dirty file must fail verify');
      assert.match(conflictVerify.stdout + conflictVerify.stderr, /conflict\.txt/);

      // 4. gwh evidence produces bounded <=14,000 char provenance-tagged brief escaping < and >
      const evRes = runGwh(['evidence', '--claim', 'Verify <script> release readiness'], ws);
      assert.equal(evRes.status, 0, evRes.stderr);
      assert.ok(evRes.stdout.length <= 14500, `evidence brief too large: ${evRes.stdout.length}`);
      assert.match(evRes.stdout, /harness_state/i);
      assert.doesNotMatch(evRes.stdout, /<script>/, 'angle brackets in claim must be escaped');
    } finally {
      ws.cleanup();
    }
  });

  it('v2.0 FS & Boot fixes: write/stat line-count agreement, sourceTool dedup, trailing-newline delete, reserved device guard, boot self-contained display, THIRD_PARTY_NOTICES', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      // 1. write vs stat line-count agreement (3 logical lines for "a\nb\nc\n")
      const wRes = runGwh(['write', 'lines.txt', '--stdin'], {
        ...ws,
        stdin: 'line1\nline2\nline3\n',
      });
      assert.equal(wRes.status, 0, wRes.stderr);
      assert.match(wRes.stdout, /\b3 lines\b/, `write must report 3 lines, got: ${wRes.stdout}`);
      assert.match(wRes.stdout, /no need to Read it back/i);

      const sRes = runGwh(['stat', 'lines.txt'], ws);
      assert.equal(sRes.status, 0, sRes.stderr);
      assert.match(sRes.stdout, /lines:\s*3\b|\b3 lines\b/i, `stat must agree on 3 lines, got: ${sRes.stdout}`);

      // 2. sourceTool dedup fix: read right after write MUST return real content, NOT [unchanged since last read]
      const rAfterWrite = runGwh(['read', 'lines.txt'], ws);
      assert.equal(rAfterWrite.status, 0, rAfterWrite.stderr);
      assert.match(rAfterWrite.stdout, /1\tline1/);
      assert.match(rAfterWrite.stdout, /3\tline3/);

      // Second consecutive Read DOES dedup
      const rSecond = runGwh(['read', 'lines.txt'], ws);
      assert.equal(rSecond.status, 0, rSecond.stderr);
      assert.doesNotMatch(rSecond.stdout, /3\tline3/);

      // 3. applyEditToContent trailing-newline delete (removing line2 cleanly leaves no blank line)
      const delLine = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({ path: 'lines.txt', old_string: 'line2', new_string: '' }),
      });
      assert.equal(delLine.status, 0, delLine.stderr);
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'lines.txt'), 'utf8'), 'line1\nline3\n');

      // 4. Windows reserved device name rejected pre-flight
      const devRes = runGwh(['read', 'NUL'], ws);
      assert.notEqual(devRes.status, 0, 'reading Windows reserved device NUL must be rejected');

      // 5. Boot self-contained display (shows Mode: self-contained (.harness) + $g shortcut + v2 commands)
      const shimDir = path.join(ws.root, 'shims');
      fs.mkdirSync(shimDir, { recursive: true });
      assert.equal(
        runGwh(['install', '--global-home', ws.globalHome, '--shim-dir', shimDir], {
          cwd: REPO_ROOT,
          globalHome: ws.globalHome,
        }).status,
        0,
      );
      assert.equal(runGwh(['init'], ws).status, 0);

      const bootRes = runGwh(['boot'], ws);
      assert.equal(bootRes.status, 0, bootRes.stderr);
      assert.ok(bootRes.stdout.length <= 8000, `boot exceeded 8000 chars: ${bootRes.stdout.length}`);
      assert.match(bootRes.stdout, /Mode:\s*self-contained/i);
      assert.match(bootRes.stdout, /\$g\s*=/);
      assert.match(bootRes.stdout, /\bptc\b/);
      assert.match(bootRes.stdout, /\bevidence\b/);

      // 6. THIRD_PARTY_NOTICES.md attribution check
      const noticesPath = path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md');
      assert.equal(fs.existsSync(noticesPath), true, 'THIRD_PARTY_NOTICES.md must exist');
      const notices = fs.readFileSync(noticesPath, 'utf8');
      assert.match(notices, /ZCode/i);
      assert.match(notices, /Apache-2\.0/i);
      assert.match(notices, /minimax-code/i);
      assert.match(notices, /agy-fast/i);
      assert.match(notices, /MIT/i);
    } finally {
      ws.cleanup();
    }
  });
});
