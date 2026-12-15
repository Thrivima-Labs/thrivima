# Contributing to Thrivima

Thank you for helping. Bug reports, fixes, features, documentation and tests are all welcome. This page says how to get set up, what every change must pass, and the few rules that keep the project healthy.

## Before you start

- **Small fixes** (a bug, a typo, a missing test): open a pull request directly.
- **Larger changes** (a new feature, a new dependency, a change to the document format or the server protocol): open an issue or a discussion first, so we can agree on the approach before you spend the time.
- **Security problems:** do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Setting up

The [README](README.md#building-from-source) lists what to install and how to run the app in local mode (browser only) and server mode. In short:

```sh
pnpm install
node tools/build-wasm.mjs
pnpm dev                                  # http://localhost:5173
cargo run -p gc-server -- --db gc.db      # the server, on :8080
```

## Checks every change must pass

CI runs these on every pull request; run the ones your change touches before you push.

| What | Command |
|---|---|
| Rust tests | `cargo test --workspace` |
| Rust formatting | `cargo fmt --all --check` |
| Rust lint (must report 0 warnings) | `cargo clippy --workspace --all-targets -- -D warnings` |
| WebAssembly build and size budgets | `node tools/build-wasm.mjs` |
| Web typecheck | `cd apps/web && npx tsc --noEmit -p .` |
| Web tests | `cd apps/web && npx vitest run` |
| OpenSCAD oracle (needs `openscad` on the PATH) | `cd packages/geometry && npx vitest run` |
| First-load and lazy bundle budgets (after `vite build`) | `node tools/check-bundle.mjs` |
| UI rules, contrast | `node tools/check-ui.mjs`, `node tools/check-contrast.mjs` |
| Desktop gateway security | `cd desktop && npm ci --ignore-scripts && node --test test/security.test.mjs` |
| End-to-end suites | start the dev server (and gc-server for the server suites), then `node apps/web/e2e/<suite>.mjs <url> <out-dir>` |

## Rules

### OpenSCAD: clean room

OpenSCAD is licensed under the GPL, and Thrivima's interpreter (`crates/gc-scad`) is an independent implementation.

- **Never copy OpenSCAD's source code or its test files**, and do not read its source to work out how something behaves.
- When behaviour is unclear, **run the `openscad` program** and compare its output. It is used only as an external test oracle.
- A change to `gc-scad` or `packages/geometry/src/csg.ts` must keep the oracle within 0.1% of volume and 0.01 mm of bounding box. To lock in a fixed bug, add a `.scad` file to `testdata/scad/`.

### Licences of what you add

The code is Apache-2.0, so everything it ships must be compatible with that.

- **No GPL or AGPL dependencies**, anywhere.
- **LGPL only when dynamically linked, and never in the browser.** Open CASCADE (OCCT) is LGPL: it stays server- and desktop-side. `gc-wasm` and `gc-wasm-drawing` must never depend on `gc-occt` or `gc-features`.
- Third-party artwork, icons or fonts need a compatible licence and a line in [NOTICE](NOTICE).
- `tools/check-ui.mjs` checks the licences of browser packages.

### Every edit is an operation

Document changes go through `gc_core::ops::Op`, and `apply` must return an exact inverse: that is what undo, history, branches and merges rely on. The `apply_and_inverse_roundtrip` test pattern covers it.

### Code style

- **Rust:** no `unsafe`. The one exception is the generated `cxx::bridge` module in `crates/gc-occt/src/ffi.rs`. Use `thiserror` for error enums.
- **TypeScript:** `strict`.
- **Comments** explain *why*, not *what*.
- **The product's name is Thrivima** in everything people see: UI text, page titles, help, error messages and emails. The code keeps the name GraphiCAD in crates, packages, identifiers, `GC_*` environment variables, `graphicad.*` storage keys and file formats.

### Performance budgets

- Sketch dragging stays under 8 ms for typical sketches (`gc-sketch` has a performance test).
- Rebuilds run in a worker and are never awaited on the UI thread.
- The first load stays under 3 MiB gzipped, and the lazy and WebAssembly budgets in `tools/check-bundle.mjs` and `tools/build-wasm.mjs` hold. If your change needs more, say so in the pull request: raising a budget is a decision, recorded next to the number.

## Commits and pull requests

- **Sign off every commit** with `git commit -s`. This adds a `Signed-off-by: Your Name <you@example.com>` line, which certifies the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change, or otherwise have the right to submit it under the project's licence. Pull requests without it cannot be merged.
- Keep a pull request to one change, with tests for what it fixes or adds.
- Say what you changed and why, and how you tested it. Screenshots help for UI changes.
- If an AI tool wrote part of your change, you are still its author: review it, test it, and sign it off only if you can stand behind it.

## Licence of contributions

By contributing, you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), as section 5 of that licence describes. The Thrivima name and logo are covered separately by [LICENSE-BRAND](LICENSE-BRAND).
