# Deepening

How to consolidate a cluster of shallow modules safely according to its dependency category. Uses the vocabulary from [SKILL.md](./SKILL.md): **module**, **interface**, **seam**, **adapter**.

## Dependency Categories

Classify every dependency of the candidate cluster before deepening; the category dictates how tests cross the seam:

### 1. In-Process
Pure computation, in-memory data structures, no I/O. Always deepenable: merge the shallow helpers behind one clean interface and test directly. No adapter needed.

### 2. Local-Substitutable
Dependencies with fast local stand-ins (in-memory SQLite, isolated temp workspace under `$env:TEMP`, local fake clock). Deepenable whenever the stand-in exists; keep the seam internal rather than leaking a port into the external interface.

### 3. Remote but Owned (Ports & Adapters)
Your own services across a process or network boundary. Define a typed **port** (interface) at the seam. The deep module owns domain logic; transport is injected as an **adapter** (production HTTP/IPC adapter + in-memory test adapter).

### 4. True External (Boundary Fake / Mock)
Third-party services you do not control (Stripe, external LLM APIs, email providers). Inject a minimal typed port; supply a boundary fake in tests.

## Seam Discipline

- **One adapter = hypothetical seam; two adapters = real seam**: Only introduce a port when at least two adapters exist (typically production + test).
- **Keep internal seams private**: A deep module may use internal seams internally without exposing them on its public interface.

## Testing Strategy: Replace, Do Not Layer

- Once tests cover the deepened module's public **interface**, delete redundant unit tests that only tested the dissolved shallow wrappers.
- Assert observable outcomes through the interface, never private state.
- Good interface tests survive internal refactors unchanged; if an internal rewrite breaks a test without changing behavior, that test was peeking past the seam.
