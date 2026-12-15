# Add OpenAI's current GPT-6 models to the registry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The OpenAI registry matches OpenAI's published state as of 2026-12-15:
- every current text model can be selected and is billed correctly;
- the models OpenAI shuts down on 2027-01-14 carry that date, so customers are warned;
- replacements of already-retired models match the successors OpenAI names.

**Architecture:** Registry entries only, in `apps/core/src/ai/models/vendors/openai.ts`. The deploy's `syncModels` seed inserts new registry models into Postgres and rewrites prices on every deploy, so no migration is needed.

**Tech Stack:** TypeScript, Vitest.

**Spec:** follow-up listed in `docs/superpowers/specs/2026-12-13-background-worker-design.md`, section "Follow-ups from the v1.13.3 move".

## Global Constraints

- **Facts come from OpenAI's developer pages only:** `https://developers.openai.com/api/docs/models` and the per-model pages `…/models/<id>`, `https://developers.openai.com/api/docs/pricing` and `https://developers.openai.com/api/docs/deprecations`. Not `openai.com/api/pricing`, which now shows only ChatGPT plans. Every value written (price per 1M tokens for input, output, cached input and cache write; context window; max output; reasoning-effort levels and default; verbosity; temperature support) needs a source URL in the PR body. A value the pages do not state is left out, as the existing entries do (see the GPT-6 comment above `gpt-6-astra`). It is never guessed.
- Follow the existing entries' shape exactly: `model(...).displayName().description().pricing({prompt, completion, cacheRead?, cacheWrite?}).limits(context, maxOutput).reasoningEffort(levels, default)…build()`.
- Replacements are product decisions. They are fixed in Task 3 below; do not change any others.
- Tests via `pnpm turbo run test:run --filter=core`. Format with Biome.

## Review Focus

1. **A model name that differs from OpenAI's API id,** for example a dated snapshot vs an alias. Use the exact API model id that OpenAI's model page lists for API calls.
2. **Long-context pricing tiers** (GPT-6 bills prompts over 272K differently). The registry holds the short-context price. Say so in a comment, as the existing GPT-6 entries do.
3. **A model that is preview, deprecated or not generally available.** It is not added, or is added with its `.deprecated(date)` if OpenAI has already announced a date.

---

### Task 1: Research (done 2026-12-15, re-check before writing)

Research found the following on OpenAI's developer pages. Re-open each model page once before writing its entry, and use the page's values if they differ.

| id | prompt / completion / cacheRead / cacheWrite | limits | reasoning effort |
|---|---|---|---|
| `gpt-6.3-astra` | 8 / 40 / 0.40 / 10 | 1,050,000 / 128,000 | low, medium, high, xhigh, max; default not stated → use `medium` with the existing comment |
| `gpt-6.2-astra` | 8 / 40 / 0.40 / 10 | 1,050,000 / 128,000 | levels not stated, `none` rejected → same as 6.3 Astra, comment that the page states no list |
| `gpt-6.2-sol` | 2 / 10 / 0.10 / 2.50 | 1,050,000 / 128,000 | levels not stated, `none` rejected → low…max, default medium, with comment |
| `gpt-6.1-terra` | 1 / 5 / 0.05 / 1.25 | 1,050,000 / 128,000 | none, low, medium, high, xhigh, max; default medium |
| `gpt-6-sol` | 2 / 10 / 0.20 / 2.50 | 1,050,000 / 128,000 | none…max, default medium |

- None of these pages state verbosity or temperature, so declare neither, as the existing GPT-6 entries do.
- Cache write is the 30-minute retention price.
- `gpt-5.4-pro` and `gpt-5.2-pro` are Responses-API-only. Add them only if `apps/core/src/ai/providers/openai` sends that model family through the Responses API. Otherwise list them in the PR as not added, with the reason.
- `gpt-5.6-sol`: add `cacheRead: 0.5, cacheWrite: 6.25`, and remove the November-2026 promotion sentence from its description.

### Task 2: Add the entries

**Files:**
- Modify: `apps/core/src/ai/models/vendors/openai.ts`. Insert in family order next to the existing `gpt-6*` entries.
- Test: `apps/core/src/ai/models/*.test.ts`. The existing registry tests must keep passing.

- [ ] **Step 1: Write a failing test** in `apps/core/src/ai/models/pricing.test.ts`, or the registry test file that already asserts per-model prices: `lists <id> at OpenAI's published price`, asserting `promptPrice`/`completionPrice` (and `cacheReadPrice`/`cacheWritePrice` where published) for each new model, with the values from Task 1.
- [ ] **Step 2:** Run. Expected: FAIL, model not found.
- [ ] **Step 3:** Add the entries.
- [ ] **Step 4:** Run the full core suite and `pnpm turbo run type-check --filter=core`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(models): add <list> from OpenAI`.

### Task 3: Shutdown dates and replacements

**Files:**
- Modify: `apps/core/src/ai/models/vendors/openai.ts`.
- Modify: `apps/core/src/ai/models/lifecycle.test.ts`, only if a listed expectation changes.

Source: the deprecations page, OpenAI's announcement of 2026-10-01.
- [ ] **Step 1:** Mark the four models deprecated:
  - `gpt-4o` → `.deprecated("2027-01-14", "gpt-6.1-terra")`
  - `gpt-4.1` → `.deprecated("2027-01-14", "gpt-6.1-terra")`
  - `gpt-4o-mini` → `.deprecated("2027-01-14", "gpt-6-luna")`
  - `gpt-4.1-mini` → `.deprecated("2027-01-14", "gpt-6-luna")`

  OpenAI names `gpt-6-luna` for all four. The product owner's call is Terra for the two full models, because Luna is a tier below. Say both in a comment.
- [ ] **Step 2:** Point the retired entries at the successors OpenAI names. Their prompts were already moved in v1.13.3, so this changes only the suggestion shown and any prompt still on them:
  - `gpt-5` and `o3` → `gpt-6.2-sol`
  - `gpt-5-pro` and `o3-pro` → `gpt-6.2-sol`
  - `gpt-5-mini` → `gpt-6.1-terra`
  - `gpt-4.1-nano` → `gpt-5.6-luna`
  - `o4-mini` → `gpt-5.6-terra`
  - `o3-mini` → `gpt-5.6-sol`
  - `gpt-5-nano` stays `gpt-6-luna`.
- [ ] **Step 3:** If the migration-mapping plan's downgrade guard has landed on `main`, run it. Any entry it now flags gets `{ allowDowngrade: true }` with a comment, or a replacement that passes. Report which.
- [ ] **Step 4:** Full core suite and type-check. Expected: PASS. Commit: `feat(models): record OpenAI's 2027-01-14 shutdowns and its named successors`.

### Task 4: PR

- [ ] Push the branch, named `feat/openai-gpt-6-2-models`. Open a ready-for-review PR (never draft, never merge) using the `creating-pull-requests` skill. Include a table of every value with its source URL, and the 2027-01-14 shutdown under `### ⚠️` in the body. Under Not verified: no live call to OpenAI with these models (no key).
