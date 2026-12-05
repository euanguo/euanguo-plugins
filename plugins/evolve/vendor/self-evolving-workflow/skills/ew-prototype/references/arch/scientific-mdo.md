# Scientific Computing & MDO Engineering Architecture Guide

Specialized selection and verification guide for Multidisciplinary Design Optimization (MDO), numerical solvers, simulation pipelines, and engineering data platforms.

## 1. Core Architectural Topology Choices

| Component | Preferred Option | When & Why |
| --- | --- | --- |
| **Solver & Workflow Orchestration** | Explicit Typed **DAG / Coupled Driver Graph** (e.g., OpenMDAO / custom topological scheduler) | Separates discipline physics (`Aero`, `Struct`, `Propulsion`) from convergence drivers (`Newton/Gauss-Seidel/Gradient`), enabling sensitivity derivatives and clean parallel branch scheduling |
| **Compute Kernel vs Control Plane** | **Python/TypeScript Control + Rust/C++ Native Core** (`PyO3` / `pybind11` / `N-API` / isolated worker binary) | Keeps interactive workflow authoring, UI, and plotting agile while avoiding GIL/GC pauses inside tight numerical loops |
| **Scientific Data Persistence** | **Hybrid Store**: `HDF5 / Zarr / Parquet / Arrow` (dense tensors/meshes) + `SQLite / PostgreSQL` (run catalog, parameters, status) | Storing multi-GB arrays in relational BLOBs cripples queries; keeping metadata relational enables instant experiment filtering, lineage, and diffing |
| **Multi-Process Communication** | **File/Memory-Mapped Shared Arena or Arrow IPC** (control signals via lightweight JSON/gRPC) | Eliminates serialization bottleneck when passing large meshes, CFD fields, or time-series trajectories between solver worker and visualizer |

## 2. MDO-Specific Invariants & Anti-Patterns

- **Reproducibility First**: Every simulation Run MUST pin inputs, solver tolerances, random seeds, binary/script hash, and unit conversions (`SI` internal canonical units with UI display-unit adapters only at edges).
- **Plugin / Discipline Contract**: Wrap every discipline/solver behind a narrow port (`initialize(config) -> setup() -> compute(inputs) -> teardown()`) with declarative schema validation BEFORE submitting long compute jobs.
- **Checkpoint & Partial-Result Streaming**: Decouple optimization iteration persistence from process lifetime so crash recovery resumes at iteration `N` rather than restarting a 6-hour run.
- **Anti-Pattern Warning**: Never mix UI state mutations directly inside numerical callbacks or execute untrusted user Python formulas without process/namespace sandboxing.

## 3. Mandatory Verification Spikes Before Architecture Lock

1. **FFI / Zero-Copy Throughput Spike**: Measure allocation + copy overhead passing a representative domain matrix/mesh between host orchestrator and native solver kernel.
2. **Convergence & Cancellation Spike**: Verify a hanging/diverging native C++/Fortran/Python solver terminates cleanly within target timeout without leaking child processes or corrupting checkpoint files.
3. **Evaluation Command**:
   ```bash
   node <proto-base>/scripts/stack-eval.mjs compare --domain scientific --weights "performance=35,ecosystem=25,developer_experience=20,enterprise_readiness=20" --use-case scientific
   ```
