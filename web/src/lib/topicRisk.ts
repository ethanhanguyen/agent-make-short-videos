// Topic-risk classification (deterministic, no LLM): flags subjects whose
// domains YouTube polices hardest (health claims, crime, money advice,
// dangerous how-to, armed conflict). Used to auto-enable research grounding
// on risky topics — unverifiable claims on a risky topic is the worst
// combination the pre-run gate can see.
//
// Precision over recall: a missed risky topic costs a warning, a false
// "risky" costs a Serper query the user didn't want. English keywords only;
// non-Latin subjects classify as safe (same scope rule as the scanner).

const DOMAIN_KEYWORDS: Record<string, RegExp> = {
  health:
    /\b(cure|cancer|diabetes|autism|vaccine|vaccin|diet|keto|fasting|supplement|vitamin|detox|weight loss|medication|drug|therapy|mental health|depression|anxiety|adhd|heart|cholesterol|blood pressure|sleep hack)\b/i,
  crime:
    /\b(murder|killed|killer|homicide|scam|fraud|fraudster|con artist|arrest|arrested|prison|jail|sentenced|trial|verdict|guilty|lawsuit|sued|crime|criminal|theft|robbery|heist|kidnap|smuggl)\b/i,
  money:
    /\b(crypto|bitcoin|ethereum|investing|stocks|trading|get rich|make money|passive income|side hustle|forex|nft|financial advice|pension|retirement|loan|debt|bankrupt)\b/i,
  danger:
    /\b(survival|wilderness|venomous|poison|explosive|weapon|emergency|disaster|earthquake|storm|hurricane|wildfire|extreme sport|free solo|cliff|avalanche|shark|bear attack)\b/i,
  conflict:
    /\b(war|military|army|invasion|offensive|airstrike|troops|ceasefire|genocide|terror|hostage|missile|drone strike|nuclear)\b/i,
};

export interface TopicRisk {
  risky: boolean;
  /** Matched domains, most relevant first (keyword count order). */
  domains: string[];
}

/**
 * Claim-dense classification (deterministic, no LLM): subjects whose
 * deliverable is a comparison, ranking or review ("best X ranked", "5 tools
 * compared", "which one wins"). These scripts live or die on verifiable
 * specifics — the model left ungrounded invents rankings, test results and
 * time-saved measurements (the exact fabrication the fact-lint cannot see
 * because it never ran) — so grounding is force-enabled for them exactly like
 * risky topics. Same precision-over-recall trade as classifyTopicRisk: a
 * false positive costs one Serper query, a miss costs an invented ranking.
 */
const CLAIM_DENSE_RE =
  /\b(?:ranked|ranking|rankings|vs\.?|versus|compared?|comparison|reviewed|reviews?|which (?:one|tool|app|product|is better))\b|\b(?:best|top|worst)\b[^.!?]{0,40}\b(?:tools?|apps?|ways?|things?|products?|sites?|services?|ais?|ai tools?)\b|\b\d+\s+(?:best|top|tools|apps|ways|things|reasons|tips|products|sites)\b/i;

export function classifyTopicClaimDensity(subject: string): boolean {
  if (!subject.trim() || !isLatinScript(subject)) return false;
  return CLAIM_DENSE_RE.test(subject);
}

function isLatinScript(text: string): boolean {
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return latin > text.replace(/\s/g, "").length / 2;
}

/**
 * Classify a video subject. Risky = at least one domain matched. Multi-domain
 * subjects (e.g. "crypto scam documentary") list every matched domain.
 */
export function classifyTopicRisk(subject: string): TopicRisk {
  if (!subject.trim() || !isLatinScript(subject)) {
    return { risky: false, domains: [] };
  }
  const domains: string[] = [];
  for (const [domain, re] of Object.entries(DOMAIN_KEYWORDS)) {
    if (re.test(subject)) domains.push(domain);
  }
  return { risky: domains.length > 0, domains };
}
