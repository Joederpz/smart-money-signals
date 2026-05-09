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
  // Holder retention data — Birdeye Token Holder Chart API surfaces these.
  // Holder accumulation often leads price; mention when notable.
  holderCount?: number | null;
  holderDelta24h?: number | null;
  holderDeltaPct24h?: number | null;
  // For stealth-accumulation signals — pattern is "holders rising, price flat"
  kind?: "buy" | "sell" | "stealth" | "graduation" | "bleed";
  stealthGrowthPct?: number | null;
  stealthOldHolders?: number | null;
  stealthCurrentHolders?: number | null;
};

export type Provider = "Grok" | "Claude" | "Groq" | "Rule-based";

export async function generateCommentary(input: CommentaryInput): Promise<string> {
  return (await generateCommentaryDetailed(input)).text;
}

/**
 * Same as generateCommentary but also reports which provider produced the text.
 * Used by the API + UI so we can label "Grok read" / "Claude read" accurately
 * instead of guessing from env-var presence.
 */
export async function generateCommentaryDetailed(input: CommentaryInput): Promise<{ text: string; provider: Provider }> {
  // Priority order:
  // 1. Grok (xAI) — X-native, on-brand for the Birdeye/X ecosystem
  // 2. Anthropic Claude — fallback if Grok fails
  // 3. Groq Llama — fallback if Anthropic fails
  // 4. Rule-based template — final fallback if all LLMs fail
  if (process.env.XAI_API_KEY) {
    try {
      const text = await grokCommentary(input);
      if (text) return { text, provider: "Grok" };
    } catch (e) {
      console.error("Grok commentary failed, trying Anthropic:", e);
    }
  }
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const text = await anthropicCommentary(input);
      if (text) return { text, provider: "Claude" };
    } catch (e) {
      console.error("Anthropic commentary failed, trying Groq:", e);
    }
  }
  if (process.env.GROQ_API_KEY) {
    try {
      const text = await groqCommentary(input);
      if (text) return { text, provider: "Groq" };
    } catch (e) {
      console.error("Groq commentary failed, falling back to rules:", e);
    }
  }
  return { text: ruleCommentary(input), provider: "Rule-based" };
}

const SYSTEM_PROMPT =
  "You are a sharp on-chain analyst writing terse commentary for crypto traders. Two sentences max. Mention concrete numbers. No fluff, no emoji, no hedging language like 'could' or 'might'. State conclusions directly. When holder retention data is provided, weight it heavily — holder growth precedes price (price charts don't show accumulation, holder retention does).";

function buildUserPrompt(x: CommentaryInput): string {
  const risk = assessRisk(x);
  const topRanks = x.buyer_ranks?.slice().sort((a, b) => a - b).slice(0, 3) || [];

  // Stealth signals get their own framing — there's no buyer cluster to discuss,
  // the holder growth IS the signal. Lean into Birdeye's holder-retention thesis.
  if (x.kind === "stealth") {
    const oldH = x.stealthOldHolders;
    const newH = x.stealthCurrentHolders;
    const growth = x.stealthGrowthPct;
    const growthLine =
      typeof oldH === "number" && typeof newH === "number" && typeof growth === "number"
        ? `Holders went from ${oldH.toLocaleString()} to ${newH.toLocaleString()} (+${growth.toFixed(1)}%)`
        : `Holder count rising fast`;

    // ONLY include data fields we actually have. Showing "?" or "$?" makes the
    // model hallucinate placeholder variables ($X, $Y, $Z) instead of writing
    // a real sentence. Better to omit unknown fields entirely.
    const factLines: string[] = [];
    if (typeof x.liquidity === "number" && x.liquidity > 0) factLines.push(`Liquidity: $${x.liquidity.toLocaleString()}`);
    if (typeof x.marketCap === "number" && x.marketCap > 0) factLines.push(`Market cap: $${x.marketCap.toLocaleString()}`);
    if (typeof x.v24hUSD === "number" && x.v24hUSD > 0) factLines.push(`24h volume: $${x.v24hUSD.toLocaleString()}`);
    if (typeof x.topHolderPct === "number") factLines.push(`Top-10 holders: ${x.topHolderPct.toFixed(0)}%`);
    factLines.push(`Risk tier: ${risk.tier}`);
    const factsBlock = factLines.length ? factLines.join(". ") + "." : "Token is too fresh for Birdeye to have indexed price/liquidity data yet — holder growth is the only available signal.";

    return `Solana stealth-accumulation signal: $${x.symbol}.

${growthLine} while price stayed flat — no smart-money cluster has fired yet. This is exactly the pattern Birdeye's Token Holder Chart API surfaces: holder retention leading price.

${factsBlock}

Write exactly 2 sentences for a trader. Frame this as an early-entry opportunity. Reference ONLY the holder count and growth rate plus any fact line above — DO NOT invent or use placeholder variables like $X or $Y for unknown fields. If a field is not given, simply do not mention it.`;
  }

  // Buy/sell cluster signal — include holder data when it adds context.
  const holderLine =
    typeof x.holderCount === "number"
      ? typeof x.holderDeltaPct24h === "number" && Math.abs(x.holderDeltaPct24h) >= 1
        ? ` Holder count ${x.holderCount.toLocaleString()} (${x.holderDeltaPct24h >= 0 ? "+" : ""}${x.holderDeltaPct24h.toFixed(1)}% / 24h — ${x.holderDeltaPct24h > 0 ? "adoption accelerating" : "holders bleeding"}).`
        : ` Holder count ${x.holderCount.toLocaleString()}.`
      : "";

  return `Solana token signal: $${x.symbol}.

${x.buyer_count} top-PnL wallets bought this in the last 60 minutes (combined volume $${Math.round(x.combined_volume_usd).toLocaleString()}). Top buyer ranks: ${topRanks.join(", ") || "n/a"}.

Liquidity: $${x.liquidity?.toLocaleString() || "?"}. Market cap: $${x.marketCap?.toLocaleString() || "?"}. 24h volume: $${x.v24hUSD?.toLocaleString() || "?"}. Top-10 holders: ${x.topHolderPct?.toFixed(0) ?? "?"}%. Risk tier: ${risk.tier}.${holderLine}${x.pnl_pct != null ? ` Up ${x.pnl_pct.toFixed(1)}% since signal.` : ""}

Write 2 sentences a trader should read in 5 seconds. ${typeof x.holderCount === "number" ? "Reference the holder data when it strengthens or weakens the case." : ""}`.trim();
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
  // Defensive: empty content array would crash on msg.content[0].type.
  // Hasn't happened in practice but cheap insurance for production reliability.
  if (!msg.content || msg.content.length === 0) return ruleCommentary(x);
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
