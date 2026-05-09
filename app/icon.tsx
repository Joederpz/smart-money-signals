/**
 * Dynamic favicon — Next.js generates favicon at build/runtime from this.
 * Replaces the default Vercel favicon with a branded gradient eagle/circle.
 */
import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          fontSize: 22,
          background: "linear-gradient(135deg, #7c5cff 0%, #22d3ee 100%)",
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#0a0a0f",
          fontWeight: 900,
          letterSpacing: -1
        }}
      >
        ⚡
      </div>
    ),
    { ...size }
  );
}
