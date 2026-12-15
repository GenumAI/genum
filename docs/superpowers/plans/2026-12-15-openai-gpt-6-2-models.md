# Add OpenAI's current GPT-6 models to the registry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every OpenAI text model that is currently available and missing from Genum's registry can be selected and is billed correctly. This starts with `gpt-6.2-sol` and `gpt-6.1-terra`, which OpenAI named as successors to the models it shut down on 2026-12-11.

**Architecture:** Registry entries only, in `apps/core/src/ai/models/vendors/openai.ts`. The deploy's `syncModels` seed inserts new registry models into Postgres and rewrites prices on every deploy, so no migration is needed.

**Tech Stack:** TypeScript, Vitest.

**Spec:** follow-up listed in `docs/superpowers/specs/2026-12-13-background-worker-design.md`, section "Follow-ups from the v1.13.3 move".

## Global Constraints

- **Facts come from OpenAI's own pages only:** `https://developers.openai.com/api/docs/models`, the per-model pages, `https://openai.com/api/pricing/` and `https://developers.openai.com/api/docs/deprecations`. Every value written (price per 1M tokens for input, output, cached input and cache write; context window; max output; reasoning-effort levels and default; verbosity; temperature support) needs a source URL in the PR body. A value the pages do not state is left out, as the existing entries do (see the GPT-6 comment above `gpt-6-astra`). It is never guessed.
- Follow the existing entries' shape exactly: `model(...).displayName().description().pricing({prompt, completion, cacheRead?, cacheWrite?}).limits(context, maxOutput).reasoningEffort(levels, default)…build()`.
- **Do not change any `.retired()`/`.deprecated()` replacement** in this plan. That changes what the seed migration does and is a product decision.
- Tests via `pnpm turbo run test:run --filter=core`. Format with Biome.

## Review Focus

1. **A model name that differs from OpenAI's API id,** for example a dated snapshot vs an alias. Use the exact API model id that OpenAI's model page lists for API calls.
2. **Long-context pricing tiers** (GPT-6 bills prompts over 272K differently). The registry holds the short-context price. Say so in a comment, as the existing GPT-6 entries do.
3. **A model that is preview, deprecated or not generally available.** It is not added, or is added with its `.deprecated(date)` if OpenAI has already announced a date.

---

### Task 1: Find what is missing

- [ ] **Step 1:** Fetch OpenAI's models page and its deprecations page. List every current text/chat model available through the Chat Completions or Responses API (not audio, image, embedding, moderation or realtime). Mark each one as already in `openai.ts` or missing.
- [ ] **Step 2:** For each missing model, record every field from Global Constraints with its source URL, in the task report. If `gpt-6.2-sol` or `gpt-6.1-terra` cannot be confirmed on OpenAI's pages, report that and stop for that model.

### Task 2: Add the entries

**Files:**
- Modify: `apps/core/src/ai/models/vendors/openai.ts`. Insert in family order next to the existing `gpt-6*` entries.
- Test: `apps/core/src/ai/models/*.test.ts`. The existing registry tests must keep passing.

- [ ] **Step 1: Write a failing test** in `apps/core/src/ai/models/pricing.test.ts`, or the registry test file that already asserts per-model prices: `lists <id> at OpenAI's published price`, asserting `promptPrice`/`completionPrice` (and `cacheReadPrice`/`cacheWritePrice` where published) for each new model, with the values from Task 1.
- [ ] **Step 2:** Run. Expected: FAIL, model not found.
- [ ] **Step 3:** Add the entries.
- [ ] **Step 4:** Run the full core suite and `pnpm turbo run type-check --filter=core`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(models): add <list> from OpenAI`.

### Task 3: PR

- [ ] Push the branch, named `feat/openai-gpt-6-2-models`. Open a ready-for-review PR (never draft, never merge) using the `creating-pull-requests` skill. Include a table of every value with its source URL. Under Not verified: no live call to OpenAI with these models (no key).
