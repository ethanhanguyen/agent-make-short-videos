# Video quality guide

Ranked by impact. The script and the footage matter ~10× more than render settings.

## 1. The script is the product

- **Never blind-render.** Use the script co-pilot: generate → read → edit → render. 30 seconds of editing beats any render tweak.
- **First 3 seconds decide retention.** Put a hook in the first sentence — the ✨ Improve topic button generates one (`hook`).
- **Match length to format**: 1 paragraph ≈ 20 s (Reels/TikTok sweet spot), 2 ≈ 40 s, 3 ≈ 60 s. The co-pilot shows a live duration estimate; stay under ~60 s for shorts.
- Steer tone via *Script prompt override* in Advanced options, e.g.
  `punchy hooks, short sentences, second person, no filler, one idea per sentence`.
- **Cost routing**: fast models (glm-5.3-flash) are ideal for terms/ideation; if your gateway offers a stronger model, use it for the script step — that's where quality is decided.

## 2. Footage that matches the words

- `match_materials_to_script = true` (seeded default) + **Sequential** concat mode → visuals follow the narrative instead of random order. The biggest coherence win, already on by default.
- **Stock sources**: Pexels > Pixabay > Coverr in general quality. Configure two sources so you can switch when one returns weak results for a topic.
- **Niche topics** are the #1 quality killer: stock libraries rarely have good matches. Fixes, in order of cost:
  1. Broaden the footage terms (edit them in the co-pilot — visual scenes, not abstractions: "city skyline timelapse", not "urbanization").
  2. Switch material source.
  3. AI-generated clips (Seedance/WaveSpeed/…, configured directly in `config.toml`) — unique visuals, but billed per clip. Review before submitting.
- Image sources + slow zoom motion (`ImageMotion`) are a cheap, surprisingly professional fallback.

## 3. Voice

- Match voice language and gender to the content (the voice list filters by video language).
- `voice_rate` 0.9–1.0 for narration — the default can feel rushed for documentary-style scripts.
- Edge TTS is free and good for drafts; Azure Speech voices (`[azure]` in config.toml) are noticeably better for finals.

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
