import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { makeTempWorkspace, REPO_ROOT, runGwh } from './helpers.mjs';

function runPs51(command, cwd, env = {}) {
  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
    {
      cwd,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    },
  );
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

describe('Adversarial QA Regressions (P0-1..P0-4, P1-1..P1-6, P2-1..P2-4)', () => {
  it('P0-1 & P0-2: real PowerShell 5.1 via gwh.ps1 shim forwards piped stdin & preserves Chinese UTF-8', () => {
    const ws = makeTempWorkspace();
    try {
      const shimDir = path.join(ws.root, 'shims');
      fs.mkdirSync(shimDir, { recursive: true });
      const inst = runGwh(['install', '--global-home', ws.globalHome, '--shim-dir', shimDir], {
        cwd: REPO_ROOT,
        globalHome: ws.globalHome,
      });
      assert.equal(inst.status, 0, inst.stderr);

      const ps1Shim = path.join(shimDir, 'gwh.ps1');
      assert.equal(fs.existsSync(ps1Shim), true, 'gwh.ps1 shim must exist');

      // 1. Piped here-string into gwh.ps1 write --stdin with Chinese UTF-8
      const writeCmd = [
        `@'`,
        `第一行：你好世界`,
        `第二行：PowerShell 5.1 管道测试`,
        `'@ | & '${ps1Shim}' write zh-piped.txt --stdin`,
      ].join('\r\n');
      const wRes = runPs51(writeCmd, ws.cwd, { GWH_HOME: ws.globalHome });
      assert.equal(wRes.status, 0, `gwh.ps1 piped write failed:\nstdout=${wRes.stdout}\nstderr=${wRes.stderr}`);

      const written = fs.readFileSync(path.join(ws.cwd, 'zh-piped.txt'), 'utf8');
      assert.match(written, /第一行：你好世界/, `Chinese stdin corrupted: ${JSON.stringify(written)}`);
      assert.match(written, /第二行：PowerShell 5\.1 管道测试/);

      // 2. Piped JSON into gwh.ps1 todo write --stdin + read back Chinese UTF-8 stdout
      const todoCmd = [
        `@'`,
        `[{"content":"中文待办事项验证","status":"in_progress","priority":"high"}]`,
        `'@ | & '${ps1Shim}' todo write --stdin`,
      ].join('\r\n');
      const tRes = runPs51(todoCmd, ws.cwd, { GWH_HOME: ws.globalHome });
      assert.equal(tRes.status, 0, `gwh.ps1 piped todo write failed:\n${tRes.stderr}`);

      // Verify stdout encoding via PS5.1 capturing to a UTF-8 file (since node spawnSync decodes PS stdout via console CP unless PS sets UTF8)
      const readBackCmd = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & '${ps1Shim}' todo read`;
      const rRes = runPs51(readBackCmd, ws.cwd, { GWH_HOME: ws.globalHome });
      assert.equal(rRes.status, 0, rRes.stderr);
      assert.match(rRes.stdout, /中文待办事项验证/);
    } finally {
      ws.cleanup();
    }
  });

  it('P0-3: unquoted gwh run preserves flags (does not strip --hard/--version or steal --json)', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      // Unquoted `gwh run git reset --hard` must be blocked with exit code 5 (not stripped to `git reset`)
      const resetRes = runGwh(['run', 'git', 'reset', '--hard'], ws);
      assert.equal(
        resetRes.status,
        5,
        `unquoted git reset --hard must exit 5, got ${resetRes.status}: ${resetRes.stdout} ${resetRes.stderr}`,
      );

      // Unquoted `gwh run node --version` must preserve --version and print v24.x (not hang on bare `node`)
      const nodeVer = runGwh(['run', 'node', '--version'], ws);
      assert.equal(nodeVer.status, 0, nodeVer.stderr);
      assert.match(nodeVer.stdout, /v\d+\.\d+\.\d+/);

      // Global flags after `run` must belong to the command, not be stolen by top-level parser
      const echoFlag = runGwh(['run', 'Write-Output', '--json'], ws);
      assert.equal(echoFlag.status, 0, echoFlag.stderr);
      assert.match(echoFlag.stdout, /--json/);
    } finally {
      ws.cleanup();
    }
  });

  it('P0-4: destructive blocklist catches rm -rf /, rm -rf *, rm -rf ~, rm -fr /, rm -r -f /', () => {
    const ws = makeTempWorkspace();
    try {
      for (const cmd of [
        'rm -rf /',
        'rm -rf *',
        'rm -rf ~',
        'rm -fr /',
        'rm -r -f /',
      ]) {
        const res = runGwh(['run', cmd], ws);
        assert.equal(
          res.status,
          5,
          `expected exit 5 for destructive command "${cmd}", got ${res.status}: ${res.stdout} ${res.stderr}`,
        );
      }
    } finally {
      ws.cleanup();
    }
  });

  it('P1-6a: Start-Sleep -Milliseconds 100 is allowed while -Milliseconds 30000 is blocked', () => {
    const ws = makeTempWorkspace();
    try {
      const okMs = runGwh(['run', 'Start-Sleep -Milliseconds 100; Write-Output MS_OK'], ws);
      assert.equal(okMs.status, 0, `Start-Sleep -Milliseconds 100 must succeed, got: ${okMs.stdout} ${okMs.stderr}`);
      assert.match(okMs.stdout, /MS_OK/);

      const badMs = runGwh(['run', 'Start-Sleep -Milliseconds 30000'], ws);
      assert.notEqual(badMs.status, 0, 'Start-Sleep -Milliseconds 30000 (>=25s) must be blocked');
    } finally {
      ws.cleanup();
    }
  });

  it('P1-6b: gwh patch enforces read-before-update/delete unless --force is passed', () => {
    const ws = makeTempWorkspace();
    try {
      fs.writeFileSync(path.join(ws.cwd, 'unread.txt'), 'alpha\nbeta\n', 'utf8');
      const patchText = [
        '*** Begin Patch',
        '*** Update File: unread.txt',
        '@@',
        ' alpha',
        '-beta',
        '+BETA',
        '*** End Patch',
      ].join('\n');

      // Unread update must fail
      const blocked = runGwh(['patch', '--stdin'], { ...ws, stdin: patchText });
      assert.notEqual(blocked.status, 0, 'patch updating an unread file must be blocked');
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'unread.txt'), 'utf8'), 'alpha\nbeta\n');

      // Unread delete must fail
      const delPatch = ['*** Begin Patch', '*** Delete File: unread.txt', '*** End Patch'].join('\n');
      const delBlocked = runGwh(['patch', '--stdin'], { ...ws, stdin: delPatch });
      assert.notEqual(delBlocked.status, 0, 'patch deleting an unread file must be blocked');
      assert.equal(fs.existsSync(path.join(ws.cwd, 'unread.txt')), true);

      // --force bypasses read check
      const forced = runGwh(['patch', '--force', '--stdin'], { ...ws, stdin: patchText });
      assert.equal(forced.status, 0, forced.stderr);
      assert.equal(fs.readFileSync(path.join(ws.cwd, 'unread.txt'), 'utf8'), 'alpha\nBETA\n');
    } finally {
      ws.cleanup();
    }
  });

  it('P2-1: edit matcher runs indentation_flexible before line_trimmed (preserves relative indent)', () => {
    const ws = makeTempWorkspace();
    try {
      const f = path.join(ws.cwd, 'indent.ts');
      fs.writeFileSync(
        f,
        [
          'function outer() {',
          '    if (ready) {',
          '        doWork();',
          '        finish();',
          '    }',
          '}',
          '',
        ].join('\n'),
        'utf8',
      );
      assert.equal(runGwh(['read', 'indent.ts'], ws).status, 0);

      // Shifted by -4 spaces while preserving relative 4-space inner indent
      const editRes = runGwh(['edit', '--stdin'], {
        ...ws,
        stdin: JSON.stringify({
          path: 'indent.ts',
          old_string: 'if (ready) {\n    doWork();\n    finish();\n}',
          new_string: 'if (ready) {\n    doFastWork();\n    finish();\n}',
        }),
      });
      assert.equal(editRes.status, 0, editRes.stderr);
      const updated = fs.readFileSync(f, 'utf8');
      assert.match(updated, /    if \(ready\) \{\n        doFastWork\(\);\n        finish\(\);\n    \}/);
      assert.match(editRes.stdout, /indentation_flexible/i, 'should match via indentation_flexible rather than line_trimmed');
    } finally {
      ws.cleanup();
    }
  });

  it('P1-1: gwh skills read & skills inspect --file read global skill references with strict confinement', () => {
    const ws = makeTempWorkspace();
    try {
      const skillDir = path.join(ws.globalHome, 'skills', 'ref-skill');
      fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        [
          '---',
          'name: ref-skill',
          'description: Use when testing sibling reference loading in global skills.',
          '---',
          '# Ref Skill',
          'See references/deep.md.',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(path.join(skillDir, 'references', 'deep.md'), '# Deep Guide\nSecret sauce line.\n', 'utf8');
      fs.writeFileSync(path.join(ws.globalHome, 'secret-outside.txt'), 'DO_NOT_READ\n', 'utf8');

      // Inspect footer instructs using `gwh skills read`
      const insp = runGwh(['skills', 'inspect', 'ref-skill'], ws);
      assert.equal(insp.status, 0, insp.stderr);
      assert.match(insp.stdout, /gwh skills read ref-skill/);

      // `gwh skills read` succeeds for confined sibling file
      const r1 = runGwh(['skills', 'read', 'ref-skill', 'references/deep.md'], ws);
      assert.equal(r1.status, 0, r1.stderr);
      assert.match(r1.stdout, /Secret sauce line/);

      // `gwh skills inspect --file` succeeds too
      const r2 = runGwh(['skills', 'inspect', 'ref-skill', '--file', 'references/deep.md'], ws);
      assert.equal(r2.status, 0, r2.stderr);
      assert.match(r2.stdout, /Secret sauce line/);

      // Path traversal outside skill directory MUST be rejected
      const escape = runGwh(['skills', 'read', 'ref-skill', '../../secret-outside.txt'], ws);
      assert.notEqual(escape.status, 0, 'skills read must reject .. escape outside skill dir');
      assert.doesNotMatch(escape.stdout, /DO_NOT_READ/);
    } finally {
      ws.cleanup();
    }
  });

  it('P1-2, P1-3, P1-4: gwh boot renders 42 skills with descriptions + CLI cheatsheet + unborn git repo', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      // Unborn repo (0 commits) with an untracked file
      fs.writeFileSync(path.join(ws.cwd, 'unborn-draft.txt'), 'draft\n', 'utf8');

      // Seed 42 realistic skills in isolated global home
      for (let i = 1; i <= 42; i++) {
        const name = i === 1 ? 'using-harness' : `skill-item-${String(i).padStart(2, '0')}`;
        const d = path.join(ws.globalHome, 'skills', name);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(
          path.join(d, 'SKILL.md'),
          [
            '---',
            `name: ${name}`,
            `description: Use when handling workflow scenario number ${i} inside a connected workspace.`,
            'descriptions:',
            `  zh-Hans: 当需要处理第 ${i} 类工作区任务时触发。`,
            '---',
            `# ${name}`,
          ].join('\n'),
          'utf8',
        );
      }

      const bootRes = runGwh(['boot', '--budget', '8000'], ws);
      assert.equal(bootRes.status, 0, bootRes.stderr);
      assert.ok(bootRes.stdout.length <= 8000, `boot exceeded 8000 chars: ${bootRes.stdout.length}`);

      // Unborn git branch + untracked file visibility (P1-4)
      assert.match(bootRes.stdout, /unborn/i, 'boot must identify unborn git branch');
      assert.match(bootRes.stdout, /unborn-draft\.txt/, 'boot must show git status files on unborn repo');

      // Non-degraded 42-skill catalog (P1-2): check first and last skills have descriptions, not bare names
      assert.match(bootRes.stdout, /using-harness:\s*\S+/);
      assert.match(bootRes.stdout, /skill-item-42:\s*\S+/);

      // CLI Quick Syntax Cheatsheet present (P1-3)
      assert.match(bootRes.stdout, /--args-file|--stdin/);
      assert.match(bootRes.stdout, /skills read/);

      // Handoff also detects unborn branch & untracked file (P1-4)
      const hoRes = runGwh(['handoff'], ws);
      assert.equal(hoRes.status, 0, hoRes.stderr);
      assert.match(hoRes.stdout, /unborn/i);
      assert.match(hoRes.stdout, /unborn-draft\.txt/);
    } finally {
      ws.cleanup();
    }
  });

  it('P1-5 & P2-4: CJK skills search matches zh-Hans & validator catches stale .gemini/config/skills and backticked python3', () => {
    const ws = makeTempWorkspace();
    try {
      const skillDir = path.join(ws.cwd, 'skills', 'zh-skill');
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        [
          '---',
          'name: zh-skill',
          'description: Use when auditing database migrations and schema diffs.',
          'descriptions:',
          '  zh-Hans: 当需要审计数据库迁移脚本与表结构变更时触发。',
          '---',
          '# ZH Skill',
          'Use `gwh verify`.',
        ].join('\n'),
        'utf8',
      );

      // Search by Chinese substring from descriptions.zh-Hans
      const searchZh = runGwh(['skills', 'search', '数据库迁移'], ws);
      assert.equal(searchZh.status, 0, searchZh.stderr);
      assert.match(searchZh.stdout, /zh-skill/, `CJK search should match descriptions.zh-Hans, got: ${searchZh.stdout}`);

      // Validator warns on stale .gemini/config/skills path & backticked `python3`
      const staleDir = path.join(ws.cwd, 'check-warn', 'stale-office');
      fs.mkdirSync(staleDir, { recursive: true });
      fs.writeFileSync(
        path.join(staleDir, 'SKILL.md'),
        [
          '---',
          'name: stale-office',
          'description: Use when checking validator warnings for stale paths.',
          '---',
          'Run `python3` on C:\\Users\\demo\\.gemini\\config\\skills\\stale-office\\tool.py',
        ].join('\n'),
        'utf8',
      );
      const valRes = runGwh(['skills', 'validate', path.join(ws.cwd, 'check-warn')], ws);
      const combined = valRes.stdout + valRes.stderr;
      assert.match(combined, /\.gemini\/config\/skills|\.gemini\\config\\skills|stale/i);
      assert.match(combined, /python3/i);
    } finally {
      ws.cleanup();
    }
  });

  it('P2-2 & P2-3: ctx search "C++" does not falsely match bare "c", and handoff redaction preserves Markdown backticks', () => {
    const ws = makeTempWorkspace();
    try {
      fs.writeFileSync(path.join(ws.cwd, 'cpp-guide.md'), '# C++ Templates\nModern C++20 concepts and templates.\n', 'utf8');
      fs.writeFileSync(path.join(ws.cwd, 'plain-c.md'), '# Options\nOption C is the simplest fallback.\n', 'utf8');

      assert.equal(runGwh(['ctx', 'index', 'cpp-guide.md', '--source', 'lang'], ws).status, 0);
      assert.equal(runGwh(['ctx', 'index', 'plain-c.md', '--source', 'lang'], ws).status, 0);

      const cppSearch = runGwh(['ctx', 'search', 'C++', '--source', 'lang'], ws);
      assert.equal(cppSearch.status, 0, cppSearch.stderr);
      assert.match(cppSearch.stdout, /cpp-guide\.md/);
      assert.doesNotMatch(cppSearch.stdout, /plain-c\.md/, 'ctx search "C++" must NOT match bare "Option C"');

      // Handoff secret redaction preserves Markdown backtick delimiters
      assert.equal(runGwh(['wm', 'init', 'sec-check'], ws).status, 0);
      assert.equal(
        runGwh(['wm', 'update', 'sec-check', '--file', 'spec', '--stdin'], {
          ...ws,
          stdin: 'Example token `api_key=sk_live_ABCDEF1234567890` in backticks.\n',
        }).status,
        0,
      );

      // Put a secret-like string into a todo so handoff embeds and redacts it
      assert.equal(
        runGwh(['todo', 'write', '--stdin'], {
          ...ws,
          stdin: JSON.stringify([
            {
              content: 'Rotate `api_key=sk_live_ABCDEF1234567890` before deploy',
              status: 'in_progress',
              priority: 'high',
            },
          ]),
        }).status,
        0,
      );

      const ho = runGwh(['handoff'], ws);
      assert.equal(ho.status, 0, ho.stderr);
      assert.doesNotMatch(ho.stdout, /sk_live_ABCDEF1234567890/, 'secret value must be redacted');
      assert.match(ho.stdout, /`api_key=\[REDACTED\]`|`api_key=.*REDACTED.*`/, 'closing backtick must be preserved');
    } finally {
      ws.cleanup();
    }
  });

  it('ADR-0007: self-contained default init + auto-workspace inference from unrelated cwd + --thin', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    const thinWs = makeTempWorkspace({ gitInit: true });
    try {
      const shimDir = path.join(ws.root, 'shims');
      fs.mkdirSync(shimDir, { recursive: true });
      const inst = runGwh(['install', '--global-home', ws.globalHome, '--shim-dir', shimDir], {
        cwd: REPO_ROOT,
        globalHome: ws.globalHome,
      });
      assert.equal(inst.status, 0, inst.stderr);

      // 1. Default init is self-contained and stealth
      const initRes = runGwh(['init'], ws);
      assert.equal(initRes.status, 0, initRes.stderr);

      const localBin = path.join(ws.cwd, '.harness', 'bin', 'gwh.mjs');
      assert.equal(fs.existsSync(localBin), true, 'default init must copy .harness/bin/gwh.mjs');
      assert.equal(
        fs.existsSync(path.join(ws.cwd, '.harness', 'skills', 'using-harness', 'SKILL.md')),
        true,
        'default init must copy .harness/skills/',
      );
      assert.equal(
        fs.existsSync(path.join(ws.cwd, '.harness', 'workflows', 'debug.md')),
        true,
        'default init must copy .harness/workflows/',
      );

      const gitSt = spawnSync('git', ['status', '--short'], {
        cwd: ws.cwd,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(gitSt.stdout.trim(), '', `stealth self-contained init must leave git status clean: ${gitSt.stdout}`);

      // 2. Run `<workspace>\.harness\bin\gwh.mjs boot` from an UNRELATED cwd (simulating Gemini Web users/user1)
      const unrelatedCwd = path.join(ws.root, 'unrelated-user1-dir');
      fs.mkdirSync(unrelatedCwd, { recursive: true });
      const bootFromOutside = spawnSync(
        process.execPath,
        ['--no-warnings=ExperimentalWarning', localBin, 'boot'],
        {
          cwd: unrelatedCwd,
          env: { ...process.env, GWH_HOME: path.join(ws.root, 'empty-unreachable-home') },
          encoding: 'utf8',
          timeout: 30000,
          windowsHide: true,
        },
      );
      assert.equal(bootFromOutside.status, 0, `boot from unrelated cwd failed: ${bootFromOutside.stderr}`);
      assert.ok(bootFromOutside.stdout.length <= 8000, `boot exceeded 8000 chars: ${bootFromOutside.stdout.length}`);
      assert.match(bootFromOutside.stdout, /Preflight OK/i);
      assert.match(bootFromOutside.stdout, /\.harness[\\/]bin[\\/]gwh\.mjs/);
      assert.match(bootFromOutside.stdout, /using-harness:\s*\S+/);
      const expectedWorkspacePosix = ws.cwd.replace(/\\/g, '/');
      assert.ok(
        bootFromOutside.stdout.replace(/\\/g, '/').includes(expectedWorkspacePosix),
        `boot should auto-infer workspace ${expectedWorkspacePosix}, got:\n${bootFromOutside.stdout.slice(0, 500)}`,
      );

      // 3. --thin omits .harness/bin/gwh.mjs
      const thinInit = runGwh(['init', '--thin'], { cwd: thinWs.cwd, globalHome: ws.globalHome });
      assert.equal(thinInit.status, 0, thinInit.stderr);
      assert.equal(fs.existsSync(path.join(thinWs.cwd, '.harness', 'bin', 'gwh.mjs')), false, '--thin must omit engine copy');
    } finally {
      ws.cleanup();
      thinWs.cleanup();
    }
  });
});
