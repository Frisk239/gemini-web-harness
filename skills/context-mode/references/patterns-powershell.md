# Windows PowerShell 5.1 Patterns for `gwh run`

All commands below are safe for Windows PowerShell 5.1 inside `gwh run "..."`. Never use bash operators or POSIX utilities.

## Build / Typecheck Capture + FTS5 Indexing

```powershell
# Run full command; gwh run keeps head 5KB + tail 5KB on failure and spills >30KB on success
gwh run "npm run typecheck"
gwh run "npm run build"
```

If a build or test produces a large spilled artifact, index and query it instead of reading thousands of lines:
```powershell
gwh ctx index ".harness/state/artifacts/<id>.txt" --source "build"
gwh ctx search "error TS" "Cannot find module" --source "build"
```

## Concurrent Verification (`gwh checks`)

Run independent checks in one call with compact pass summaries and full error tails:
```powershell
gwh checks --cmd "typecheck=npm run typecheck" --cmd "test=npm test"
```

## Git History & Hotspot Summary

```powershell
gwh run "git log --since='30 days ago' --oneline -n 30"
gwh run "git diff --stat main...HEAD"
gwh run "git shortlog -sn --since='30 days ago'"
```

## Workspace Size & Large Files Check

```powershell
gwh run "Get-ChildItem -Recurse -File -ErrorAction SilentlyContinue | Where-Object { `$_.FullName -notmatch '\\(\.git|node_modules|dist)\\' } | Sort-Object Length -Descending | Select-Object -First 20 @{N='KB';E={[math]::Round(`$_.Length/1KB,1)}}, FullName | Format-Table -AutoSize"
```
