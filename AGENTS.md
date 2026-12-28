# Repository Guidelines

## Project Structure & Module Organization

- `client/` contains the Expo/React Native app (entry: `client/App.tsx`).
- `assets/` stores static app assets; `dist/` is a build output.
- Root config files include `app.json`, `eas.json`, and `tsconfig*.json`.

## Build, Test, and Development Commands

- `npm run expo:dev`: start the Expo dev server for the mobile client in local Replit-style env.
- `npm run expo:static:build`: build the static Expo bundle (uses `scripts/build.js`).
- `npm run sync:prompts`: sync and generate the prompt catalog from awesome-ai-prompts.
- `npm install eas-cli`: install EAS CLI (one-time setup for APK builds).
- `./node_modules/.bin/eas login`: authenticate EAS CLI (one-time setup for APK builds).
- `./node_modules/.bin/eas build --platform android --profile preview`: build an Android APK.
- `npm run lint` / `npm run lint:fix`: run ESLint (and auto-fix) for the Expo codebase.
- `npm run check:types`: TypeScript typecheck across the project.
- `npm run check:format` / `npm run format`: Prettier formatting checks and fixes.

## MCP Tooling

- Expo MCP tools are available for documentation lookups and EAS workflow guidance.
- Keep EAS profiles in `eas.json` and default to `preview` for APK builds unless noted otherwise.

## GitHub Helper

- The canonical `tbd-semver-governance` skill is maintained at https://github.com/pastukhov/tbd-semver-governance. Read its `SKILL.md` and referenced policy before making branching, commit, PR, CI/CD, or release decisions. If the skill is not installed locally, read or clone that repository instead of treating it as unavailable.
- Use the GitHub CLI (`gh`) to inspect Actions runs, releases, and PR status when troubleshooting CI.
- Always create work branches from `origin/main`, never from a local `main` that may contain unpublished history.
- Each PR branch must have `git merge-base HEAD origin/main == origin/main` before push.
- After a PR is merged, always start a new branch from the latest `main` for the next change.
- Prefer `gh api` for repository queries if standard `gh` commands rely on git in environments where git execution is restricted.
- Treat every local hook and every PR check as mandatory. Never bypass hooks with `HUSKY=0`, `--no-verify`, or similar shortcuts.
- After push, verify the auto-created PR before reporting success: expected file list only, expected commit count only, and green checks only.

## Subagent Workflow

- For features, bug fixes, and refactors, follow the CLAUDE.md subagent chain:
  - Explore (haiku) -> Plan (sonnet) -> branch -> implementation -> checks.
  - Use systematic-debugging for failures, senior-devops for CI/CD/build issues, and senior-prompt-engineer for prompt changes.

## Coding Style & Naming Conventions

- TypeScript/JavaScript with double quotes and 2-space indentation (enforced by Prettier).
- Prefer descriptive, explicit names for components and hooks (e.g., `ChatView`, `useStore`).
- New scripts should live in `scripts/` and use lowercase names with hyphens.

## Testing Guidelines

- `npm run test:android-e2e:mock` verifies the deterministic local OpenAI-compatible fixture. `npm run test:android-e2e` runs the Maestro native Android regression suite on a disposable emulator with a built APK; see `docs/android-e2e.md` for prerequisites, reproduction, and coverage limits. Never run on a personal device.

- `npm test -- --runInBand ChatScreen.test.tsx` checks chat-local drafts, scrolling and late image responses. Included in `check:required`.

- `npm test -- --runInBand client/screens/__tests__/ChatScreen.test.tsx client/lib/__tests__/offline-queue.test.ts client/lib/runtime/__tests__/cancellation.test.ts client/lib/runtime/__tests__/cancellation-trace.test.ts`: verify mobile Stop for send and regenerate, preserved partial history, scope changes, late callbacks, offline replay isolation, and cancellation before or after actual tool dispatch. Included in `check:required`; transports use synthetic data.

- `npm --offline --no-update-notifier run eval:harness`: reproduce the deterministic mobile execution report in `tmp/harness-eval.json` using synthetic SSE/MCP, controlled clocks and regression sensitivity probes. No live services or user data. See `docs/harness-evaluation.md`; scenarios also run in the required Jest suite.

- `npm test -- --runInBand client/lib/__tests__/local-suggestions.test.ts client/components/__tests__/LocalSuggestionsPanel.test.tsx`: verify mobile-only local opt-in, structured signals, fixed replay/decay, inactive review/promotion, retention, scoped deletion, storage races and real panel actions with fictitious data. Included in `check:required`; the panel is explicitly included in coverage. See `docs/local-suggestions.md`.

- `npm test -- --runInBand history-actions.test.ts ChatScreen.test.tsx` checks undo, calendar labels, deleted questions, titles and safe regeneration. Included in `check:required`.

- `npm test -- --runInBand client/lib/agent/__tests__/text-delegation.test.ts client/lib/agent/__tests__/text-transport.test.ts client/lib/runtime/__tests__/delegation.test.ts client/lib/__tests__/node-portability.test.ts`: verify bounded depth-one text delegation, authority/data isolation, audit, cancellation and real Node portability with fake model streams. Included in `check:required`; see `docs/text-delegation.md` for the trusted host entry and limits.

- `npm test -- --runInBand client/lib/runtime/__tests__ client/lib/__tests__/node-portability.test.ts`: verify the shared runtime, actual Node CLI/mobile parity, cancellation, authenticated session isolation, and injected web/Telegram contracts with fake transports/storage. Included in `check:required`; see `docs/runtime-surfaces.md` for host composition and limits.

- `npm test -- --runInBand client/lib/agent/__tests__/memory.test.ts client/lib/__tests__/memory-scope.test.ts`: verify scoped memory, provenance, concurrent storage, migration/backup/rollback and real chat/queue boundaries using fictitious data; included in `check:required`. See `docs/memory-storage.md` for recovery limits.

- `npm test -- --runInBand SettingsScreen.test.tsx store.test.ts` checks MCP imports, provider switching, stale connections and decimal settings. Included in `check:required`.

- `npm test -- --runInBand client/lib/__tests__/skill-registry.test.ts client/lib/__tests__/skill-activation.test.ts client/lib/__tests__/store.test.ts`: verify local SKILL.md validation/budgets, session-bound activation through real chat, revocation and no implicit system/queue/memory promotion. Uses fictitious text and transports; included in `check:required`.

- `npm test -- --runInBand client/lib/agent/__tests__/tool-policy.test.ts client/lib/__tests__/tool-policy-integration.test.ts client/lib/__tests__/tool-dispatch.test.ts client/lib/__tests__/mcp-prompts.test.ts client/lib/__tests__/mcp-replay.test.ts`: verify trusted tool registry, one-shot confirmation, fail-closed built-in/MCP dispatch, direct UI/catalogue paths and replay safety using fake transports. Included in `check:required`.

- `npm test -- --runInBand client/lib/__tests__/execution-trace.test.ts client/lib/__tests__/transport-boundaries.test.ts client/lib/agent/__tests__/execution-trace.test.ts`: verify optional endpoint fallback, logical-run correlation, truthful LLM/MCP dispatch outcomes, observer isolation, and unchanged replay gates with fake transports. Included in the standard test command.

- `npm test -- --runInBand client/lib/agent/__tests__/lifecycle.test.ts client/lib/agent/__tests__/core.test.ts`: verify per-run lifecycle ordering, isolation, observer errors, and metadata-only outcomes. Included in the standard test command.

- `npm test -- --runInBand client/lib/__tests__/dependency-security.test.ts`: run real dependency security and compatibility regressions for shell quoting, navigation IDs, Markdown, brace globbing, and HTTP readiness; automatically included in `npm test` and `check:required`.

- `npm test -- --runInBand client/lib/__tests__/auto-pr-workflow.test.ts`: check Auto PR gating for Dependabot, human reruns, and ordinary branch pushes; included in the standard test command.
- `npm run test`: run the Jest suite (`npm run test:watch` for watch mode, `npm run test:coverage` for coverage).
- `npm test -- --runInBand client/lib/__tests__/mcp-replay.test.ts`: run offline replay safety regressions with the real agent/API/queue and mocked external services; included in the standard test command.
- `npm test -- --runInBand client/lib/agent/__tests__/openai-driver.test.ts client/lib/__tests__/providers.test.ts client/lib/__tests__/image-generation.test.ts`: verify native OpenAI Sol Responses routing, stateless tool continuation, incomplete and invalid response rejection, buffered refusals, provider catalog compatibility, and image generation with fake transports. Included in the standard test command.
- `npm test -- --runInBand OfflineReplay.test.tsx` checks deletion before reconnect and replacement of queued notices. Included in `check:required`.

- `npm test -- --runInBand client/lib/agent/__tests__/openai-driver.test.ts client/lib/__tests__/mcp-replay.test.ts`: run SSE byte-boundary, post-DONE tails, malformed/incomplete events, atomic tool validation, conversation context, and replay safety regressions; included in the standard test command.
- `npm test -- --runInBand client/lib/__tests__/offline-queue.test.ts client/lib/__tests__/mcp-replay.test.ts`: run same-runtime queue concurrency, payload preservation, retry, and MCP replay safety regressions; included in the standard test command.
- Use `npm run check:types` and `npm run lint` as additional quality gates.
- Use `npm run check:providers` to smoke-test provider connectivity (set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `TOGETHER_API_KEY`, `MISTRAL_API_KEY`, `PERPLEXITY_API_KEY`, `YANDEX_API_KEY`, `REPLICATE_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `DASHSCOPE_API_KEY`; optional per-provider `*_BASE_URL` overrides and `ANTHROPIC_MODEL`/`PERPLEXITY_MODEL`).
- Use `npm run check:providers:mock` (or `MOCK_PROVIDERS=1`) to run mocked provider checks when CI secrets are unavailable.
- `npm run check:codex-gate` verifies the exact-head Codex review and PR trigger regressions with Python 3 installed and mocked GitHub responses; included in `npm run check:required` and the PR CI test job.
- `npm run check:release-eligibility` verifies that maintenance-only changes do not create APK releases; included in `check:required` and PR CI. Manual releases and unknown/app/dependency changes remain eligible.
- If you add tests, document how to run them in this file and update scripts accordingly.
- Be proactive: when checks or validations are feasible, run them instead of asking the user to do so.

- `npm test -- --runInBand release-workflow` verifies one release and APK trigger path, rerun guards and branch cleanup. Included in `check:required`.

## Commit & Pull Request Guidelines

- Commit messages must follow Conventional Commits (e.g., `feat: add mcp checks`, `chore(ci): update workflows`).
- Keep commit subjects short and descriptive.
- Branch names should be two words describing the change, joined with a hyphen (e.g., `mcp-collections`).
- PRs are auto-created from branch pushes and auto-merged when required checks are green.
- Open PRs proactively after pushing changes; do not ask the user to open PRs for you.
- Apply branch protection from `branch-protection.json` via `scripts/apply-branch-protection.js` when updating review requirements.
- Protect `main`: require all workflow status checks to pass before merging.
- For PRs, include: purpose, summary of changes, manual verification steps, and risk notes.
- Link related issues when applicable; include screenshots only for UI changes.

## Security & Configuration Tips

- Avoid committing secrets or local credentials; prefer environment variables for tokens.
- Treat `dist/` as a build artifact and avoid manual edits.
