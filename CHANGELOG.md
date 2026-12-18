# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.1] - 2026-12-19

### Changed

- The midcompact skill uses `codemode` when available to batch read-only lookups and keep large intermediate results out of the model context.

## [0.8.0] - 2026-12-17

### Added

- Split original-history recall into a dedicated `midcompact_recall` tool (`recall_list` and `recall_read`), leaving `midcompact` with the 9 transaction-gated planning actions.
- On-demand tool activation (enabled by default): both tools register with `defaultActive: false`; `midcompact` activates only during an active transaction and `midcompact_recall` activates only when the current branch has committed blocks. Disable via `"npm:pi-midcompact": { "activateToolsOnDemand": false }` in Pi `settings.json`.

### Changed

- Supports Pi `1.6.0` and later (requires Pi's `pi.getSettings()`, `defaultActive: false`, and session-restore fixes for extension-managed tool activation). Host packages remain declared as `*` peers, development typechecks against Pi `1.6.0`, and tool schemas use a local TypeBox `StringEnum` instead of pi-ai's, whose 1.5.0 return type widened the request union to `unknown`.

### Fixed

- Sessions started on Pi older than `1.6.0` now show a startup warning that this release requires Pi `1.6.0` or later and suggest upgrading Pi or downgrading `npm:pi-midcompact`. Older hosts keep running without being blocked.
- Projected compression summaries now reference `midcompact_recall(request={action:"recall_read", block:"..."})` instead of the obsolete single-tool `recall` call shape.
- `before_agent_start` ignores runs started by a custom message, which carry no `prompt`; an active transaction no longer throws instead of skipping the DraftPlan handoff.

## [0.7.5] - 2026-10-22

### Changed

- The model skill now requires four summary sections — goal/topic, actions/findings/outcome, important references, constraints/context — and evidence-backed statements that separate proposals, attempts, changes, and verified results.
- Important user expression stays in its original atoms by default. Compressing it needs consent for that expression, and the replacement then quotes it exactly with speaker, conditions, and scope intact.

## [0.7.4] - 2026-10-09

### Added

- `/midcompact:close-webui` closes Selection/Review WebUI, including a server stuck shutting down, and releases its UI-owned planning lock. It preserves the saved plan and transaction, warns about unsaved browser edits, and leaves Agent-held and unrelated TUI locks unchanged.

### Changed

- WebUI opening commands return control to the terminal once the URL is ready, so recovery commands remain available while the workbench retains its editing lock.

### Fixed

- Prevent queued browser reconnections and delayed edits from reviving a closing WebUI or changing the plan after shutdown starts.
- Close old WebUI workbenches before session or branch changes and reject overlapping Selection/Review UIs, preventing stale workbenches from editing a different plan or releasing another UI's lock.

## [0.7.3] - 2026-09-25

### Fixed

- Frozen tool calls with no result anywhere in the anchor can now be compressed as abandoned exchanges; ambiguous tool protocol and orphan results remain protected.

## [0.7.2] - 2026-09-20

### Changed

- `/midcompact:select` and `/midcompact:review` accept an optional `tui` or `webui` argument and, with no argument, prompt for a surface instead of defaulting to the native TUI in interactive mode and the browser elsewhere. They no longer fall back between surfaces on their own; `/midcompact:select-webui` and `/midcompact:review-webui` remain compatibility aliases.

## [0.7.1] - 2026-09-10

### Fixed

- Selection workbench atom previews now open the original-text drawer on click, matching Review view; clicking elsewhere on a row still toggles selection.

## [0.7.0] - 2026-09-09

### Changed

- **Breaking:** Flattened the `midcompact` tool's request union from 4 actions to 11 single-purpose actions: `inspect`, `measure`, `locate_ref`, `locate_search`, `plan_show`, `plan_read`, `plan_add`, `plan_update`, `plan_remove`, `recall_list`, `recall_read`. The former second-level selectors — the `plan` `op` field, locate ref-vs-filter, recall list-vs-render, and inspect inventory-vs-spans — no longer exist, so each action exposes only the fields that apply to it. The `request` envelope, per-branch `additionalProperties: false`, and single-value enum discriminants are unchanged.
- **Breaking:** Renamed and replaced fields to match the new actions: `draft_id` is now `range_id`; recall's `ref` is now `block`; `inspect` spans are now `measure` `candidates` (at least one span required); `locate_search` drops the no-op `source: "any"`; and `plan` drops `detail` entirely — `plan_read` replaces `plan show detail=full`.
- Aligned prompts, UI labels, and documentation around anchor, atom, plan, range, and block. Inventory `g...` labels are described as display-only, not addressable refs.
- Revised the planning skill to ask for compression preferences, select worthwhile ranges instead of covering all history, and preserve important user statements, including answers collected through tools.
- Revised summary guidance for local replacements that fit retained earlier and later context, preserve consequential actions and evidence, and avoid turning historical unfinished work into current instructions.
- Replaced the parameter reference with intent-driven tool call patterns, from surveying context usage to refining ranges and handling truncated recall.

### Fixed

- Reject fields outside the selected action instead of silently ignoring them, including boundary arguments passed to `plan_update`. Empty updates now point to `plan_remove` + `plan_add` for boundary changes.

## [0.6.0] - 2026-09-05

### Added

- Added a Pi-independent Web UI development router (`npm run dev:webui`) with clickable in-memory Review/Selection fixtures, persistent browser refresh, and automatic HTML/TypeScript reloads.
- Browser workbench rework (`review-webui` / `select-webui`): decision strip with a post-commit projection band (display-level, `est.`-labeled, derived from a documented char-class assumption table), Raw ⇄ Projected timeline toggle, atom original-text drawer (`GET /api/atom/:ref`), pending-summary surfacing (list, projection card, close dialog), reviewed checklist, sticky editor actions, and next-step commit guidance. Selection is now two-state (unselected = KEEP) with keyboard selection (arrow keys / Space / G) and live range previews. Session-loss detection flips the page read-only.

### Changed

- Workbench visual system rebuilt: zinc-neutral surfaces with semantic-only color, 14px base type scale with relaxed density, timeline visual anchors (group rails, user landmarks, kind tints, size meters), light + dark themes, `prefers-reduced-motion` support.
- User-facing copy pass: "not compressible" → "can't compress"; internal jargon ("DraftPlan", "provider usage fact", "payload facts only") removed from the page.

## [0.5.3] - 2026-09-01

### Changed

- Wrapped the `midcompact` tool's parameters in a `request` field: the wire schema is now `{ request: <discriminated union> }` with a root `type: "object"`. Providers that validate tool schemas server-side (e.g. DeepSeek) reject a root-level `anyOf` before the model ever sees the request, which made every call fail there; the wrapper keeps the full branch structure visible to models while passing the root-object gate. Model-facing call shape changes from `{action, ...}` to `{request: {action, ...}}` (breaking); each branch is closed (`additionalProperties: false`) and uses single-value `enum` discriminants instead of `const` for provider portability.

## [0.5.2] - 2026-08-27

### Changed

- Grouped tool parameters by action as a discriminated union: `action` now selects the only parameter group that applies, so inspect/locate/plan/recall each expose just their own fields and cross-action parameters are rejected. The skill reference documents the per-action field lists. This is a breaking change to the model-facing tool contract.
- Split the composite `/midcompact <subcommand>` command into standalone slash commands `/midcompact:start`, `/midcompact:abort`, `/midcompact:commit`, `/midcompact:review`, `/midcompact:review-webui`, `/midcompact:select`, `/midcompact:select-webui`, `/midcompact:status` (`name:sub` follows the same convention as Pi's own `skill:<name>` commands). Each command carries its own description; the hand-written subcommand parsing is gone.

## [0.5.1] - 2026-08-24

### Changed

- `/midcompact start` now uses the standard `select` dialog for its three-way entry choice, identically in interactive and RPC mode. RPC carries it as an extension UI `select` message with a bounded 120s timeout; print/JSON modes still default to Agent direct.
- Agent direct is the first option (the default highlight, so Enter keeps the fast start path); an out-of-contract dialog answer is reported as an unrecognized choice instead of a silent cancel.

## [0.5.0] - 2026-08-22

### Added

- Added paginated, grouped context inventory with factual content-character and image metrics.
- Added read-only measurement of explicit, overlapping candidate spans before DraftPlan mutation.
- Added TUI and local browser Selection workbenches for creating ranges and preserving `KEEP` holes.
- Added Agent-direct and User-manual transaction entry flows with shared DraftPlan handoff.

### Changed

- Split boundary selection from summary/topic Review; Review now edits summaries, topics, and range membership while Selection edits boundaries.
- Made Agent-facing plan, inventory, and locate output semantic and bounded, with head/tail landmarks and match-centered search excerpts.
- Separated Pi-reported anchor usage from local factual content metrics instead of presenting local token-savings projections.

### Fixed

- Prevented concurrent Agent and UI DraftPlan edits with a runtime planning lock and closed stale browser workbench sessions when their liveness connection ends.
- Made User-manual handoff expose stored summaries and endpoints without assuming the shared selection is provisional.
- Rejected commits with pending summaries, invalid or overlapping ranges, or protected atoms.

[Unreleased]: https://github.com/frostime/pi-midcompact/compare/v0.8.1...HEAD
[0.8.1]: https://github.com/frostime/pi-midcompact/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/frostime/pi-midcompact/compare/v0.7.5...v0.8.0
[0.7.5]: https://github.com/frostime/pi-midcompact/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/frostime/pi-midcompact/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/frostime/pi-midcompact/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/frostime/pi-midcompact/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/frostime/pi-midcompact/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/frostime/pi-midcompact/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/frostime/pi-midcompact/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/frostime/pi-midcompact/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/frostime/pi-midcompact/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/frostime/pi-midcompact/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/frostime/pi-midcompact/compare/v0.4.0...v0.5.0
