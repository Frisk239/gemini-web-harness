import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { makeTempWorkspace, runGwh, writeJsonArgs } from './helpers.mjs';

describe('State / Ctx FTS5 / Todo / Memory / WM / Handoff / No-Plan-Mode contracts', () => {
  it('excludes Plan Mode (gwh plan must not exist)', () => {
    const ws = makeTempWorkspace();
    try {
      const res = runGwh(['plan'], ws);
      assert.notEqual(res.status, 0, 'gwh plan must not be supported (ADR-0006)');
    } finally {
      ws.cleanup();
    }
  });

  it('ctx: Node 24 node:sqlite FTS5 index, multi-query search, stats, and purge', () => {
    const ws = makeTempWorkspace();
    try {
      const docPath = path.join(ws.cwd, 'architecture.md');
      fs.writeFileSync(
        docPath,
        [
          '# Authentication Module',
          'Tokens are issued via OAuth2 PKCE flow and refreshed every 15 minutes.',
          '',
          '# Billing Pipeline',
          'Invoices are reconciled nightly using idempotent ledger checkpoints.',
          '',
          '# Deployment Strategy',
          'Canary rollouts shift 10 percent traffic before full cutover.',
          '',
        ].join('\n'),
        'utf8',
      );

      const idxRes = runGwh(['ctx', 'index', 'architecture.md', '--source', 'arch-docs'], ws);
      assert.equal(idxRes.status, 0, idxRes.stderr);
      assert.equal(
        fs.existsSync(path.join(ws.cwd, '.harness', 'state', 'kb.sqlite')),
        true,
        'kb.sqlite must be created in .harness/state/',
      );

      // Multi-query BM25 search with source filter
      const searchRes = runGwh(['ctx', 'search', 'PKCE', 'idempotent', '--source', 'arch-docs'], ws);
      assert.equal(searchRes.status, 0, searchRes.stderr);
      assert.match(searchRes.stdout, /architecture\.md/i);
      assert.match(searchRes.stdout, /PKCE|idempotent/i);

      // Stats
      const statsRes = runGwh(['ctx', 'stats'], ws);
      assert.equal(statsRes.status, 0, statsRes.stderr);
      assert.match(statsRes.stdout, /arch-docs/i);

      // Purge requires --confirm
      const purgeNoConfirm = runGwh(['ctx', 'purge'], ws);
      assert.notEqual(purgeNoConfirm.status, 0, 'ctx purge without --confirm must fail');

      const purgeOk = runGwh(['ctx', 'purge', '--confirm'], ws);
      assert.equal(purgeOk.status, 0, purgeOk.stderr);
    } finally {
      ws.cleanup();
    }
  });

  it('todo: atomic write, strict max-1 in_progress invariant, read, and clear', () => {
    const ws = makeTempWorkspace();
    try {
      // Two in_progress items must be rejected!
      const invalidTodos = [
        { content: 'Task A', status: 'in_progress', priority: 'high' },
        { content: 'Task B', status: 'in_progress', priority: 'medium' },
      ];
      const badRes = runGwh(['todo', 'write', '--stdin'], {
        ...ws,
        stdin: JSON.stringify(invalidTodos),
      });
      assert.notEqual(badRes.status, 0, 'must reject >1 in_progress todo');

      // Valid todo list with 1 in_progress
      const validTodos = [
        { content: 'Design API contract', status: 'completed', priority: 'high' },
        { content: 'Implement CLI', status: 'in_progress', priority: 'high' },
        { content: 'Write tests', status: 'pending', priority: 'medium' },
      ];
      const argsFile = writeJsonArgs(ws.cwd, '.harness/tmp/todos.json', validTodos);
      const okRes = runGwh(['todo', 'write', '--args-file', argsFile], ws);
      assert.equal(okRes.status, 0, okRes.stderr);

      const readRes = runGwh(['todo', 'read'], ws);
      assert.equal(readRes.status, 0, readRes.stderr);
      assert.match(readRes.stdout, /Implement CLI/);
      assert.match(readRes.stdout, /in_progress/i);

      const clearRes = runGwh(['todo', 'clear'], ws);
      assert.equal(clearRes.status, 0, clearRes.stderr);
    } finally {
      ws.cleanup();
    }
  });

  it('memory: single-fact files + deduplicated MEMORY.md index + check + remove', () => {
    const ws = makeTempWorkspace();
    try {
      const payload = {
        name: 'windows_ps51_rule',
        description: 'Avoid && and heredocs in Windows PowerShell 5.1',
        type: 'feedback',
        body: 'Why: Host shell is Windows PowerShell 5.1.\n\nHow to apply: Use ; and $LASTEXITCODE.',
      };
      const w1 = runGwh(['memory', 'write', '--stdin'], { ...ws, stdin: JSON.stringify(payload) });
      assert.equal(w1.status, 0, w1.stderr);

      // Writing same memory again must not duplicate pointer in MEMORY.md
      const w2 = runGwh(['memory', 'write', '--stdin'], { ...ws, stdin: JSON.stringify(payload) });
      assert.equal(w2.status, 0, w2.stderr);

      const indexContent = fs.readFileSync(path.join(ws.cwd, '.harness', 'memory', 'MEMORY.md'), 'utf8');
      const matchingLines = indexContent
        .split(/\r?\n/)
        .filter((line) => line.includes('windows_ps51_rule'));
      assert.equal(
        matchingLines.length,
        1,
        `MEMORY.md pointer must have exactly 1 deduplicated line, got:\n${matchingLines.join('\n')}`,
      );

      const listRes = runGwh(['memory', 'list'], ws);
      assert.equal(listRes.status, 0, listRes.stderr);
      assert.match(listRes.stdout, /windows_ps51_rule/);

      const readRes = runGwh(['memory', 'read', 'windows_ps51_rule'], ws);
      assert.equal(readRes.status, 0, readRes.stderr);
      assert.match(readRes.stdout, /Windows PowerShell 5\.1/);

      const checkRes = runGwh(['memory', 'check'], ws);
      assert.equal(checkRes.status, 0, checkRes.stderr);

      const rmRes = runGwh(['memory', 'remove', 'windows_ps51_rule'], ws);
      assert.equal(rmRes.status, 0, rmRes.stderr);
    } finally {
      ws.cleanup();
    }
  });

  it('wm (Working Memory V2) and handoff (9-section resume pack)', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      fs.writeFileSync(path.join(ws.cwd, 'app.ts'), 'export const v = 1;\n', 'utf8');

      // Working memory init + update + show + list
      assert.equal(runGwh(['wm', 'init', 'auth-refactor'], ws).status, 0);
      assert.equal(
        runGwh(['wm', 'update', 'auth-refactor', '--file', 'spec', '--stdin'], {
          ...ws,
          stdin: '# Current Truth\nUse PKCE flow.\n',
        }).status,
        0,
      );
      assert.equal(
        runGwh(['wm', 'update', 'auth-refactor', '--file', 'evidence', '--append', '--stdin'], {
          ...ws,
          stdin: '- Tried implicit grant; rejected due to security.\n',
        }).status,
        0,
      );

      const wmShow = runGwh(['wm', 'show', 'auth-refactor'], ws);
      assert.equal(wmShow.status, 0, wmShow.stderr);
      assert.match(wmShow.stdout, /Use PKCE flow/);
      assert.match(wmShow.stdout, /implicit grant/);

      const wmList = runGwh(['wm', 'list'], ws);
      assert.equal(wmList.status, 0, wmList.stderr);
      assert.match(wmList.stdout, /auth-refactor/);

      // Handoff creates .harness/state/handoff-*.md and prints structured 9-section template
      const hoRes = runGwh(['handoff'], ws);
      assert.equal(hoRes.status, 0, hoRes.stderr);
      assert.match(hoRes.stdout, /auth-refactor/);
      assert.match(hoRes.stdout, /app\.ts/);

      const stateDir = path.join(ws.cwd, '.harness', 'state');
      const handoffFiles = fs.readdirSync(stateDir).filter((f) => f.startsWith('handoff-') && f.endsWith('.md'));
      assert.ok(handoffFiles.length >= 1, 'handoff must save handoff-*.md into .harness/state/');
    } finally {
      ws.cleanup();
    }
  });
});
