// Typed client for the MoneyPrinterTurbo (MPT) engine API.
// Types mirror engine/app/models/schema.py at the pinned engine tag (v1.3.11).

export const MPT_API_URL =
  process.env.MPT_API_URL?.replace(/\/$/, "") ?? "http://127.0.0.1:8080";
export const MPT_API_KEY = process.env.MPT_API_KEY ?? "";
export const ENGINE_DIR =
  process.env.ENGINE_DIR ?? "../engine";

/** MPT task state codes (engine/app/models/const.py). */
export const TaskState = {
  FAILED: -1,
  COMPLETE: 1,
  PROCESSING: 4,
} as const;

/**
 * Progress % → ACTIVE stage label. The engine updates progress *after* each
 * stage completes (app/services/task.py:1805 script→10, :1833 terms→20,
 * :1859 audio→30, :1911 subtitle→40, :1076 render 50→100), so each window
 * between two checkpoints is the stage currently running.
 */
export const STAGES: { at: number; label: string }[] = [
  { at: 5, label: "Script" },
  { at: 10, label: "Terms" },
  { at: 20, label: "Voiceover" },
  { at: 30, label: "Subtitles" },
  { at: 40, label: "Materials" },
  { at: 50, label: "Rendering" },
];

export function stageForProgress(progress: number): string {
  let label = "Queued";
  for (const s of STAGES) if (progress >= s.at) label = s.label;
  return label;
}

export type VideoAspect = "9:16" | "16:9" | "1:1";
export type VideoConcatMode = "random" | "sequential";
export type VideoTransitionMode =
  | ""
  | "shuffle"
  | "fadein"
  | "fadeout"
  | "slideup"
  | "slidedown"
  | "slideleft"
  | "slideright"
  | "circlecrop";

export interface GenerateTaskRequest {
  video_subject: string;
  video_script?: string;
  video_terms?: string | string[];
  video_aspect?: VideoAspect;
  video_concat_mode?: VideoConcatMode;
  video_transition_mode?: VideoTransitionMode;
  video_clip_duration?: number;
  video_clip_speed?: number;
  video_count?: number;
  video_source?: string;
  /** Local materials (video_source="local") — file names inside the engine's
   *  local_videos storage, in story order. Engine parity:
   *  app/models/schema.py:132 (List[MaterialInfo]; only `url` is honored for
   *  local files — video.py:2131-2138 resolves it inside local_videos). */
  video_materials?: { url: string }[];
  video_language?: string;
  voice_name?: string;
  voice_volume?: number;
  voice_rate?: number;
  voice_autoplay?: boolean;
  bgm_type?: string;
  bgm_volume?: number;
  subtitle_enabled?: boolean;
  subtitle_position?: string;
  font_name?: string;
  font_size?: number;
  text_fore_color?: string;
  stroke_color?: string;
  stroke_width?: number;
  n_threads?: number;
  paragraph_number?: number;
  video_script_prompt?: string;
  match_materials_to_script?: boolean;
  /** App-only marker (stripped by /api/mpt/generate before reaching the
   *  engine): the submit re-renders an edited prior task. */
  reedit?: boolean;
}

/** Non-fatal engine warning (app/services/task.py — e.g. BGM fallback). */
export interface TaskWarning {
  code: string;
  video_index?: number;
  count?: number;
  [key: string]: unknown;
}

/** Live sub-phase published by paid/AI material sources
 *  (app/services/generation_progress.py). */
export interface GenerationActivity {
  phase?: string;
  provider?: string;
  [key: string]: unknown;
}

export interface TaskStatus {
  task_id: string;
  state: number;
  progress: number;
  videos: string[] | null;
  combined_videos: string[] | null;
  failed_stage: string | null;
  error: string | null;
  script?: string | null;
  /** Audio-only tasks (POST /v1/audio, stop_at="audio") expose their artifact
   *  as a URI like "tasks/<id>/audio.mp3" — engine _task_response_data maps
   *  it the same way as videos. */
  audio_file?: string | null;
  warnings?: TaskWarning[] | null;
  generation_activity?: GenerationActivity | null;
  created_at?: number;
  updated_at?: number;
}

export interface TaskListItem {
  task_id: string;
  state: number;
  progress: number;
  created_at?: number;
  updated_at?: number;
}

export interface EngineHealth {
  ok: boolean;
  detail?: string;
}

async function engineFetch<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = 30_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${MPT_API_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body && !(init.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...(MPT_API_KEY ? { "x-api-key": MPT_API_KEY } : {}),
        ...init?.headers,
      },
      signal: controller.signal,
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as {
      status?: number;
      message?: string;
    };
    if (!res.ok || (json.status !== undefined && json.status >= 400)) {
      throw new Error(json.message ?? `engine returned ${res.status}`);
    }
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface SubmitResult {
  task_id: string;
}

// ── Local materials (video_source="local") ──────────────────────────────────

/** Engine parity: GET /api/v1/video_materials (controllers/v1/video.py:452). */
export interface LocalMaterialFile {
  name: string;
  size: number;
  file: string;
}

/** Engine parity: POST /api/v1/video_materials stores uploads as
 *  `<uuid-hex><ext>` (app/services/material_upload.py:302). */
export const mpt = {
  /** Submit a full video generation task. */
  submitTask(body: GenerateTaskRequest) {
    return engineFetch<{ data: SubmitResult }>("/api/v1/videos", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  /** List locally uploaded material files (sorted, engine-side). */
  listLocalMaterials() {
    return engineFetch<{ data: { files: LocalMaterialFile[] } }>(
      "/api/v1/video_materials",
    );
  },

  /** Multipart upload of one local material file. The browser-facing proxy
   *  builds the FormData; this just forwards it (multipart must NOT get a
   *  Content-Type header — the boundary is set by the runtime). */
  uploadLocalMaterial(form: FormData) {
    return engineFetch<{ data: { file: string } }>("/api/v1/video_materials", {
      method: "POST",
      body: form,
    });
  },

  /** Generate a narration script only (LLM), no video task. */
  generateScript(body: {
    video_subject: string;
    video_language?: string;
    paragraph_number?: number;
    video_script_prompt?: string;
    /** Full system-prompt replacement (engine: schema.py:262, llm.py:908).
     *  Omit → engine's generic explainer default. */
    custom_system_prompt?: string;
  }) {
    return engineFetch<{ data: { video_script?: string; response?: string } }>(
      "/api/v1/scripts",
      { method: "POST", body: JSON.stringify(body) },
      120_000,
    );
  },

  /** Generate stock-footage search terms from a script. */
  generateTerms(body: {
    video_subject: string;
    video_script: string;
    amount?: number;
    match_materials_to_script?: boolean;
  }) {
    return engineFetch<{ data: { video_terms?: string[]; response?: string[] } }>(
      "/api/v1/terms",
      { method: "POST", body: JSON.stringify(body) },
      120_000,
    );
  },

  /** Generate social publishing metadata (title/caption/hashtags). */
  socialMetadata(body: { video_subject: string; video_script: string; platform?: string; language?: string }) {
    return engineFetch<{ data: Record<string, string | string[]> }>(
      "/api/v1/social-metadata",
      { method: "POST", body: JSON.stringify(body) },
      120_000,
    );
  },

  /** Audio-only task (voice preview fallback). Mirrors engine AudioRequest
   *  (app/models/schema.py:235-244): voice_rate defaults to 1.2 there, so the
   *  caller must always send the real pace; bgm never mixes in the audio path
   *  but is zeroed defensively. */
  submitAudioTask(body: {
    video_script: string;
    video_language?: string;
    voice_name?: string;
    voice_rate?: number;
    bgm_type?: string;
    bgm_volume?: number;
  }) {
    return engineFetch<{ data: SubmitResult }>("/api/v1/audio", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  /** Fetch a task artifact (server-side). `uri` is a task-relative artifact
   *  URI like "tasks/<id>/audio.mp3" — same input as streamUrl(). */
  streamArtifact(uri: string, init?: { signal?: AbortSignal }) {
    const p = uri
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/+/, "")
      .replace(/^tasks\//, "");
    return fetch(`${MPT_API_URL}/api/v1/stream/${p}`, {
      headers: MPT_API_KEY ? { "x-api-key": MPT_API_KEY } : undefined,
      signal: init?.signal,
    });
  },

  /** List tasks (most recent last page). */
  listTasks(page = 1, size = 50) {
    return engineFetch<{
      data: { tasks: TaskListItem[]; total: number; page: number; page_size: number };
    }>(`/api/v1/tasks?page=${page}&size=${size}`);
  },

  getTask(taskId: string) {
    return engineFetch<{ data: TaskStatus }>(`/api/v1/tasks/${taskId}`);
  },

  deleteTask(taskId: string) {
    return engineFetch<{ data: Record<string, never> }>(`/api/v1/tasks/${taskId}`, {
      method: "DELETE",
    });
  },

  /** Convert a task artifact URI ("tasks/<id>/<file>") to our proxy URL.
   *  The engine's /stream and /download endpoints resolve paths relative to
   *  storage/tasks, so the leading "tasks/" segment is stripped. */
  streamUrl(uri: string): string {
    const path = uri
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/+/, "")
      .replace(/^tasks\//, "");
    return `/api/mpt/stream/${path}`;
  },

  downloadUrl(uri: string): string {
    const path = uri
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/+/, "")
      .replace(/^tasks\//, "");
    return `/api/mpt/download/${path}`;
  },
};
