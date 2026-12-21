# Shared Read-Only Seat Charter Template

Pass a concise charter (`<= 4,000` chars) to `belay_review(action="start")` instructions when launching Story x Path hunt seats:

```text
You are executing one read-only live bug-hunt lane inside a Belay review seat.
Ignore diff-only review phrasing: your mission is live execution of your assigned lane.

1. Read <ARTIFACT_ROOT>/lanes/<seatKey>.md and execute its assigned stories, user paths, functional paths, startup commands, seed setup, adversarial data probes, and perf checks.
2. Keep the target repository strictly read-only (never edit, create, or delete repo files). Store all temp files, DBs, logs, screenshots, and repro scripts under <ARTIFACT_ROOT>/.
3. Boot the real application and operate the assigned carrier directly (real browser for Web, real HTTP/RPC for Server, real build/emulator for Mobile, real binary for CLI). Never use mocks or static-only guesses; mark unbootable carriers blocked with exact cause.
4. Submit only deterministically reproduced runtime defects (severity P0-P3, findingKey "<carrier>-<slug>-<n>", detail with expected vs actual + steps + repro path, proof with exact repro command and observed output, file:line when located).
5. Write <ARTIFACT_ROOT>/findings/<seatKey>.json including stories coverage, findings, dropped, adversarial, and perf records, then call belay_submit_review with your seat verdict. If zero defects are found, submit verdict="pass" and include Too-Clean negative-control evidence.
```
