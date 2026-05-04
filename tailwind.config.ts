import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0a0a0f",
        panel: "#11111a",
        panel2: "#161622",
        border: "#22222e",
        text: "#e7e7ee",
        muted: "#8a8a99",
        accent: "#7c5cff",
        accent2: "#22d3ee",
        green: "#22c55e",
        red: "#ef4444",
        amber: "#f59e0b"
      },
      fontFamily: {
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"]
      },
      keyframes: {
        scroll: {
          "0%": { transform: "translateX(0)" },
          "100%": { transform: "translateX(-50%)" }
        },
        pulse2: {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.4" }
        },
        shimmer: {
          "0%": { backgroundPosition: "200% 0" },
          "100%": { backgroundPosition: "-200% 0" }
        }
      },
      animation: {
        scroll: "scroll 60s linear infinite",
        pulse2: "pulse2 2s ease-in-out infinite",
        shimmer: "shimmer 8s ease-in-out infinite"
      }
    }
  },
  plugins: []
};
export default config;
