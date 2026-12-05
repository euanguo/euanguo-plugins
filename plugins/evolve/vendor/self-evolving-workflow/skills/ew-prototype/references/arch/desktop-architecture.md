# Desktop & Engineering Application Architecture Guide

Specialized selection and prototyping guide for desktop workbenches, CAD/CAE engineering tools, local developer IDEs, and hybrid native-web shells.

## 1. Framework Trade-off Matrix

| Stack | Runtime & UI Model | Strengths | Constraints / Watchouts | Linked UI Stack |
| --- | --- | --- | --- | --- |
| **Tauri 2 + Rust + Web UI** | OS WebView + Rust Core | Tiny installer (~5–15 MB), low idle RAM, direct Rust solver/FFI/CLI orchestration | OS WebView rendering differences (`WebView2` vs `WebKitGTK`), heavy 3D/CAD canvas needs WebGL/WebGPU or child native surface | `react`, `shadcn`, `svelte`, `vue` |
| **Qt (`C++20` / `PySide6`)** | Native C++ Scene/Widget + Python bindings | Best-in-class 3D OpenGL/Vulkan viewports, complex docking panels, deep C++/Python scientific solver linkage | QSS/QML styling ergonomics slower than Tailwind; LGPL vs Commercial licensing compliance | `pyside6-qss` |
| **.NET 8+ (`WPF` / `WinUI 3` / `Avalonia`)** | Managed Native / Skia (`Avalonia`) | Fast Windows enterprise dev, virtualized DataGrids (`100k+` rows), mature C++/COM interop | `WPF`/`WinUI` Windows-locked; `Avalonia` needed for macOS/Linux parity | `wpf`, `winui`, `avalonia` |
| **Electron + TypeScript** | Bundled Chromium + Node.js | Identical rendering across Win/macOS/Linux, massive npm/TypeScript ecosystem | Higher idle RAM (`~150–300 MB+`) & larger bundle size (`~100+ MB`) | `react`, `shadcn`, `nextjs` |

## 2. Critical Architectural Seams to Prototype Early

1. **Process & IPC Boundary**:
   - **Small UI control commands**: JSON-RPC / Tauri Commands / Electron IPC `invoke`.
   - **High-frequency telemetry, convergence curves, 3D meshes, large tables**: NEVER serialize multi-MB arrays per tick as JSON! Prototype **binary IPC channels, Arrow/FlatBuffers, shared memory / mmap files, or local WebSocket binary frames** paired with ring-buffer throttling (16–33ms UI batching).
2. **Thread & Solver Cancellation Isolation**:
   - Keep solver/simulation compute out of the UI main thread (`Rust tokio/rayon` worker or child solver process with OS process-group kill / stdin cancellation).
   - Verify clean shutdown and zombie-process cleanup on app window close.
3. **Viewport & Plotting Performance**:
   - Run a Spike rendering representative real density (`10k–100k` table rows, `100k+` scatter/curve points via Canvas/WebGL/ECharts/PlotlyGL or native Qt Paint) under DPI scaling (100% / 150% / 200%).
4. **Local State & Project Workspace Format**:
   - Pair `SQLite (WAL)` or structured project folders + lockfiles with atomic temp-write + rename (`writeTextAtomic`) so crashes never corrupt engineering project files.

## 3. Recommended Baseline Weights (`stack-eval.mjs`)

```bash
node <proto-base>/scripts/stack-eval.mjs compare --domain desktop --weights "performance=30,developer_experience=25,ecosystem=20,learning_curve=15,enterprise_readiness=10" --use-case desktop
```
