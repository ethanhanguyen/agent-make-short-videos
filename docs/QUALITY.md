# Video quality guide

Ranked by impact. The script and the footage matter ~10× more than render settings.

## 1. The script is the product

- **Never blind-render.** Use the script co-pilot: generate → read → edit → render. 30 seconds of editing beats any render tweak.
- **Two modes.** *Narrative story* (default) replaces the engine's generic prompt with a story
  contract — mandatory beats (Hook → Setup → Rising action → Climax/twist → Resolution+payoff),
  one visible scene per paragraph, 40–80 words per beat. *Explainer* keeps the classic
  topic-summary behavior for non-story content.
- **First 3 seconds decide retention.** Put a hook in the first sentence — the ✨ Improve topic button generates one (`hook`). The co-pilot flags a weak (over-long) opening sentence automatically.
- **Length gate**: the co-pilot continuously checks the script against the 40–90 s spoken window
  (Shorts/Reels/TikTok sweet spot), paragraph-vs-beat count, and per-beat word budget — issues
  appear live under the script box while you edit. They are advisory, never blockers.
- Steer tone via *Script prompt override* in Advanced options, e.g.
  `punchy hooks, short sentences, second person, no filler, one idea per sentence`.
- **Cost routing**: fast models (glm-5.3-flash) are ideal for terms/ideation; if your gateway offers a stronger model, use it for the script step — that's where quality is decided.

## 2. Footage that matches the words

- **"Match visuals to script order"** (on by default) → the engine generates terms in narration
  order, downloads per term in sequence, and forces **sequential** concat — visuals follow the
  story instead of random order. The biggest coherence win. Turning it off restores the classic
  random-concat behavior.
- **Beat-aligned terms** (on by default): exactly one visual search term per script paragraph,
  in story order — each beat gets its own scene instead of N terms stretched over the whole
  narration. Requires *Match visuals to script order*; the terms route forces it in this mode.
- **Pick the best clip**: for stock sources the co-pilot has a *footage picker* — search
  candidates per term, preview each, pick one per beat, render. Selection quality beats
  accepting the first result.
- **Stock sources**: Pexels > Pixabay > Coverr in general quality. Configure two sources so you can switch when one returns weak results for a topic.
- **Niche topics** are the #1 quality killer: stock libraries rarely have good matches. Fixes, in order of cost:
  1. Broaden the footage terms (edit them in the co-pilot — visual scenes, not abstractions: "city skyline timelapse", not "urbanization"), then re-search in the picker.
  2. Switch material source.
  3. Upload your own clips (*My clips* source) — unique, free, and always on-topic.
  4. AI-generated clips (WaveSpeed/Seedance/…, configured in Settings) — unique visuals, but billed per second. The engine generates only what the narration needs.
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
3. Voice matches language → 4. Clip duration 3–5 s → 5. Generate.
