/**
 * Signal commentary — short plain-English explanation for traders.
 *
 * Uses Claude (Haiku) when ANTHROPIC_API_KEY is set, otherwise falls back
 * to a deterministic rule-based template. Rule-based output is good enough
 * to ship; LLM adds nuance + voice.
 *
 * Output: 1-2 sentence verdict the user can act on.
 */
import Anthropic from "@anthropic-ai/sdk";
import { assessRisk } from "./risk";

export type CommentaryInput = {
  symbol: string;
  buyer_count: number;
  combined_volume_usd: number;
  score: number;
  liquidity?: number | null;
  marketCap?: number | null;
  topHolderPct?: number | null;
  v24hUSD?: number | null;
  buyer_ranks?: number[];
  pnl_pct?: number | null;
};

export async function generateCommentary(input: CommentaryInput): Promise<string> {
  // Priority order:
  // 1. Grok (xAI) — X-native, on-brand for the Birdeye/X ecosystem
  // 2. Anthropic Claude — fallback if Grok fails
  // 3. Groq Llama — fallback if Anthropic fails
  // 4. Rule-based template — final fallback if all LLMs fail
  if (process.env.XAI_API_KEY) {
    try {
      return await grokCommentary(input);
    } catch (e) {
      console.error("Grok commentary failed, trying Anthropic:", e);
    }
  }
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      return await anthropicCommentary(input);
    } catch (e) {
      console.error("Anthropic commentary failed, trying Groq:", e);
    }
  }
  if (process.env.GROQ_API_KEY) {
    try {
      return await groqCommentary(input);
    } catch (e) {
      console.error("Groq commentary failed, falling back to rules:", e);
    }
  }
  return ruleCommentary(input);
}

const SYSTEM_PROMPT =
  "You are a sharp on-chain analyst writing terse commentary for crypto traders. Two sentences max. Mention concrete numbers. No fluff, no emoji, no hedging language like 'could' or 'might'. State conclusions directly.";

function buildUserPrompt(x: CommentaryInput): string {
  const risk = assessRisk(x);
  const topRanks = x.buyer_ranks?.slice().sort((a, b) => a - b).slice(0, 3) || [];
  return `Solana token signal: $${x.symbol}.

${x.buyer_count} top-PnL wallets bought this in the last 60 minutes (combined volume $${Math.round(x.combined_volume_usd).toLocaleString()}). Top buyer ranks: ${topRanks.join(", ") || "n/a"}.

Liquidity: $${x.liquidity?.toLocaleString() || "?"}. Market cap: $${x.marketCap?.toLocaleString() || "?"}. 24h volume: $${x.v24hUSD?.toLocaleString() || "?"}. Top-10 holders: ${x.topHolderPct?.toFixed(0) ?? "?"}%. Risk tier: ${risk.tier}.${x.pnl_pct != null ? ` Up ${x.pnl_pct.toFixed(1)}% since signal.` : ""}

Write 2 sentences a trader should read in 5 seconds.`;
}

async function grokCommentary(x: CommentaryInput): Promise<string> {
  // xAI uses an OpenAI-compatible chat completions API.
  const res = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.XAI_API_KEY}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: "grok-4-fast-non-reasoning",
      max_tokens: 180,
      temperature: 0.4,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(x) }
      ]
    })
  });
  if (!res.ok) throw new Error(`xAI ${res.status}: ${await res.text().catch(() => "")}`);
  const j = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  return (j.choices?.[0]?.message?.content || "").trim() || ruleCommentary(x);
}

async function anthropicCommentary(x: CommentaryInput): Promise<string> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });
  const msg = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 180,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserPrompt(x) }]
  });
  const block = msg.content[0];
  if (block.type !== "text") return ruleCommentary(x);
  return block.text.trim();
}

async function groqCommentary(x: CommentaryInput): Promise<string> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      max_tokens: 180,
      temperature: 0.4,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(x) }
      ]
    })
  });
  if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text().catch(() => "")}`);
  const j = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  return (j.choices?.[0]?.message?.content || "").trim() || ruleCommentary(x);
}

function ruleCommentary(x: CommentaryInput): string {
  const risk = assessRisk(x);
  const sentences: string[] = [];

  // Sentence 1: who's buying
  const conviction =
    x.buyer_count >= 4 ? "strong" : x.buyer_count >= 3 ? "notable" : "early";
  const volStr =
    x.combined_volume_usd >= 10000
      ? `$${Math.round(x.combined_volume_usd / 1000)}k`
      : `$${Math.round(x.combined_volume_usd).toLocaleString()}`;
  sentences.push(
    `${conviction.charAt(0).toUpperCase() + conviction.slice(1)} accumulation: ${x.buyer_count} top-PnL Solana wallets bought ${volStr} of $${x.symbol} in the last hour.`
  );

  // Sentence 2: risk read
  if (risk.tier === "rug") {
    sentences.push(
      `Heavy rug-tier setup — ${risk.reasons.join(", ").toLowerCase()}. Watch only.`
    );
  } else if (risk.tier === "risky") {
    sentences.push(
      `Risky structure (${risk.reasons[0]?.toLowerCase() || "thin support"}). Treat as a quick scalp at best.`
    );
  } else if (risk.tier === "caution") {
    sentences.push(
      x.pnl_pct != null && x.pnl_pct > 0
        ? `Already up ${x.pnl_pct.toFixed(0)}% since signal — late entries pay PvP risk.`
        : `Caution on size — ${risk.reasons[0]?.toLowerCase() || "moderate liquidity"}.`
    );
  } else {
    sentences.push(
      x.liquidity && x.liquidity >= 100_000
        ? `Liquidity at $${Math.round(x.liquidity / 1000)}k makes this the cleanest setup in the feed.`
        : `Solid structure relative to recent signals.`
    );
  }

  return sentences.join(" ");
}
