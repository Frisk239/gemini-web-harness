import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ACTIVATION_ZIP, makeTempWorkspace, readZipEntries, REPO_ROOT, runGwh } from './helpers.mjs';

describe('Skills / Workflows / Init / Boot / Install / Activation ZIP contracts', () => {
  it('skills: list, search (+required & select:), inspect (${GWH_SKILL_DIR} & Levenshtein), validate, import, export-zip', () => {
    const ws = makeTempWorkspace();
    try {
      // Seed a global skill and a workspace skill
      const globalSkillDir = path.join(ws.globalHome, 'skills', 'alpha-tool');
      fs.mkdirSync(globalSkillDir, { recursive: true });
      fs.writeFileSync(
        path.join(globalSkillDir, 'SKILL.md'),
        [
          '---',
          'name: alpha-tool',
          'description: Use when auditing alpha pipelines or testing skill loading.',
          '---',
          '# Alpha Tool',
          'Script dir is ${GWH_SKILL_DIR}/scripts',
        ].join('\n'),
        'utf8',
      );

      const wsSkillDir = path.join(ws.cwd, 'skills', 'beta-checker');
      fs.mkdirSync(wsSkillDir, { recursive: true });
      fs.writeFileSync(
        path.join(wsSkillDir, 'SKILL.md'),
        [
          '---',
          'name: beta-checker',
          'description: Use when checking beta release readiness and regression gates.',
          '---',
          '# Beta Checker',
          'Run `gwh verify` before release.',
        ].join('\n'),
        'utf8',
      );
      // Include a forbidden .ts file and an allowed reference .md file to test export-zip filtering
      fs.mkdirSync(path.join(wsSkillDir, 'references'), { recursive: true });
      fs.writeFileSync(path.join(wsSkillDir, 'references', 'guide.md'), '# Guide\n', 'utf8');
      fs.writeFileSync(path.join(wsSkillDir, 'forbidden.ts'), 'export const x = 1;\n', 'utf8');

      // list
      const listRes = runGwh(['skills', 'list'], ws);
      assert.equal(listRes.status, 0, listRes.stderr);
      assert.match(listRes.stdout, /alpha-tool/);
      assert.match(listRes.stdout, /beta-checker/);

      // search with +required and select:
      const searchReq = runGwh(['skills', 'search', '+beta release'], ws);
      assert.equal(searchReq.status, 0, searchReq.stderr);
      assert.match(searchReq.stdout, /beta-checker/);

      const searchSel = runGwh(['skills', 'search', 'select:alpha-tool'], ws);
      assert.equal(searchSel.status, 0, searchSel.stderr);
      assert.match(searchSel.stdout, /alpha-tool/);

      // inspect wraps in <skill_content> and expands ${GWH_SKILL_DIR}
      const inspRes = runGwh(['skills', 'inspect', 'alpha-tool'], ws);
      assert.equal(inspRes.status, 0, inspRes.stderr);
      assert.match(inspRes.stdout, /<skill_content\b[^>]*name="alpha-tool"[^>]*>/);
      assert.match(inspRes.stdout, /<\/skill_content>/);
      assert.doesNotMatch(inspRes.stdout, /\$\{GWH_SKILL_DIR\}/, '${GWH_SKILL_DIR} must be expanded');

      // inspect typo suggests close skill name
      const typoRes = runGwh(['skills', 'inspect', 'alpha-tol'], ws);
      assert.notEqual(typoRes.status, 0);
      assert.match(typoRes.stdout + typoRes.stderr, /alpha-tool/);

      // validate passes on clean skills, fails on Plan Mode / legacy MCP leakage
      const badSkillDir = path.join(ws.cwd, 'bad-skills', 'leaky-skill');
      fs.mkdirSync(badSkillDir, { recursive: true });
      fs.writeFileSync(
        path.join(badSkillDir, 'SKILL.md'),
        [
          '---',
          'name: leaky-skill',
          'description: Use when testing validator rejection.',
          '---',
          'Call EnterPlanMode and mcp_agy-fast_search with python3 script.py.',
        ].join('\n'),
        'utf8',
      );
      const valBad = runGwh(['skills', 'validate', path.join(ws.cwd, 'bad-skills')], ws);
      assert.notEqual(valBad.status, 0, 'validator must reject Plan Mode / legacy MCP leakage');

      // import rewrites legacy tool references into gwh equivalents
      const importSrc = path.join(ws.root, 'legacy-import');
      fs.mkdirSync(path.join(importSrc, 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(importSrc, 'SKILL.md'),
        [
          '---',
          'name: legacy-import',
          'description: Use when importing an older skill into gwh.',
          '---',
          'Run ctx_execute and python3 tool.py via mcp_agy-fast_grep.',
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(path.join(importSrc, 'references', 'note.md'), 'Keep intact\n', 'utf8');

      const impRes = runGwh(['skills', 'import', importSrc, '--to', 'workspace'], ws);
      assert.equal(impRes.status, 0, impRes.stderr);
      const importedMd = fs.readFileSync(path.join(ws.cwd, '.harness', 'skills', 'legacy-import', 'SKILL.md'), 'utf8');
      assert.doesNotMatch(importedMd, /mcp_agy-fast/);
      assert.doesNotMatch(importedMd, /ctx_execute/);
      assert.equal(
        fs.existsSync(path.join(ws.cwd, '.harness', 'skills', 'legacy-import', 'references', 'note.md')),
        true,
        'sibling references/ must be preserved on import',
      );

      // export-zip excludes forbidden .ts files and includes SKILL.md
      const zipOut = path.join(ws.cwd, 'beta.zip');
      const zipRes = runGwh(['skills', 'export-zip', 'beta-checker', '--out', zipOut], ws);
      assert.equal(zipRes.status, 0, zipRes.stderr);
      const entries = readZipEntries(zipOut);
      const names = entries.map((e) => e.name);
      assert.ok(names.some((n) => n.endsWith('SKILL.md')), 'ZIP must contain SKILL.md');
      assert.equal(
        names.some((n) => n.endsWith('.ts') || n.endsWith('.php') || n.includes('__pycache__')),
        false,
        `ZIP must exclude forbidden files, got: ${names.join(', ')}`,
      );
    } finally {
      ws.cleanup();
    }
  });

  it('workflows: list and render ($ARGUMENTS, $1, $2 without executing shell)', () => {
    const ws = makeTempWorkspace();
    try {
      const wfDir = path.join(ws.cwd, 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(
        path.join(wfDir, 'sample.md'),
        [
          '---',
          'name: sample',
          'description: Sample workflow',
          '---',
          '# Sample',
          'Full: $ARGUMENTS',
          'First: $1',
          'Second: $2',
        ].join('\n'),
        'utf8',
      );

      const listRes = runGwh(['workflows', 'list'], ws);
      assert.equal(listRes.status, 0, listRes.stderr);
      assert.match(listRes.stdout, /sample/);

      const renderRes = runGwh(['workflows', 'render', 'sample', '--args', 'alpha beta'], ws);
      assert.equal(renderRes.status, 0, renderRes.stderr);
      assert.match(renderRes.stdout, /Full: alpha beta/);
      assert.match(renderRes.stdout, /First: alpha/);
      assert.match(renderRes.stdout, /Second: beta/);
    } finally {
      ws.cleanup();
    }
  });

  it('init (Stealth Git default ADR-0004), --commit, --standalone, and boot <=8KB', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      // Seed global home templates/skills via install into isolated globalHome
      const shimDir = path.join(ws.root, 'shims');
      fs.mkdirSync(shimDir, { recursive: true });
      const instRes = runGwh(
        ['install', '--global-home', ws.globalHome, '--shim-dir', shimDir],
        { cwd: REPO_ROOT, globalHome: ws.globalHome },
      );
      assert.equal(instRes.status, 0, instRes.stderr);
      assert.equal(fs.existsSync(path.join(shimDir, 'gwh.cmd')), true, 'gwh.cmd shim created');
      assert.equal(fs.existsSync(path.join(shimDir, 'gwh.ps1')), true, 'gwh.ps1 shim created');

      // Verify gwh.cmd suppresses ExperimentalWarning
      const cmdShim = fs.readFileSync(path.join(shimDir, 'gwh.cmd'), 'utf8');
      assert.match(cmdShim, /--no-warnings=ExperimentalWarning/);

      // Run gwh init (stealth + self-contained default per ADR-0004 / ADR-0007) twice to verify idempotency
      assert.equal(runGwh(['init'], ws).status, 0);
      assert.equal(runGwh(['init'], ws).status, 0);

      assert.equal(fs.existsSync(path.join(ws.cwd, 'GEMINI.md')), true);
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'config.json')), true);
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'bin', 'gwh.mjs')), true, 'default init must be self-contained');
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'skills', 'using-harness', 'SKILL.md')), true, 'default init must copy skills');
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'workflows', 'debug.md')), true, 'default init must copy workflows');

      // git status --short MUST be completely empty!
      const gitStatus = spawnSync('git', ['status', '--short'], {
        cwd: ws.cwd,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(gitStatus.stdout.trim(), '', `stealth init must leave git status clean, got: ${gitStatus.stdout}`);

      // .git/info/exclude must contain GEMINI.md and .harness/ without duplicates
      const excludeText = fs.readFileSync(path.join(ws.cwd, '.git', 'info', 'exclude'), 'utf8');
      assert.equal((excludeText.match(/^GEMINI\.md$/gm) || []).length, 1);
      assert.equal((excludeText.match(/^\.harness\/$/gm) || []).length, 1);

      // boot output strictly <= 8000 chars and includes PowerShell 5.1 guard + skill catalog
      const bootRes = runGwh(['boot', '--budget', '8000'], ws);
      assert.equal(bootRes.status, 0, bootRes.stderr);
      assert.ok(bootRes.stdout.length <= 8000, `boot exceeded 8000 chars: ${bootRes.stdout.length}`);
      assert.match(bootRes.stdout, /PowerShell 5\.1/i);
      assert.match(bootRes.stdout, /using-harness/i);

      // --standalone backward-compat no-op still succeeds
      assert.equal(runGwh(['init', '--standalone'], ws).status, 0);
      assert.equal(fs.existsSync(path.join(ws.cwd, '.harness', 'bin', 'gwh.mjs')), true);
    } finally {
      ws.cleanup();
    }
  });

  it('init --commit writes .harness/state/ to .gitignore instead of stealth exclude', () => {
    const ws = makeTempWorkspace({ gitInit: true });
    try {
      const res = runGwh(['init', '--commit'], ws);
      assert.equal(res.status, 0, res.stderr);
      const gitignore = fs.readFileSync(path.join(ws.cwd, '.gitignore'), 'utf8');
      assert.match(gitignore, /\.harness\/state\//);
    } finally {
      ws.cleanup();
    }
  });

  it('dist/gwh-activation-skill.zip contains SKILL.md and zero forbidden files', () => {
    assert.equal(fs.existsSync(ACTIVATION_ZIP), true, 'dist/gwh-activation-skill.zip must exist');
    const entries = readZipEntries(ACTIVATION_ZIP);
    const names = entries.map((e) => e.name);
    assert.ok(names.some((n) => n === 'SKILL.md' || n.endsWith('/SKILL.md')), `SKILL.md missing in ZIP: ${names.join(', ')}`);
    assert.equal(
      names.some((n) => /\.(ts|tsx|php|py|exe|dll)$/i.test(n) || n.includes('__pycache__')),
      false,
      `Forbidden file in activation ZIP: ${names.join(', ')}`,
    );
    const skillEntry = entries.find((e) => nIsSkillMd(e.name));
    const skillText = skillEntry.content.toString('utf8');
    assert.match(skillText, /(?:gwh\.mjs["']?|\$g|gwh)\s+boot/i);
    assert.doesNotMatch(skillText, /EnterPlanMode|STRICTLY BANNED|takeover/i);
  });
});

function nIsSkillMd(name) {
  return name === 'SKILL.md' || name.endsWith('/SKILL.md');
}
