---
name: finishing-a-development-branch
description: Use when implementation is complete, all tests pass, and you need to integrate, open a PR, keep, or safely discard a development branch or worktree.
descriptions:
  zh-Hans: 当功能实现完成且全部测试通过、需要决定合并分支、推送提 PR、保留分支或安全清理工作区与 worktree 时使用。
---

# Finishing a Development Branch

Guide final branch integration with strict test verification, environment detection, concise structured choices, and safe cleanup.

**Core flow**: Verify tests -> Detect git workspace state -> Determine base branch -> Present exact options -> Execute chosen path -> Safe cleanup.

## Step 1: Verify Tests (Mandatory Gate)

Before presenting any options, run the full verification suite via `gwh verify` or `gwh checks` (follow `gwh skills inspect verification-before-completion`).

If any test fails, **STOP immediately**, show the failures, and do not offer merge/PR options until green.

## Step 2: Detect Workspace State (PowerShell 5.1)

Run via `gwh run`:
```powershell
$gitDir = (Resolve-Path (git rev-parse --git-dir)).Path
$gitCommon = (Resolve-Path (git rev-parse --git-common-dir)).Path
$branch = git branch --show-current
$topLevel = git rev-parse --show-toplevel
Write-Output "IS_WORKTREE=$($gitDir -ne $gitCommon); BRANCH=$branch; TOP=$topLevel"
```

| State | Menu | Cleanup Scope |
| :--- | :--- | :--- |
| Normal repo (`IS_WORKTREE=False`) | Standard 4 options | No worktree to remove |
| Linked worktree + named branch | Standard 4 options | Provenance-checked cleanup (Step 6) |
| Linked worktree + detached HEAD (`BRANCH` empty) | Reduced 3 options (no local merge) | Do not remove externally managed worktree |

## Step 3: Determine Base Branch

```powershell
$base = $null
git rev-parse --verify main 2>$null; if ($LASTEXITCODE -eq 0) { $base = 'main' }
if (-not $base) { git rev-parse --verify master 2>$null; if ($LASTEXITCODE -eq 0) { $base = 'master' } }
Write-Output "BASE=$base"
```
Confirm the base branch with the user if uncertain.

## Step 4: Present Exact Options

**Normal repo or named-branch worktree** (keep concise, no extra prose):
```text
Implementation complete and verified. What would you like to do?

1. Merge back to <base-branch> locally
2. Push and create a Pull Request
3. Keep the branch as-is (I'll handle it later)
4. Discard this work

Which option?
```

**Detached HEAD**:
```text
Implementation complete on detached HEAD. What would you like to do?

1. Push as a new branch and create a Pull Request
2. Keep as-is (I'll handle it later)
3. Discard this work

Which option?
```

## Step 5: Execute Chosen Option

### Option 1: Merge Locally
Run in PowerShell 5.1 via `gwh run`:
```powershell
$mainRoot = git -C (Join-Path (git rev-parse --git-common-dir) "..") rev-parse --show-toplevel
Set-Location $mainRoot
git checkout <base-branch>; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git pull; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git merge <feature-branch>; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
Re-run the test suite / `gwh verify` on the merged result. Only after merge AND tests pass: run Step 6 cleanup, then delete the merged branch (`git branch -d <feature-branch>`).

### Option 2: Push and Create Pull Request
Load `gwh skills inspect pr` to draft the PR body, then push and create via PowerShell 5.1 (writing body to a temp file with `@'...'@` — never POSIX heredocs):
```powershell
git push -u origin <feature-branch>; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$bodyFile = Join-Path $env:TEMP "gwh-pr-body.md"
@'
## Summary
- <change summary>

## Verification
- <exact command and result>
'@ | Set-Content -Path $bodyFile -Encoding UTF8
gh pr create --title "<title>" --body-file $bodyFile
Remove-Item $bodyFile -ErrorAction SilentlyContinue
```
**Do NOT remove the worktree** — the user needs it to iterate on PR feedback.

### Option 3: Keep As-Is
Report the branch name and path. Do not delete the branch or worktree.

### Option 4: Discard Work
**Require explicit typed confirmation first**:
```text
This will permanently delete:
- Branch: <feature-branch>
- Commits: <git log <base>..HEAD --oneline>
- Worktree (if owned): <path>

Type 'discard' to confirm.
```
Only after receiving exact `'discard'`: switch to `$mainRoot`, run Step 6 worktree cleanup if owned, then force-delete the branch (`git branch -D <feature-branch>`).

## Step 6: Safe Worktree Cleanup (Options 1 & 4 Only)

Only remove a linked worktree when:
1. `IS_WORKTREE=True`, AND
2. Its path is clearly under a repo-local worktree folder (`.worktrees\` or `worktrees\`). Never delete an externally managed or harness-owned workspace.
3. Always `Set-Location $mainRoot` **before** running `git worktree remove "<worktreePath>"` followed by `git worktree prune`.

## Red Flags — Never Do These
- Proceed with failing or stale tests
- Force-push without explicit user request
- Delete a branch before removing a worktree that checks it out
- Run `git worktree remove` while CWD is inside that worktree
- Discard commits without explicit `'discard'` confirmation
