/**
 * Tiny console logger + append-only audit file (trades.jsonl).
 * No external deps; safe to call from anywhere.
 */
import { promises as fs } from "fs";
import path from "path";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";

function ts(): string {
  const d = new Date();
  return `${d.getUTCHours().toString().padStart(2, "0")}:${d.getUTCMinutes().toString().padStart(2, "0")}:${d.getUTCSeconds().toString().padStart(2, "0")}`;
}

export const log = {
  info: (msg: string) => console.log(`${DIM}[${ts()}]${RESET} ${msg}`),
  warn: (msg: string) => console.log(`${DIM}[${ts()}]${RESET} ${YELLOW}${msg}${RESET}`),
  error: (msg: string) => console.log(`${DIM}[${ts()}]${RESET} ${RED}${msg}${RESET}`),
  hl: (msg: string) => console.log(`${DIM}[${ts()}]${RESET} ${CYAN}${msg}${RESET}`)
};

let auditPath: string | null = null;

export async function initAudit(dataDir: string): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  auditPath = path.join(dataDir, "trades.jsonl");
}

const auditListeners: Array<(event: Record<string, unknown>) => void> = [];

/** Be told about every audit event as it's written (the dashboard uses this). */
export function onAudit(fn: (event: Record<string, unknown>) => void): void {
  auditListeners.push(fn);
}

export async function audit(event: Record<string, unknown>): Promise<void> {
  if (!auditPath) return;
  const full = { at: new Date().toISOString(), ...event };
  const line = JSON.stringify(full) + "\n";
  await fs.appendFile(auditPath, line).catch(() => {});
  for (const fn of auditListeners) {
    try {
      fn(full);
    } catch {
      // a listener must never break trading
    }
  }
}
