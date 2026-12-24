/** Prices (USD) from the official pages, 9 Oct 2026 (spec §18). */
export const PRICES = {
  x: { owned_read_per_resource: 0.001, bookmark_delete_per_request: 0.005, users_me_per_request: 0.001 /* ⚠ V10: unconfirmed */ },
  openai: {
    "gpt-6-luna": { in: 0.10 / 1e6, cached: 0.01 / 1e6, out: 0.50 / 1e6 },
    // https://developers.openai.com/api/docs/models/gpt-5.4-mini (fetched 9 Oct 2026)
    "gpt-5.4-mini": { in: 0.75 / 1e6, cached: 0.075 / 1e6, out: 4.5 / 1e6 },
    // GPT-6 Sol tier (models.dev snapshot, 10 Oct 2026): $2 / $0.20 cached / $10 per M
    "gpt-6-sol": { in: 2 / 1e6, cached: 0.2 / 1e6, out: 10 / 1e6 },
    "gpt-6.1-sol": { in: 2 / 1e6, cached: 0.2 / 1e6, out: 10 / 1e6 },
  } as Record<string, { in: number; cached: number; out: number }>,
  gemini: { text_per_token: 0.20 / 1e6, per_image: 0.00012 },
  typesafe: { in: 0.042 / 1e6 },
};

/** AI cost per new post from the cost model (§18): Gemini + Luna caption + Luna decision + Jev. */
export const AI_PER_POST = 0.000622;

export function openaiCost(model: string, usage: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | undefined) {
  const p = PRICES.openai[model] ?? PRICES.openai["gpt-6-luna"];
  const inTok = usage?.input_tokens ?? 0;
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
  const out = usage?.output_tokens ?? 0;
  return (inTok - cached) * p.in + cached * p.cached + out * p.out;
}

/** Gemini embedContent doesn't always report usage; estimate text tokens as chars/4 when it doesn't. */
export function geminiCost(textTokens: number, images: number) {
  return textTokens * PRICES.gemini.text_per_token + images * PRICES.gemini.per_image;
}

export const typesafeCost = (inputTokens: number) => inputTokens * PRICES.typesafe.in;
