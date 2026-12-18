# TypeScript + Node.js 24 Zero-Dependency Single-File CLI

We will write the harness CLI in TypeScript and bundle it into a zero-dependency single-file ESM executable targeting Node.js 24+. The host environment already ships Node v24.14.1 (with built-in `node:sqlite` FTS5) and `rg` 15.2.0, whereas no Rust toolchain is installed, and both `reference/ZCode` and `agy-fast` are implemented in TypeScript—enabling high-fidelity porting of complex edit matchers, patch verification, encoding handling, and skill scanners with fast iteration.

## Considered Options
- **Rust single-binary `.exe`**: Fastest cold start (~5ms) and zero runtime dependency, but requires installing Rustup + MSVC and rewriting thousands of lines of battle-tested ZCode TypeScript logic from scratch, plus cross-compilation for non-Windows targets.
- **Python 3.12 stdlib CLI**: Preinstalled on host, but user prefers Node/TS over Python for the core engine; Python remains available on demand for Office/PDF/data skills (`docx`, `xlsx`, `pypdf`, `fitz`).
