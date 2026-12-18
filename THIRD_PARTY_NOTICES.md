# Third-Party Notices

`gemini-web-harness` (`gwh`) incorporates adapted and ported algorithms, utilities, and conventions from the following open-source projects. Each component remains subject to its respective upstream license.

---

## 1. ZCode (`zai-org/ZCode`)

- **License**: Apache License, Version 2.0 (`Apache-2.0`)
- **Upstream**: https://github.com/zai-org/ZCode
- **Adapted / Ported Components**:
  - 8-stage conservative edit matcher cascade (`edit-matchers.ts`) and 2-phase all-or-nothing `ApplyPatch` engine (`patch-apply.ts`)
  - Read-file freshness state, token-cap adaptive partial view, binary/device pre-flight, and input normalization (`read.ts`, `read-text.ts`, `read-file-state.ts`, `bash-read-file-state.ts`)
  - Process-tree termination (`terminateProcessTree` / `process-tree.ts`), Windows execution encoding/UTF-8 environment handling (`outputEncoding.ts`), and background task stop guidance (`task-stop.ts`)
  - Flat YAML + block-scalar Markdown frontmatter parser (`markdown-frontmatter.ts`), weighted tool/skill search (`search.ts`), 9-section structured handoff prompt (`compact/prompt.ts`), bounded context packager (`scripts/architecture/context.mjs`), and target completion verification gates (`target.ts`)

```text
Licensed under the Apache License, Version 2.0 (the "License");
you may not use these files except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

---

## 2. MiniMax Code (`MiniMax-AI/minimax-code`)

- **License**: MIT License (`MIT`)
- **Copyright**: Copyright (c) 2026 MiniMax Code
- **Adapted / Ported Components**:
  - Programmatic Tool Calling (PTC) structured return shortener (`structured-return.ts`), return artifact spill (`return-spill.ts`), parallel/sequential subcall scheduler (`subcall-scheduler.ts`), and transactional session-store semantics
  - Typed machine completion checks (`done-checks.ts`), deterministic runtime-counted review tier (`review-tier.ts`), and bounded provenance-tagged verification evidence brief (`evidence-brief.ts`)
  - Local foreground/background command timing and soft-yield policy (`local-bash-timing.ts`)

```text
MIT License

Copyright (c) 2026 MiniMax Code

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 3. `agy-fast` (`INK-Q/agy-fast`)

- **License**: MIT License (`MIT`)
- **Adapted / Ported Components**:
  - UTF-8 water-fill output budgeting and zero-count-aware error line detection (`budget.ts`)
  - Multi-language brace/indent symbol extraction (`symbols.ts`) and signatures-only skeleton builder (`skeleton.ts`)
  - Definition-first 4-bucket `symbol` search, `--enclosing` expansion, 4-way `related` discovery (imports, reverse importers, matching tests, git co-change), subsequence `fuzzy` ranking, `read_slices`, and parallel `batch_search` (`smart-search.ts`, `intel.ts`)

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
