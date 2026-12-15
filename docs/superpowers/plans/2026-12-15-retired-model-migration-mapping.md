# Retired-model migration: settings mapping and dry-run diff — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the seed moves prompts off a retired model, keep the author's settings wherever the new model allows them. Refuse moves that silently downgrade the prompt. Show the operator every change in the dry run before the release ships.

**Architecture:**
- A pure `translateConfig` step runs before the existing `validateAndSanitizeConfig`, so clamping and nearest-level mapping happen before sanitizing could reset a value to its default.
- A pure `diffConfig` reports what actually changed.
- Each prompt's move runs in one Postgres transaction under an advisory lock.
- A registry test refuses lower-tier or preview replacements unless the entry opts in.

**Tech Stack:** TypeScript, Prisma (Postgres), Vitest. Run tests via turbo.

**Spec:** `docs/superpowers/specs/2026-12-13-background-worker-design.md`, section **6c**. Read it before starting.

## Global Constraints

- Biome: tabs, indent width 4, line width 100. Format the files you touch: `pnpm exec biome format --write <files>`.
- Tests: `pnpm turbo run test:run --filter=core`, never `pnpm --filter core test:run` (CLAUDE.md).
- Type check: `pnpm turbo run type-check --filter=core`.
- No new dependencies. No Prisma schema change in this plan.
- Never `user.delete`, and no new relation on `model User` (CLAUDE.md erasure rule). This plan touches neither.
- Commit messages: Conventional Commits, English.
- The seed runs before core starts, under `set -e`. A prompt that cannot be moved is logged and skipped, never thrown.

## Review Focus

1. **A prompt whose config is `{}` or `null`.** Many drafts never set anything. Translation must yield the target's defaults (lowest effort if the target reasons) and a diff that lists the added parameters.
2. **A value already valid on the target.** For example `reasoning_effort: "medium"`, moved to a model that allows it, must pass through unchanged and must not appear in the diff.
3. **`max_tokens` above the target's max, e.g. 100000 to a 32768 model.** It is clamped to 32768, not reset. A `max_tokens` the target does not declare at all is dropped, and that is listed.
4. **Two seeds starting at once,** so the same prompt is processed twice. Exactly one new commit results.
5. **A target the prompt's organization disabled.** The prompt is not moved at all, draft or commit, and the dry run says why.

---

### Task 1: `translateConfig` and `diffConfig`

**Files:**
- Create: `apps/core/src/ai/models/translate-config.ts`
- Test: `apps/core/src/ai/models/translate-config.test.ts`

**Interfaces:**
- Consumes: `ModelConfig` and `ModelConfigParameters` from `@/ai/models/types`. `ModelConfigService.getLLMConfig(name, vendor)` gives each model's `parameters` record. Each parameter has optional `min`, `max`, `default` and `allowed`.
- Produces:
  ```ts
  export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
  export const VERBOSITY_ORDER = ["low", "medium", "high"] as const;
  export function translateConfig(
    source: ModelConfig, target: ModelConfig, config: ModelConfigParameters | null | undefined,
  ): ModelConfigParameters;
  export type ConfigChange = { param: string; from: unknown; to: unknown };  // undefined = absent
  export function diffConfig(before: ModelConfigParameters | null | undefined,
                             after: ModelConfigParameters): ConfigChange[];   // sorted by param
  export function formatChange(c: ConfigChange): string;  // "max_tokens: 100000 → 32768", "temperature: 0.2 → (dropped)", "reasoning_effort: (none) → low"
  ```

Rules for `translateConfig`. It returns a new object and never mutates its input. For each parameter of `config`:
- **Not declared by the target:** left in place. `validateAndSanitizeConfig` drops it later, and `diffConfig` reports it.
- **Number with `min`/`max` on the target:** clamp it into `[min, max]`.
- **`reasoning_effort` or `verbosity` whose value the target's `allowed` lacks:** take the allowed value nearest by index in `EFFORT_ORDER` or `VERBOSITY_ORDER`. On a tie, take the lower (cheaper) one.
- **Any other enum value the target lacks:** left as is. Sanitizing resets it to the default, and the diff shows it.

Then, separately: **if the source declares no `reasoning_effort` and the target does,** set it to the lowest value of the target's `allowed`, using `EFFORT_ORDER`.

- [ ] **Step 1: Write failing tests** in `translate-config.test.ts`. Build `ModelConfig` fixtures inline as `{ name, vendor, parameters: {...} }`.
  - `clamps max_tokens to the target's range`: `{max_tokens: 100000}` with target max 32768 gives `{max_tokens: 32768}`.
  - `maps reasoning effort to the nearest allowed level`: `minimal` with target allowed `["none","low","medium","high"]` gives `low`. On a tie (target allowed `["low","high"]`) `medium` gives `low`.
  - `starts a non-reasoning prompt at the target's lowest effort`: source without `reasoning_effort`, target allowed `["none","low","medium"]`, gives `none`. Target allowed `["low","medium","high"]` gives `low`.
  - `keeps a value the target allows`: `{reasoning_effort: "medium", verbosity: "high"}` is unchanged.
  - `treats null or empty config as no settings`: `translateConfig(src, tgt, null)` returns `{}` plus the added lowest effort, if any.
  - `does not mutate its input`.
  - `diffConfig lists dropped, added and changed parameters only`: before `{temperature: 0.2, max_tokens: 100000, verbosity: "high"}`, after `{max_tokens: 32768, verbosity: "high", reasoning_effort: "none"}`. Result, sorted:
    ```
    [{param:"max_tokens",from:100000,to:32768},
     {param:"reasoning_effort",from:undefined,to:"none"},
     {param:"temperature",from:0.2,to:undefined}]
    ```
  - `formatChange` renders exactly `"max_tokens: 100000 → 32768"`, `"temperature: 0.2 → (dropped)"` and `"reasoning_effort: (none) → none"`. Object values such as tools render as `JSON.stringify`, truncated to 80 chars.
- [ ] **Step 2:** `pnpm turbo run test:run --filter=core -- translate-config`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement in `translate-config.ts`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(models): translate prompt settings between models without resetting them`.

### Task 2: Registry guard against downgrades

**Files:**
- Modify: `apps/core/src/ai/models/builder.ts`:
  - `ModelLifecycle` type at about line 63: add `allowDowngrade?: boolean` to both variants;
  - `deprecated()` and `retired()` at about lines 160–167, and their interface declarations at about lines 209–212: an optional third argument `options?: { allowDowngrade?: boolean }`.
- Modify: `apps/core/src/ai/models/vendors/openai.ts` and `apps/core/src/ai/models/vendors/gemini.ts`: entries that fail the new test (see Step 1).
- Test: `apps/core/src/ai/models/lifecycle.test.ts`, the `registry lifecycle entries` describe block.

**Interfaces:**
- Produces: `lifecycle.allowDowngrade?: boolean` on `BuiltModel.lifecycle`.

- [ ] **Step 1: Write the failing test** `%s does not replace it with a lower tier or a preview unless allowed`. For every entry with a `replacement` and without `allowDowngrade`, assert:
  - `replacement.promptPrice >= source.promptPrice / 3`;
  - `replacement.completionPrice >= source.completionPrice / 3`;
  - `!/preview/i.test(replacement.name)`.

  Use the same lookup the neighbouring test uses.
- [ ] **Step 2:** Run it. Expected: FAIL for `gpt-5-pro` and `o3-pro` (→ `gpt-6.1-sol`), and for `gemini-2.0-flash` (→ `gemini-3-flash-preview`). Possibly others: record the actual list.
- [ ] **Step 3:** Implement the option in `builder.ts`. In the vendor files, add `{ allowDowngrade: true }` to each failing entry, with a one-line comment: `// v1.13.3 already moved its prompts; the downgrade was reviewed then.` Do **not** change any replacement name in this task.
- [ ] **Step 4:** Run the full core suite. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(models): refuse lower-tier or preview replacements unless an entry allows it`.

### Task 3: Move each prompt in one locked transaction, honouring disabled models

**Files:**
- Modify: `apps/core/src/database/repositories/PromptsRepository.ts`:
  - `getPromptsOnModels` (added in v1.13.3): include `project: { select: { organizationId: true } }`;
  - `commitVersionWithModel`: accept an optional client argument so it can run inside a transaction;
  - add the new method below.
- Test: `apps/core/src/database/repositories/PromptsRepository.test.ts`, which mocks Prisma like the existing `commitVersionWithModel` test.

**Interfaces:**
- Produces:
  ```ts
  type ModelSettings = { languageModelId: number; languageModelConfig: Prisma.InputJsonValue };
  public async movePromptOffModel(
    promptId: number,
    fromModelId: number,
    move: { draft?: ModelSettings; commit?: { model: ModelSettings; message: string; authorId: number } },
  ): Promise<{ draft: boolean; commit: boolean }>;
  ```
  It runs inside `this.prisma.$transaction(async (tx) => …)`:
  1. `SELECT pg_advisory_xact_lock(hashtext('retired-model-move'), $promptId)` through `tx.$executeRaw`.
  2. Re-read the prompt row. Update the draft only if its `languageModelId` is still `fromModelId`.
  3. Re-read the productive commit (same query as `getProductiveCommit`). Create the new commit through `commitVersionWithModel(..., tx)` only if it is still on `fromModelId`.
  4. Return what was actually written.

  The re-reads inside the lock are what make two concurrent seeds produce one commit.

- [ ] **Step 1: Write failing tests:**
  - `moves draft and commit inside one transaction`: the mocked `$transaction` passes a `tx`; assert `tx.$executeRaw` was called first, then both writes.
  - `skips a draft or commit that already moved`: the re-read returns a different model, so there is no write and the result is `{draft:false, commit:false}`.
- [ ] **Step 2:** Run. Expected: FAIL, method missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(db): move a prompt off a retired model in one locked transaction`.

### Task 4: Use the translation, the lock and the org check in the seed migration, and print the diff

**Files:**
- Modify: `apps/core/src/database/seed/retired-models.ts`.
- Modify: `apps/core/src/database/seed/report-retired-models.ts`, only if its output summary needs the new counts.
- Test: `apps/core/src/database/seed/retired-models.test.ts`. Extend `makeDb`: `prompts.movePromptOffModel`, `languageModels.isModelAvailableForOrg`, `testcases.countByStatusForPrompt`, prompts carrying `project.organizationId`, and models carrying `promptPrice`/`completionPrice`.

**Interfaces:**
- Consumes: Task 1 `translateConfig`, `diffConfig`, `formatChange`. Task 3 `movePromptOffModel`. Existing `ModelConfigService.getLLMConfig`, `validateAndSanitizeConfig`, `isModelAvailableForOrg(orgId, modelId)`, `countByStatusForPrompt(promptId)`.
- Produces: `migrateRetiredModelPrompts(database, systemUserId, { dryRun })` returns `Promise<{ drafts: number; commits: number; skipped: number }>`. `skipped` counts prompts not moved because of a disabled target.

Changes:
- Replace `carryOverConfig` with: `translateConfig(sourceConfig, targetConfig, config)`, then the existing `validateAndSanitizeConfig`. Compute `diffConfig(original, final)` for each draft or commit moved.
- Before moving, `isModelAvailableForOrg(prompt.project.organizationId, target.id)`. If false, move nothing for that prompt, count it in `skipped`, and log `  prompt <id> "<name>" (project <p>): NOT moved — <target> is disabled for organization <orgId>`.
- Real runs call `movePromptOffModel` instead of the two separate writes. Dry runs still write nothing.
- Per moved prompt, log the existing line, then one indented line per draft or commit:
  ```
      draft: temperature: 0.2 → (dropped); max_tokens: 100000 → 32768
      price per 1M: in $0.10 → $0.10, out $0.40 → $0.50
      3 testcases may need new expected outputs
  ```
  - `settings unchanged` when the diff is empty.
  - The price line uses the source and target rows' `promptPrice`/`completionPrice`.
  - The testcase line appears only when the sum of `countByStatusForPrompt` is above 0.
- The final summary line adds `, N not moved (target disabled)`.

- [ ] **Step 1: Write failing tests.** Keep the existing ones passing, with the minimal fixture updates the new `makeDb` needs.
  - `keeps the author's output cap and starts reasoning low`: draft `{max_tokens: 100000, temperature: 0.2}` on `gpt-4.1-nano` → `gpt-6-luna` gives `movePromptOffModel` with a config that has no `temperature`, has `reasoning_effort: "none"` (or the target's lowest), and has **no** `max_tokens: <target default>` injected beyond what the target declares.
  - `does not move a prompt onto a model its organization disabled`: `isModelAvailableForOrg` resolves false, so `movePromptOffModel` is not called, the result has `skipped: 1`, and `console.log` got the `NOT moved` line.
  - `prints each setting change and the price change on a dry run`: `console.log` was called with strings containing `temperature: 0.2 → (dropped)` and `price per 1M:`.
  - `prints settings unchanged when nothing changes`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the full core suite. Expected: PASS.
- [ ] **Step 5:** Commit: `fix(seed): keep prompt settings and show every change when moving off a retired model`.

### Task 5: Verify and open the PR

- [ ] **Step 1:** Run `pnpm turbo run type-check --filter=core`, then `pnpm turbo run test:run --filter=core`, then `pnpm exec biome check` and `eslint` (from `apps/core`) on the changed files. All clean.
- [ ] **Step 2:** Push the branch, named `fix/retired-model-settings-mapping`. Open a ready-for-review PR (no `--draft`, never merge) using the repo's `creating-pull-requests` skill. Body in English, with sections Summary / Root cause / Changes / Verification / Not verified. Under Not verified, name: no run against a real database; the seed's behaviour with two replicas tested with mocks only.
