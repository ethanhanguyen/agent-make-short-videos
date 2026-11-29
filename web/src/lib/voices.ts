// Curated Edge TTS voices (free, no API key). Filtered client-side by video
// language. These are engine voice_name values for tts_server=edge-tts.

export const VOICES: Record<string, { value: string; label: string }[]> = {
  en: [
    { value: "en-US-AvaMultilingualNeural-Female", label: "Ava (US, female)" },
    { value: "en-US-AndrewMultilingualNeural-Male", label: "Andrew (US, male)" },
    { value: "en-US-EmmaMultilingualNeural-Female", label: "Emma (US, female)" },
    { value: "en-US-BrianMultilingualNeural-Male", label: "Brian (US, male)" },
    { value: "en-GB-SoniaNeural-Female", label: "Sonia (UK, female)" },
    { value: "en-GB-RyanNeural-Male", label: "Ryan (UK, male)" },
  ],
  zh: [
    { value: "zh-CN-XiaoxiaoMultilingualNeural-V2-Female", label: "晓晓 (女)" },
    { value: "zh-CN-YunxiNeural-Male", label: "云希 (男)" },
    { value: "zh-CN-XiaoyiNeural-Female", label: "晓伊 (女)" },
    { value: "zh-TW-HsiaoChenNeural-Female", label: "曉臻 (女, 台灣)" },
  ],
  ja: [
    { value: "ja-JP-NanamiNeural-Female", label: "七海 (女性)" },
    { value: "ja-JP-KeitaNeural-Male", label: "圭太 (男性)" },
  ],
  ko: [
    { value: "ko-KR-SunHiNeural-Female", label: "선히 (여성)" },
    { value: "ko-KR-InJoonNeural-Male", label: "인준 (남성)" },
  ],
  es: [
    { value: "es-ES-ElviraNeural-Female", label: "Elvira (ES, mujer)" },
    { value: "es-MX-JorgeNeural-Male", label: "Jorge (MX, hombre)" },
  ],
  fr: [
    { value: "fr-FR-DeniseNeural-Female", label: "Denise (FR, femme)" },
    { value: "fr-FR-HenriNeural-Male", label: "Henri (FR, homme)" },
  ],
  de: [
    { value: "de-DE-KatjaNeural-Female", label: "Katja (DE, weiblich)" },
    { value: "de-DE-ConradNeural-Male", label: "Conrad (DE, männlich)" },
  ],
};

export const LANGUAGES: { value: string; label: string }[] = [
  { value: "en", label: "English" },
  { value: "zh", label: "中文" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
];

export function voicesFor(lang: string) {
  return VOICES[lang] ?? VOICES.en;
}
