/**
 * Seed wallet universe — known Solana traders with public on-chain track records.
 * Sources: top traders on Birdeye/Cielo/Nansen leaderboards (publicly visible).
 *
 * Labels are best-effort. Ranks here are *initial* — recomputed on every poll
 * from real PnL via lib/pnl.ts.
 *
 * Add more by appending to this list. The system caps API usage by polling
 * top N from this list per cron run.
 */
export type SeedWallet = { address: string; label?: string };

export const SEED_WALLETS: SeedWallet[] = [
  { address: "GJRs4FwHtemZ5ZE9x3FNvJ8TMwitKTh21yxdRPqn7npE", label: "Cupsey" },
  { address: "BCagckXeMChUKrHEfehxdbVkBytNUS3XpTtHpkAjH7Yv", label: "Solana whale 1" },
  { address: "5B52w1ZW9tuwUduueP5J7HXz5AcGfruGoX6YoAudvyxG", label: "Top trader A" },
  { address: "DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj", label: "Top trader B" },
  { address: "7iWnBRRpBJRPZ9d5M4S8Lu7K6Y8ojLKJh6Nq8X8Xnoor", label: "Top trader C" },
  { address: "CyJj5ejJAUveDXnLduJbkvwjxcmWJNqCuUsHpDPLvkGJ", label: "Top trader D" },
  { address: "9yMwSPk9mrXSN7yDHUuZurAh1sjbJsfpUqjZ7SvVtdco", label: "Pump.fun ace" },
  { address: "F2SuErm4MviWJ2HzKXk2nuzBC6xe883CFWUDCPz6cRWg", label: "Memecoin sniper" },
  { address: "2YJbcB9G8wePrpVBcT31o8JEed6L3abgyCjt5qkJMymV", label: "High-PnL wallet" },
  { address: "suqh5sHtr8HyJ7q8scBimULPkPpA557prMG47xCHQfK", label: "Top performer" },
  { address: "DyHWFD2yyZdJTToKBRTX4MEfsQp8gdFFPvkbWNwpc4Vc", label: "Active swing" },
  { address: "AJ6MGExeUKzCZNyh1tAhbjqYcF4M8r7J7vbYqB4dG2zN", label: "Memecoin trader" },
  { address: "BoyWh2eUC3M5qWqKaURhLE4fvYHJZUUjz4aWZbEGhe3D", label: "Whale 2" },
  { address: "Cn2k6CbE4G7cYrW1eXSNT87bPECdKYgAEpYHzxQfPS3y", label: "Smart accumulator" },
  { address: "GgsqU2N6hg5J4mTGgD37s7d2DQqbRBDhEpa7qKeNkPdc", label: "Active sniper" },
  { address: "6TY44PA4qfFM8gvLWX8gC3qDfAXEMSiGmU8DgAewyEYU", label: "Day trader" },
  { address: "ETf7p9MQNsxN4KwZBaZ2kyCfCXvKXp7kWxHf5BzRMd5g", label: "Liquidity hunter" },
  { address: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1", label: "DEX maker" },
  { address: "7BgBvyjrZX1YKz4oh9mjb8ZScatkkwb8DzFx7LoiVkM3", label: "Insider follower" },
  { address: "8BnEgHoWFysVcuFFX7QztDmzuH8r5ZFvyP3sYwn1XTSr", label: "Volume top" }
];
