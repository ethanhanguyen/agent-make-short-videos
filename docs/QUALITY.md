# Video quality guide

Ranked by impact. The script and the footage matter ~10× more than render settings.

## 1. The script is the product

- **Never blind-render.** Use the script co-pilot: generate → read → edit → render. 30 seconds of editing beats any render tweak.
- **Three modes.** *Narrative story* (default) replaces the engine's generic prompt with a story
  contract — mandatory beats (Hook → Setup → Rising action → Climax/twist → Resolution+payoff),
  one visible scene per paragraph, 40–80 words per beat. *Ranking/listicle* enforces the ranking
  contract — count + criterion in the hook, named entries with concrete verdicts in visible order,
  #1 payoff — for "best/ranked/vs" topics, which the story contract turns into anecdote mush.
  *Explainer* keeps the classic topic-summary behavior for non-story content. Mode routing is
  automatic in both directions: discovery ideas carry a content-shape `type`, and manually typed
  topics are classified claim-dense client-side — both switch the script mode for you (an explicit
  picker choice always wins and is never re-routed).
- **First 3 seconds decide retention.** Put a hook in the first sentence — the ✨ Improve topic button generates one (`hook`). The co-pilot flags a weak (over-long) opening sentence automatically.
- **Length gate**: the co-pilot continuously checks the script against the 40–90 s spoken window
  (Shorts/Reels/TikTok sweet spot), paragraph-vs-beat count, and per-beat word budget — issues
  appear live under the script box while you edit. They are advisory, never blockers.
- Steer tone via *Script prompt override* in Advanced options, e.g.
  `punchy hooks, short sentences, second person, no filler, one idea per sentence`.
- **Cost routing**: fast models (glm-5.3-flash) are ideal for terms/ideation; if your gateway offers a stronger model, use it for the script step — that's where quality is decided.

## 1b. Monetization safety (the "inauthentic content" guard)

YouTube demonetizes or removes channels for what the video *looks like* and *claims*, not the topic. The pipeline now guards both, in layers:

- **Channel persona** (Settings → Channel persona): structured — *voice* (mechanical style rules like "sentences under 12 words, present tense", not adjectives), *3+ standing takes* (the save gate refuses weaker personas), and a *signature sign-off*. Injection is verified, not assumed: the scanner checks that ≥1 take actually surfaced (paraphrase-tolerant match) and that the signature closed the script; the LLM audit's `voice` category names sentences that still read faceless.
- **Channel-similarity preflight** (submit time): the new script's 4-gram shingles are compared against the channel's recent scripts (task index). Above the overlap threshold, or on a repeated hook opening, the submit warns (or blocks — a Settings choice) with the offending prior task named. This is the automated counter to the corpus-level "template farm" pattern; re-edits exclude their own source task.
- **Auto-grounding on risky + claim-dense topics**: two deterministic classifiers force-enable research grounding when the user leaves the toggle on "auto" — the risky classifier (deterministic keywords: health/crime/money/danger/conflict) and the claim-dense classifier (rankings, comparisons, reviews — "best AI tools ranked"). Both classes live or die on verifiable specifics; an ungrounded model invents them instead. The create page labels when auto-grounding kicked in. Claim-dense topics also search the applied discovery idea's keyword as a second grounding lane.
- **Prompt-level rules** (system layer, never droppable): banned AI-tell lexicon (delve, tapestry, "it's not X, it's Y", filler transitions like "here is where it gets interesting"…), the anti-fabrication rule (never present invented specifics as real measurements — no invented "I tested X for N days" or "saved me N hours"), health claims framed as history/belief only, no step-by-step harm instructions, "alleged" on unproven claims.
- **Deterministic scanner** (`src/lib/scriptSafety.ts`): runs on every generation, every edit (live, client-side) and every submit (server hard gate). Style hits warn; *policy* hits (medical cures, dangerous mixes, weapons how-tos) **block the render** with the fix named. Story framing ("doctors tried to cure her") is deliberately not flagged.
- **Fact lint**: with research grounding on, every year/number/proper noun in the script must appear in the research pack — an unmatched claim is exactly where the model invented a specific. Warnings name the spot. **Without** grounding, a narrower fabricated-persona lint takes over: "I tested X for N days" / "saved me N hours a week" patterns are flagged as invented measurements (this is the gate that catches the ungrounded experiment story).
- **LLM policy audit**: one soft-verdict pass (ok/warn + categorized findings) when the deterministic scan is clean. Its `fabricated` category (invented personal experiments) feeds back into the generation loop: it triggers one revise round even at a passing score, with the audit's suggested rewrite injected as the fix list.
- **Script review panel**: one consolidated severity-ordered list (blocking → structure → title promise → facts → writing tells → opinion audit) instead of four stacked alert boxes; the scorecard score renders inline, and a clean script says so explicitly. Title-promise warnings (hook overlap, an undelivered "ranked") are computed live on every edit — a failing dimension is never invisible behind its number.
- **Title ↔ hook check**: generated titles are linted against the script's hook — a title the video doesn't deliver is a "deceptive practices" strike. Warnings appear next to the metadata.
- **Upload checklist** (task card): synthetic-content disclosure (TTS voice = yes), footage/music provenance reminders. AI-generated BGM is safe to monetize; local `resource/songs` tracks are not license-verified — prefer generated music.

## 2. Footage that matches the words

- **"Match visuals to script order"** (on by default) → the engine generates terms in narration
  order, downloads per term in sequence, and forces **sequential** concat — visuals follow the
  story instead of random order. The biggest coherence win. Turning it off restores the classic
  random-concat behavior.
- **Beat-aligned terms** (on by default): exactly one visual search term per script paragraph,
  in story order — each beat gets its own scene instead of N terms stretched over the whole
  narration. Requires *Match visuals to script order*; the terms route forces it in this mode.
- **Stock sources**: Pexels > Pixabay > Coverr in general quality. Configure two sources so you can switch when one returns weak results for a topic.
- **Niche topics** are the #1 quality killer: stock libraries rarely have good matches. Fixes, in order of cost:
  1. Broaden the footage terms (edit them in the co-pilot — visual scenes, not abstractions: "city skyline timelapse", not "urbanization").
  2. Switch material source.
  3. AI-generated clips (Seedance/WaveSpeed/…, configured directly in `config.toml`) — unique visuals, but billed per clip. Review before submitting.
- Image sources + slow zoom motion (`ImageMotion`) are a cheap, surprisingly professional fallback.

## 3. Voice (sounding human, not synthetic)

Robotic feel is mostly **script rhythm**, not voice quality — fix the writing first:

1. **Write for the ear**: contractions, short spoken sentences, direct address
   ("you"), no list-speak, one idea per sentence. The script co-pilot now injects
   these rules automatically (you can override with your own prompt).
2. **Breath pauses**: the co-pilot inserts `[pause: 0.6s]` between paragraphs
   automatically after generation (the engine strips bracketed text from
   LLM-written scripts, so the app adds them deterministically — edit or delete
   them freely; hand-placed inline tags are preserved). Edge TTS honors them,
   and silences read as human timing.
3. **Pace**: keep voice rate at 0.9–1.05× (the UI's *Voice pace* slider defaults
   to 0.95). Rushed narration is the #1 "sounds like a machine" tell.
4. **Voice choice**: match language and gender to content; multilingual neural
   voices (Ava/Andrew/Emma/Brian) are the most natural free options.
5. **Provider ladder** (upgrade when quality matters more than cost):
   - **Edge TTS** — free, good (default)
   - **Azure Speech** — neural styles, noticeably better (`[azure]` in config.toml)
   - **ElevenLabs** — the most human TTS available here (`[elevenlabs]` in config.toml)
   - **Fish Audio / VoxCPM** — voice cloning for a consistent brand voice
6. **Music bed**: keep BGM at 0.15–0.25 — light music masks synthetic edges.

## 4. Subtitles & pacing

- `two_thirds_bottom` position (thumb-safe zone above platform UI) — the app default.
- Font size 60–70 for 1080×1920; stroke width 2 for legibility over bright footage.
- `video_clip_duration` 3–5 s keeps cuts dynamic; longer feels static.
- Background music volume ≤ 0.25 so narration stays forward.

## 5. Render

- macOS: `h264_videotoolbox` (seeded by setup.sh) — 5–10× faster than libx264 at equivalent quality.
- `n_threads` 4 (the app default) if the machine allows.

## Pre-flight checklist (30 seconds)

1. Script reads clean and has a hook → 2. Terms are visual, not abstract →
3. Voice matches language → 4. Clip duration on "auto" (derived from the
   narration length and the footage check's measured supply; pin a value in
   Advanced to override) → 5. Generate.
