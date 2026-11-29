// Server-side cost ledger: append-only JSONL at web/data/ledger.jsonl plus the
// editable pricing table at web/data/pricing.json. No database, no background
// jobs — records are written on events that already happen (proxy LLM calls,
// Serper queries, task submission/estimates).

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_PRICING,
  type LedgerAggregate,
  type LedgerRecord,
  type Pricing,
} from "./cost";

const dataDir = path.resolve(process.cwd(), "data");
const ledgerPath = path.join(dataDir, "ledger.jsonl");
const pricingPath = path.join(dataDir, "pricing.json");

export async function readPricing(): Promise<Pricing> {
  try {
    const raw = await readFile(pricingPath, "utf8");
    return { ...DEFAULT_PRICING, ...(JSON.parse(raw) as Pricing) };
  } catch {
    return DEFAULT_PRICING;
  }
}

export async function writePricing(patch: Partial<Pricing>): Promise<Pricing> {
  const current = await readPricing();
  const next: Pricing = {
    llm_per_1m_tokens: { ...current.llm_per_1m_tokens, ...(patch.llm_per_1m_tokens ?? {}) },
    video_sources_per_second: {
      ...current.video_sources_per_second,
      ...(patch.video_sources_per_second ?? {}),
    },
    tts_per_1k_chars: { ...current.tts_per_1k_chars, ...(patch.tts_per_1k_chars ?? {}) },
    serper_per_1k_queries:
      patch.serper_per_1k_queries ?? current.serper_per_1k_queries,
  };
  await mkdir(dataDir, { recursive: true });
  await writeFile(pricingPath, JSON.stringify(next, null, 2), "utf8");
  return next;
}

export async function record(entry: LedgerRecord): Promise<void> {
  try {
    await mkdir(dataDir, { recursive: true });
    await appendFile(ledgerPath, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Cost tracking must never break the main flow.
  }
}

function monthStart(): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

export async function readLedger(): Promise<LedgerRecord[]> {
  try {
    const raw = await readFile(ledgerPath, "utf8");
    return raw
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LedgerRecord);
  } catch {
    return [];
  }
}

function sum(records: LedgerRecord[]) {
  const acc = { llm: 0, serper: 0, tasks: 0, total: 0 };
  for (const r of records) {
    if (r.kind === "llm") acc.llm += r.cost;
    else if (r.kind === "serper") acc.serper += r.cost;
    else acc.tasks += r.cost;
    acc.total += r.cost;
  }
  return acc;
}

export async function aggregate(): Promise<LedgerAggregate> {
  const records = await readLedger();
  const since = monthStart();
  const thisMonth = records.filter((r) => r.ts >= since);
  return {
    month: sum(thisMonth),
    allTime: sum(records),
    recordsThisMonth: thisMonth.length,
  };
}
