# Android E2E regression suite (Molva)

Base: `fe9d6a89dcd8dbf4e0231879502ce20cdecbe27b` (main, 2026-12-18).
Governance: `pastukhov/tbd-semver-governance` at `2196767d58cf6879bfba630d6b08b494373bd451`.
Task branch: `android-e2e`; commit: `test(android): add native regression coverage for Molva findings`.

## Run locally

Use a disposable, freshly booted en-US Android API 35 Google APIs x86_64 emulator (Pixel 7 Pro), Node 20, Java 17+, Android SDK, Python 3, curl, Maestro 2.12.1. **Every flow clears app data. Never use your personal device.** No real provider credentials. The fixture binds to host loopback only; emulator reaches it via `10.0.2.2:8765/v1`. The runner disables Wi-Fi so airplane mode exercises cellular loss. A real network outage that fails to queue or replay is a test failure, not a skipped assertion. No real model requests; the prompt catalogue and update checker may still make their normal background requests.

```sh
npm ci
npm run check:required
npx expo prebuild --platform android --non-interactive --clean
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=x86_64)
MAESTRO_VERSION=2.12.1 bash -c 'curl -fsSL https://get.maestro.mobile.dev | bash'
export PATH="$HOME/.maestro/bin:$PATH"
npm run test:android-e2e:mock
npm run test:android-e2e
# one scenario
bash scripts/android-e2e/run.sh .maestro/flows/06-native-scroll.yaml
```

`APK_PATH`, `E2E_OUT`, `E2E_PORT` can be overridden. Default diagnostics go to `android-e2e-results/`; do not commit generated output. Each flow gets a new mock process and request log, and `launchApp: clearState: true`. `verify.py` checks exact per-prompt request counts, model and route, rejects leaked queue markers and validates replay context. Host-controlled gates release delayed image, stop, replay, scroll and disconnect fixtures. No broad retries or soft-fail CI; the runner exits nonzero for failed Maestro or server assertions. A 3-second observation after each test is bounded, not proof that future duplicate retries can never occur. CI has a 90-minute job timeout and stores JUnit, debug logs/screenshots on failure, mock logs, request ledger and logcat. The workflow never publishes APKs, tags, or releases.

## Traceability

Round 1 (README backtest): no confirmed predictions; no invented regression scenarios. Round 2 (`iishnitsa-round2.md`): empty assistant bubble and stale model selection. Round 3 (`iishnitsa-round3.md`): 17 scenarios/13 grouped families, fixed in #220–223. Round 4 (`iishnitsa-round4.md`): 13 confirmed defects, fixed in #225–228. H identifiers are local to each round. #224 is release automation, not Android UX.

| Flow | Evidence | Assertion / boundary |
| --- | --- | --- |
| 01 draft undo | R3 H08/H15, R4 H18, #223/#228 | A/B drafts, restored draft and messages; multiple chats |
| 02 offline delete | R3 H09, #220 | no dispatch of withdrawn question; positive control online |
| 03 offline context | R3 H01, R4 H04/H14, #220/#225 | two requests in order, prior reply in context, no queue notice after relaunch |
| 04 stop | R4 H03, #227; related stopped response | native Stop, visible stopped state, late reply rejected; does not yet verify OS clipboard |
| 05 partial disconnect | R4 H13, #227 | partial text visible before truncated chunked stream, remains after restart; no resend |
| 06 native scroll | R3 H03, #223 | initial long stream, real swipe up, release final chunk, earlier question remains visible |
| 07 delayed image | R3 H12, #223 | delayed image result text belongs to A; revised_prompt is a routing proxy, image pixels not asserted |
| 08 provider roundtrip | R3 H07, #222 | Custom URL restored and actual local request succeeds |
| 09 invalid MCP import | R3 H02, #222 | native Alert error and existing server preserved |
| 10 replay switch | R4 H02/H17, #226 | B remains sendable while A waits, A receives only its own reply |
| 11 empty reply | R2 | next turn works after contentless completion; not a screenshot-level proof of no empty bubble |
| 12 history pairing | R3 H06/H11, #221 | no regenerate action on orphan assistant reply |
| 13 replay 401 | R4 H10, #225 | exactly one unauthorized dispatch, chat remains usable |
| 14 attachment draft | R3 H04, #223 | seed real PNG via addMedia, use Android picker, remove-image control scoped to A |
| 15 model persistence | R2 | selected model survives relaunch, request uses restored selectable model |

## Remaining coverage / first native run

- Calibrate native accessibility hierarchy (especially settings fields with matching visible labels, Android system Photo Picker, Markdown bubble text, toast). Tests use existing labels (`Open menu`, `Message input`, `Send message`, `Attach image`, `Remove image`, `Test API connection`, dynamic model label), visible text or system picker IDs. No new production test hooks.
- R3 H05/H10/H14 single-chat undo, midnight day labels, title updates: retain existing Jest tests; add explicit native flows after validating date/time control and toast over the modal. R3 H13/H16/H17: decimal comma/point and stale connection status need native IME and delayed `/models` coverage. R4 H01 memory policy, H06 image-only replay, H09 invalid configuration before regeneration, H12 malformed storage, H15 prompt scope need dedicated fixtures or instrumentation. R4 H03 actual OS clipboard remains manual/instrumented. The present mock does not claim to validate MCP tool execution, memory internals, pixel rendering or delayed picker results across navigation.
- Native fetch may buffer SSE on Android. If partial-disconnect/scroll cannot observe chunks before release, treat as a real transport/coverage blocker; inspect logcat and the accessibility tree rather than adding sleeps or converting to successful non-streaming response.
- First run all flows on a disposable emulator, inspect screenshots, correct selectors only against real hierarchy, then repeat suite three times. Enable `Android E2E / android-e2e` as a required check after the job is known to work. Existing required checks, release flow and branch protection are unchanged. Use governance script dry-run to review required checks before any approved mutation; never change branch protection without authorization.

## Verification evidence (local authoring environment)

- GitHub PR Checks on base SHA: https://github.com/pastukhov/iishnitsa/actions/runs/50299580451 — success.
- GitHub Build APK on same SHA: https://github.com/pastukhov/iishnitsa/actions/runs/50299580380 — success.
- Seven Python mock contract tests passed (including negative ledger cases and PNG CRCs). YAML documents parsed and subflow/script/media paths verified; `bash -n` and `node --check` passed. These checks do not validate Maestro semantics or native behavior.
- The initial authoring sandbox had no Android SDK, Maestro CLI, or KVM. Native execution is intentionally deferred to the Android E2E workflow; successful contract and static checks alone do not prove native behavior.
