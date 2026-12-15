# Long-context pricing tiers — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A run whose prompt is longer than a model's long-context threshold is billed, and charged against Genum quota, at the vendor's long-context rates instead of the short-context ones.

**Architecture:**
- A `PriceModifier` today is `() => ListedPrices` and cannot see the prompt. It becomes `(ctx: PriceContext) => ListedPrices`, where `ctx` carries the run's input token count and the billing time.
- `getEffectivePrices(model, ctx)` passes the context through.
- `run.ts` already knows the token counts when it bills (`calculateCost(completion.tokens, …)` at about line 248), so it builds the context from them.
- A small helper builds a "base below N tokens, multiplied above" modifier.
- Existing time-of-day modifiers (DeepSeek, Gemini's dated promotion) ignore the token count and keep working.

**Tech Stack:** TypeScript, Vitest.

**Spec:** follow-up raised by the product owner on 2026-12-15. The registry comment at `apps/core/src/ai/models/vendors/openai.ts:299` says "prompts over 272K input tokens bill at 2x input and cache rates and 1.5x output. The registry holds one price per field, the short-context one". `anthropic.ts:161-163` documents the same gap for Claude Haiku 5.5 and Gemini 2.5 Pro.

## Global Constraints

- **Rates come from vendor pages only, with a URL in the PR:**
  - OpenAI GPT-6 family: over 272K input tokens, 2x prompt, cacheRead and cacheWrite, and 1.5x completion. Per model page, e.g. `https://developers.openai.com/api/docs/models/gpt-6-luna`.
  - Anthropic Claude Haiku 5.5: over 100K input tokens, 5x everything (`anthropic.ts:161`). Re-check on Anthropic's pricing page.
  - Google Gemini 2.5 Pro: the tier above 200K tokens, from `https://ai.google.dev/gemini-api/docs/pricing`.
  - A rate the page does not state is not modelled. Leave the existing "not modelled" comment.
- **"Input tokens" for the threshold is the full prompt:** uncached input plus cache read plus cache write. That is `tokens.in` in `calculateCost`'s `tokens` argument; confirm against `calculateCost` and `TokenUsage` in `apps/core/src/ai/providers/index.ts:84`. The tier applies to the **whole** request, not to the tokens above the threshold, as both OpenAI and Anthropic bill it.
- The model row's stored `promptPrice`/`completionPrice`, which the UI shows, stays the short-context price.
- Tests via `pnpm turbo run test:run --filter=core`. Format with Biome. No dependency changes.

## Review Focus

1. **A prompt of exactly the threshold,** e.g. 272,000 tokens. It is billed at the base rate. Only tokens **above** the threshold switch tiers (`>`, not `>=`), matching "over 272K".
2. **A DeepSeek run.** It still gets the peak or off-peak rate by time, unaffected by token count.
3. **A model without a modifier and outside the registry** (custom provider). It is billed exactly as before.
4. **A run whose usage reports no tokens** (`tokens.in` 0 or undefined). The base rate applies, with no NaN.
5. **Quota charge.** `chargeQuota` receives the long-context total, because it uses `cost.total`.

---

### Task 1: Price context through the pricing engine

**Files:**
- Modify: `apps/core/src/ai/models/builder.ts`, the `PriceModifier` type at about line 33.
- Modify: `apps/core/src/ai/models/pricing.ts`, `getEffectivePrices`.
- Modify: `apps/core/src/ai/models/vendors/deepseek.ts` and `apps/core/src/ai/models/vendors/gemini.ts`, the existing modifiers' signatures.
- Modify: `apps/core/src/ai/runner/run.ts:248-253`.
- Test: `apps/core/src/ai/models/pricing.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export type PriceContext = { at: Date; inputTokens: number };
  export type PriceModifier = (ctx: PriceContext) => ListedPrices;
  export function getEffectivePrices(model: PricedModel, ctx?: Partial<PriceContext>): Prices;
  // missing ctx fields default to { at: new Date(), inputTokens: 0 }
  export function longContextPricing(
    base: ListedPrices,
    above: number,
    factor: { prompt: number; completion: number; cacheRead?: number; cacheWrite?: number },
  ): PriceModifier;
  // inputTokens > above → each field × its factor (cacheRead/cacheWrite default to the prompt factor);
  // else base. Lives in builder.ts next to PriceModifier, or a new ai/models/price-modifiers.ts.
  ```
- The time-of-day modifiers use `ctx.at` instead of calling `new Date()` themselves.

- [ ] **Step 1: Write failing tests:**
  - `bills the long-context tier only above the threshold`: with `longContextPricing({prompt:0.1,completion:0.5,cacheRead:0.01,cacheWrite:0.125}, 272_000, {prompt:2,completion:1.5})`, `inputTokens: 272_000` gives the base prices, and `272_001` gives `{prompt:0.2, completion:0.75, cacheRead:0.02, cacheWrite:0.25}`.
  - `keeps time-of-day pricing independent of tokens`: a DeepSeek model at a fixed peak `at` returns the peak rate for both 1,000 and 500,000 tokens.
  - `defaults a missing context to now and zero tokens`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. In `run.ts`, pass `{ at: new Date(), inputTokens: <full prompt tokens from completion.tokens> }`.
- [ ] **Step 4:** Run the full core suite. Expected: PASS. The existing DeepSeek and Gemini pricing tests pass unchanged, or only their call shape changes.
- [ ] **Step 5:** Commit: `feat(cost): let a model's price depend on the prompt's length`.

### Task 2: Declare the tiers in the registry

**Files:**
- Modify: `apps/core/src/ai/models/vendors/openai.ts`: every `gpt-6*` entry, i.e. `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-luna`, plus any `gpt-6*` already on `main` when you start. The comment at about line 299 changes from "not modelled" to describing the tier.
- Modify: `apps/core/src/ai/models/vendors/anthropic.ts`: `claude-haiku-5-5`, at about line 161.
- Modify: `apps/core/src/ai/models/vendors/gemini.ts`: `gemini-2.5-pro`, if its tier is confirmed.
- Test: `apps/core/src/ai/models/pricing.test.ts`.

- [ ] **Step 1: Write a failing test:** `gpt-6-luna bills a 300K-token prompt at the long-context rate`. `getEffectivePrices({vendor: OPENAI, name: "gpt-6-luna", promptPrice: 0.1, completionPrice: 0.5}, {inputTokens: 300_000})` returns prompt 0.2, completion 0.75, cacheRead 0.02, cacheWrite 0.25. Add one equivalent test for Claude Haiku 5.5 at 150,000 tokens (5x) and, if modelled, one for Gemini 2.5 Pro.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Use `.pricing(base, longContextPricing(base, threshold, factor))` on each entry.
- [ ] **Step 4:** Run the full suite and type-check. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(cost): bill GPT-6, Claude Haiku 5.5 and Gemini 2.5 Pro long prompts at their long-context rates`.

### Task 3: PR

- [ ] Push the branch, named `feat/long-context-pricing`. Open a ready-for-review PR (never draft, never merge) using the `creating-pull-requests` skill. Include a table of thresholds and factors with source URLs. Under Not verified: no comparison against a real vendor invoice.
