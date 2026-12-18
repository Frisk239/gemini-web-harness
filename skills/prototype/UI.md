# UI Prototype

Generate **3 (up to 5) structurally different UI variants** on a single route, switchable via a `?variant=` URL parameter and a floating bottom switcher bar. Users flip through options in the real app context, pick a winner (or combine pieces), and discard the rest.

If the question is about state transitions or business logic, use [LOGIC.md](./LOGIC.md) instead.

## Choose Sub-Shape (Strongly Prefer A)

- **Sub-shape A — Inside an existing page (default)**: Keep the existing route, header, navigation, auth, and data loading intact; swap only the rendered view via `?variant=A|B|C`. Real surrounding density exposes layout flaws that an isolated blank page hides.
- **Sub-shape B — New throwaway route (last resort)**: Only when no plausible host page exists. Follow the repo's existing routing convention and include `prototype` in the route/filename.

## Process

1. **State the one-line plan** at the top of the host file (e.g., *"Three structurally distinct variants of `/settings`, switchable via `?variant=`."*). Default to **3 variants** (never more than 5).
2. **Build structurally different variants** (`VariantA`, `VariantB`, `VariantC`) using the repo's actual styling/component stack. Vary **layout, information hierarchy, and primary interaction** — never three clones differing only in colors or copy.
3. **Wire behind a `?variant=` switcher** keeping real data loading above the switcher and stubbing any destructive mutations.
4. **Add a floating bottom switcher bar**:
   - Fixed bottom-center high-contrast pill showing `<` (previous), current key + descriptive label (e.g., `B (Sidebar layout)`), and `>` (next, wrapping around).
   - Updates the `?variant=` URL param via the framework router so links are shareable and reload-safe.
   - Supports `ArrowLeft` / `ArrowRight` keyboard cycling (ignoring events when focus is inside `<input>`, `<textarea>`, or `[contenteditable]`).
   - Strictly disabled in production builds (`NODE_ENV !== 'production'` or equivalent guard).
5. **Hand over the local URL & variant keys** for user review.
6. **Fold winner & clean up**: Rewrite the chosen design properly into production code; remove losing variants and the switcher from main, archiving the full multi-variant prototype on a throwaway branch as primary reference.

## Anti-Patterns
- Variants differing only in color palette or micro-copy
- Sharing a rigid `<Layout>` across variants that prevents real structural exploration
- Wiring prototype buttons to real backend mutations
- Shipping prototype code or the floating switcher directly to production without proper tests/error handling
