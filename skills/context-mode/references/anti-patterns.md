# Context Mode Anti-Patterns (`gwh`)

Avoid these pitfalls when managing large outputs in Gemini Web **Task Mode**.

## 1. Indexing Tiny Files (< 20 Lines)
If a file or output fits in under 20 lines (`git status`, `package.json` scripts, a small config), read it with `gwh read` or `gwh run` directly. Indexing tiny files into `gwh ctx` adds unnecessary steps.

## 2. Loading Multi-Thousand-Line Files into Context Just to Count or Filter
Reading a 10,000-line log or `package-lock.json` via `gwh read` dumps tens of thousands of tokens into context for a 5-line answer.
- Instead: run `gwh ctx index <file> --source <tag>` + `gwh ctx search`, or run a short `node`/`python` script via `gwh run` that prints only the answer.

## 3. Truncating Upstream Before Capture
Piping a failing test run through `Select-Object -First 20` hides the actual failure at the bottom and loses everything else.
- Instead: run the full command through `gwh run` (which automatically keeps head 5KB + tail 5KB on failure, or spills full output to `.harness/state/artifacts/` on success), then inspect with `gwh artifact read` or `gwh ctx index` + `gwh ctx search`.

## 4. Silent Analysis Scripts
Scripts that compute values without `console.log` / `print` return `(completed with no output)`. Always print structured counts, file paths, line numbers, and concrete examples.

## 5. Printing Unserialized Objects in JS
`console.log(obj)` can collapse nested fields into `[Object]`. Always use `console.log(JSON.stringify(summary, null, 2))` or formatted lines.

## 6. Fighting PowerShell 5.1 Quoting on Multi-Line Scripts
Deeply nested quotes in `powershell -Command` break easily. For scripts longer than 2 lines, write `.harness/tmp/analyze.mjs` or `.harness/tmp/analyze.py` with `gwh write` and run it with `gwh run "node .harness/tmp/analyze.mjs"` (or `python`).

## 7. Expecting `gwh ctx stats` to Clear Data
`gwh ctx stats` is strictly read-only. Use `gwh ctx purge --confirm` when you want to wipe `.harness/state/kb.sqlite`.
