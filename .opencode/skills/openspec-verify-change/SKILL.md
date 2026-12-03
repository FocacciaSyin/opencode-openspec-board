---
name: openspec-verify-change
description: Verify a completed OpenSpec change before archiving it. Use when the user asks whether a change is ready to archive, wants its specs validated or the project's tests and build run, or says "openspec verify" or "opsx verify".
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.15.0"
---

Verify that a change is ready to archive: validate its specs, run the project's
own checks, and confirm the main specs already match its delta specs. This
workflow reports only - it never edits code, specs, tasks, or artifacts.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`, `schemas`, `view`). Once selected, treat `--store <id>` as sticky for the rest of the workflow. Every unscoped example of those commands below is shorthand: before running it, append the flag. For example, run `openspec status --change "<name>" --json --store "<id>"`, not the unscoped form shown below. Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Project check:** These steps expect a project that already uses OpenSpec. Before the first step that writes anything (`new change`, `archive`, `sync specs`, or authoring an artifact file), confirm the project has a root: run `openspec list --json` (with `--store <id>` when a store is selected, since the store is then the root) and read `root`. A root object means the project is set up. `"root": null` means it is not - there is no `openspec/` directory here, and a write such as `openspec new change` would create one as a side effect. The command also exits non-zero, which is that answer rather than a broken CLI, so read the JSON instead of retrying or working around it.

One `"root": null` is not about setup: when a `status` error message starts with `Declared in` or `Invalid store declaration in` and names this project's `openspec/config.yaml` (or `config.yml`), the project does use OpenSpec through a store it declares, which this machine cannot resolve (the store is not registered, or the `store:` line is malformed). Do not treat it as uninitialized and skip the branches below: stop before writing and show the user that error's `message` and `fix`.

Otherwise, with no root, what happens next depends on how this workflow was reached:

- **Auto-selected**: you chose this workflow yourself, without the user naming OpenSpec, naming this skill, or running its slash command. Stop using OpenSpec and answer the request normally, as you would with no OpenSpec installed. Do not ask them to set anything up and do not mention OpenSpec setup.
- **Explicit OpenSpec request**: the user named OpenSpec, named this skill, or ran its slash command. Stop before writing and ask how to proceed: set this project up (`openspec init`), target a store they already have (`--store <id>`), or continue without OpenSpec for this request. Wait for their answer.

In both branches, never create the root as a side effect: do not run `openspec init` until the user asks for it, do not hand-create `openspec/` files, and do not let a command create it.

`<capability-path>` is the spec directory relative to `specs/` (for example, `user-auth` or `identity/user-auth`). Preserve the full path from each delta spec when resolving its main spec.

**Input**: Optionally specify a change name (e.g., `/openspec-verify-change add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **Select the change**

   If a name is provided, use it. Otherwise:
   - Infer from conversation context if the user mentioned a change
   - Auto-select if only one active change exists
   - If ambiguous, run `openspec list --json` to get available changes and ask the user to select one

   Always announce: "Using change: <name>" and how to override (e.g., `/openspec-verify-change <other>`).

2. **Resolve change context**

   ```bash
   openspec status --change "<name>" --json
   ```

   Parse `schemaName`, `planningHome`, `changeRoot`, `artifactPaths`, and `artifacts`.
   An artifact that is neither `done` nor `skipped` is a **warning**, not a stop:
   list it and keep verifying. Record `artifactPaths.specs.existingOutputPaths` as
   the only delta-spec source; do not infer delta specs from other artifacts.

3. **Check task completion**

   Apply the task-count contract from step 3 of `openspec-archive-change`
   (exact single match on `name`, nonnegative integers, `completedTasks <=
   totalTasks`). Incomplete tasks are a **warning**: name the count and keep
   going. Do not infer completion from artifact status or the absence of a
   top-level `tasks.md`.

4. **Validate specs**

   ```bash
   openspec validate "<name>" --json
   openspec validate --specs --json
   ```

   The first validates the change's delta specs, the second the main specs. Both
   exit non-zero on findings - read the JSON (`items[].issues[].level`/`message`,
   `summary.totals.failed`) instead of retrying. Any `ERROR` issue is a **problem**
   that fails verification; report the messages verbatim.

5. **Run the project's own checks**

   Resolve the code checkout the change targets - it may differ from
   `planningHome.root` (a store). Read `package.json` there and run,
   non-interactively, only the scripts that exist and apply: `test`, then
   `typecheck`, then `build`. Report pass/fail per script and the first error of a
   failure.

   Skip the step, and say so explicitly, when there is no `package.json` or none of
   those scripts exists. Never install dependencies, never edit a test, and never
   "fix" a failure - a failing check means the change is not ready and belongs back
   in `/openspec-apply-change`.

   **Pause if:**
   - A script needs a dependency install, network access, credentials, or an interactive prompt
   - A script rewrites tracked files (snapshot update, codegen, formatter) - report it instead of accepting the rewrite
   - The planning home and the code checkout differ and which one to test is unclear

6. **Compare delta specs with main specs**

   Apply the read-only comparison from step 4 of `openspec-archive-change` to each
   path in `artifactPaths.specs.existingOutputPaths`: do not sync, do not prompt
   to sync, and do not write a main spec. Classify each capability:
   - **synced** - nothing left for the delta to apply
   - **will sync on archive** - the delta still has changes to apply, which archive performs; this is the normal state before archiving and is **not** a problem
   - **sync-blocked** - a MODIFIED or RENAMED delta against a missing main spec, or a REMOVED-only delta without `retire_capabilities: true`; this **is** a problem, because archive would refuse it
   - **no delta specs** - nothing to compare

7. **Report the verdict**

   **Archive-ready** when every validate `ERROR` list is empty, no capability is
   sync-blocked, and every project check either passed or was skipped with a stated
   reason. Warnings (incomplete artifacts or tasks) are listed but do not change the
   verdict - archive accepts them with confirmation.

   **Not ready** otherwise. Name the specific skill that clears each problem:
   `/openspec-apply-change` for failing checks or unfinished behavior,
   `/openspec-update-change` for artifact problems, `/openspec-sync-specs` for a
   sync-blocked capability.

**Output**

```markdown
## Verification: <change-name>

**Verdict:** Archive-ready | Not ready
**Change:** <change-name>
**Schema:** <schema-name>
**Tasks:** N/M complete
**Change validation:** passed | <n> errors
**Main specs validation:** passed | <n> errors
**Project checks:** test ✓ typecheck ✓ build ✓ | skipped - no package.json scripts | test ✗
**Delta vs main specs:** <capability>: synced | will sync on archive | sync-blocked

### Problems
- <problem and the skill that clears it>

### Warnings
- <incomplete artifact or task count>

**Next:** `/openspec-archive-change` | <the skill named above>
```

**Guardrails**
- Read-only: never edit code, main specs, delta specs, tasks checkboxes, `openspec/config.yaml`, or any artifact. Verification that fixes what it finds is apply or update, not verify
- Never archive and never run `openspec archive`, `openspec sync`, or any other writing command; only `store list`, `context`, `list`, `status`, `show`, `validate`, `instructions`
- Do not install dependencies, update lockfiles, or accept snapshot/codegen rewrites to make a check pass
- Read `openspec list` and `openspec validate` JSON even when the command exits non-zero; a non-zero exit is the answer, not a broken CLI
- Do not block the verdict on warnings (incomplete artifacts or tasks); list them and let validate, checks, and the sync comparison decide
- Use `planningHome.root` and `artifactPaths` from status JSON; never assume repo-local paths or hardcoded artifact names
- A capability that "will sync on archive" is normal, not a defect; only sync-blocked capabilities fail verification
- Report conflicts between the project's checks and the change's claims instead of deciding which is right
