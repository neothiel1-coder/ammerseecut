/**
 * AmmerseeCut Atelier — On-Device German Whisper Speech-to-Text Web Worker
 * Runs 100% locally in iPhone Safari & Desktop browsers (zero server, zero API key).
 * Configured strictly for iOS Safari / GitHub Pages (single-threaded WASM, no COOP/COEP required).
 */

const TRANSFORMERS_CDN_URL =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js";

const BASE_MODEL_ID = "onnx-community/whisper-base";
const compactDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(self.navigator.userAgent) ||
  (self.navigator.deviceMemory && self.navigator.deviceMemory < 6);
const preferAccuracy = new URL(self.location.href).searchParams.get("quality") === "high";
const PRIMARY_MODEL_ID = compactDevice && !preferAccuracy ? BASE_MODEL_ID : "onnx-community/whisper-small";
const FALLBACK_MODEL_ID = "onnx-community/whisper-tiny";

let transformersPromise = null;
let pipelinePromise = null;
let loadedModelId = null;

async function loadTransformers() {
  if (!transformersPromise) {
    transformersPromise = import(TRANSFORMERS_CDN_URL);
  }
  return transformersPromise;
}

async function getTranscriber(onProgress) {
  if (pipelinePromise) {
    return pipelinePromise;
  }

  pipelinePromise = (async () => {
    const { pipeline, env } = await loadTransformers();

    env.allowLocalModels = false;
    env.useBrowserCache = true;
    if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
      // Single-threaded WASM prevents iOS Safari Jetsam crashes & works without COOP/COEP headers
      env.backends.onnx.wasm.numThreads = 1;
    }

    const fileProgress = new Map();
    let lastReportedPct = -1;
    let lastReportTime = 0;
    const progressCallback = (info) => {
      if (!info) return;
      if (info.status === "progress" && info.file && typeof info.progress === "number") {
        fileProgress.set(info.file, Math.max(0, Math.min(100, info.progress)));
        const values = Array.from(fileProgress.values());
        const avg = Math.round(
          values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)
        );
        const now = Date.now();
        if (avg !== lastReportedPct && (now - lastReportTime >= 180 || avg === 100)) {
          lastReportedPct = avg;
          lastReportTime = now;
          onProgress({
            stage: "downloading_model",
            percent: avg,
            file: info.file,
          });
        }
      } else if (info.status === "ready") {
        onProgress({
          stage: "model_ready",
          percent: 100,
        });
      }
    };

    const tryLoadModel = async (modelId) => {
      const transcriber = await pipeline(
        "automatic-speech-recognition",
        modelId,
        {
          device: "wasm",
          dtype: {
            encoder_model: "q8",
            decoder_model_merged: modelId === FALLBACK_MODEL_ID ? "q4" : "q8",
          },
          progress_callback: progressCallback,
        }
      );
      loadedModelId = modelId;
      return transcriber;
    };

    try {
      return await tryLoadModel(PRIMARY_MODEL_ID);
    } catch {
      if (PRIMARY_MODEL_ID !== BASE_MODEL_ID) {
        fileProgress.clear();
        try {
          return await tryLoadModel(BASE_MODEL_ID);
        } catch {
          // A smaller cached model may still be available offline.
        }
      }
      fileProgress.clear();
      return await tryLoadModel(FALLBACK_MODEL_ID);
    }
  })().catch((err) => {
    pipelinePromise = null;
    throw err;
  });

  return pipelinePromise;
}

self.addEventListener("message", async (event) => {
  const data = event.data || {};
  const { id, type, audio, language = "german" } = data;

  if (type !== "transcribe") {
    return;
  }

  try {
    if (!(audio instanceof Float32Array) || audio.length < 1600) {
      self.postMessage({
        id,
        type: "result",
        modelId: loadedModelId || PRIMARY_MODEL_ID,
        text: "",
        chunks: [],
      });
      return;
    }

    self.postMessage({
      id,
      type: "progress",
      stage: "loading_model",
      percent: 5,
    });

    const transcriber = await getTranscriber((prog) => {
      self.postMessage({ id, type: "progress", ...prog });
    });

    self.postMessage({
      id,
      type: "progress",
      stage: "transcribing",
      percent: 50,
    });

    // Brief context for clips that start mid-speech. Keep the project clock unchanged.
    const lead = compactDevice && !preferAccuracy ? 0.32 : 0;
    const padded = lead ? new Float32Array(audio.length + Math.round(lead * 32000)) : audio;
    if (lead) padded.set(audio, Math.round(lead * 16000));
    let result;
    try {
      result = await transcriber(padded, {
        language,
        task: "transcribe",
        return_timestamps: "word",
        chunk_length_s: 30,
        stride_length_s: 5,
      });
    } catch {
      // Fallback to phrase-level timestamps if word timestamps fail on a specific audio buffer
      result = await transcriber(padded, {
        language,
        task: "transcribe",
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
      });
    }

    const rawChunks = Array.isArray(result?.chunks) ? result.chunks : [];
    const normalizedChunks = rawChunks
      .map((chunk) => {
        const ts = Array.isArray(chunk?.timestamp) ? chunk.timestamp : [0, 0];
        const start = typeof ts[0] === "number" && Number.isFinite(ts[0]) ? Math.max(0, ts[0]) : 0;
        const end =
          typeof ts[1] === "number" && Number.isFinite(ts[1])
            ? Math.max(start + 0.06, ts[1])
            : start + 0.35;
        return {
          text: String(chunk?.text || "").trim(),
          startSec: Number(Math.max(0, start - lead).toFixed(3)),
          endSec: Number(Math.max(0.06, end - lead).toFixed(3)),
        };
      })
      .filter((c) => c.text.length > 0);

    self.postMessage({
      id,
      type: "result",
      modelId: loadedModelId || PRIMARY_MODEL_ID,
      text: String(result?.text || "").trim(),
      chunks: normalizedChunks,
    });
  } catch (err) {
    self.postMessage({
      id,
      type: "error",
      error:
        err instanceof Error
          ? err.message
          : "Spracherkennung konnte nicht ausgeführt werden.",
    });
  }
});
