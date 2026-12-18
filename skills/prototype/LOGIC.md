# Logic Prototype

Build a **single self-contained HTML file** (zero framework, zero bundler, zero server) that lets anyone — developer, PM, or domain expert — drive a state model by clicking buttons and seeing state update immediately.

If the question is about visual layout rather than behavior/state, use [UI.md](./UI.md) instead.

## Process

### 1. State the Question Visibly
Put a short plain-language paragraph at the top of the page stating the exact state model and design question being tested.

### 2. Keep the Logic in One Pure, Liftable Module
Place the domain logic inside a single `<script>` block structured as a pure, DOM-free module that can later be lifted into production code:
- **Pure reducer**: `(state, action) => state` for discrete event streams
- **Explicit state machine**: when legal vs. illegal transitions are the question
- **Pure transform functions**: for stateless data-shape exploration
- **Small stateful class/module**: when encapsulated internal state is the point

Keep the page as a thin shell calling into the module — never let DOM or button handlers leak into the logic block.

### 3. Build the Shareable Single-File HTML Demo
Write via `gwh write` (e.g., `.harness/state/artifacts/prototype-<slug>.html`) and verify on disk via `gwh stat`. Use **domain language** from `GLOSSARY.md`, never internal variable jargon.

Include four clear sections top-to-bottom:
1. **Title & one-line question**
2. **Current state panel**: readable labeled fields (not a raw JSON dump), highlighting what just changed after each click
3. **Free-play action buttons**: one button per domain action so reviewers can poke in any order
4. **Guided scenario walkthroughs**: tabs covering the happy path, a subtle edge case, and an intentionally illegal transition (each tab resets to a known initial state and steps through real clickable buttons)

Keep visual design clean and restrained (crisp typography, generous spacing, one accent color, no distracting animations).

### 4. Hand Over & Capture
Give the user the absolute file path (or open with `gwh run "Start-Process '<path>'"`). Iterate quickly when they discover *"wait, that shouldn't be allowed"*. Once answered, lift the validated pure logic into real code (with TDD via `gwh skills inspect tdd`) and archive the HTML shell on a throwaway branch rather than shipping it to main.

## Anti-Patterns
- Adding unit tests to the prototype
- Wiring to a real database or backend API
- Mixing DOM manipulation into the pure logic module
- Pulling in React/Vite/build tooling when a single double-clickable HTML file suffices
