"use client";
import { useState } from "react";

export function InfoTip({ text }: { text: string }) {
  const [show, setShow] = useState(false);
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      <span className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full border border-border text-[9px] text-muted hover:text-accent">
        ?
      </span>
      {show && (
        <span
          className="absolute bottom-full left-1/2 z-50 mb-1.5 -translate-x-1/2 whitespace-pre-line rounded-md border border-border bg-panel px-2.5 py-1.5 text-[11px] font-normal leading-snug text-text shadow-lg"
          style={{ width: "max-content", maxWidth: 240 }}
        >
          {text}
        </span>
      )}
    </span>
  );
}
