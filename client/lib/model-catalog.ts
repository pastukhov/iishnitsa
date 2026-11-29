import {
  isImageGenerationModel,
  isOpenAIGptImageModel,
  usesOpenAIResponses,
} from "@/lib/model-routing";
import type { ProviderId } from "@/lib/providers";

interface ModelCard {
  id?: unknown;
  name?: unknown;
  owner?: unknown;
  model?: unknown;
  type?: unknown;
  active?: unknown;
  archived?: unknown;
  shutdown_date?: unknown;
  endpoints?: unknown;
  supported_endpoints?: unknown;
  output_modalities?: unknown;
  architecture?: { output_modalities?: unknown };
  capabilities?: { completion_chat?: unknown; function_calling?: unknown };
}

const unsupportedTypes = new Set([
  "asr",
  "audio",
  "classification",
  "completion",
  "embedding",
  "embeddings",
  "feature-extraction",
  "moderation",
  "ocr",
  "rerank",
  "reranker",
  "speech-to-text",
  "text-to-speech",
  "transcription",
  "tts",
  "video",
]);

function getModelId(card: string | ModelCard | null): string {
  if (typeof card === "string") return card.trim();
  if (typeof card?.id === "string") return card.id.trim();
  if (typeof card?.name === "string") {
    return typeof card.owner === "string" && card.owner
      ? `${card.owner}/${card.name}`.trim()
      : card.name.trim();
  }
  return typeof card?.model === "string" ? card.model.trim() : "";
}

function supportsModel(provider: ProviderId, id: string, card: ModelCard) {
  if (
    card.active === false ||
    card.archived === true ||
    (typeof card.shutdown_date === "string" &&
      Date.parse(card.shutdown_date) <= Date.now())
  ) {
    return false;
  }

  const endpoints = card.endpoints ?? card.supported_endpoints;
  const supportsRoute = (path: string) =>
    !Array.isArray(endpoints) ||
    endpoints.some(
      (endpoint) => typeof endpoint === "string" && endpoint.endsWith(path),
    );
  const outputs =
    card.architecture?.output_modalities ?? card.output_modalities;
  const supportsOutput = (modality: string) =>
    !Array.isArray(outputs) || outputs.includes(modality);
  const type = typeof card.type === "string" ? card.type.toLowerCase() : "";

  // The same model-name routing is used by the mobile chat screen.
  if (isImageGenerationModel(id)) {
    const hasImageRoute =
      provider === "custom" ||
      provider === "together" ||
      (provider === "openai" &&
        isOpenAIGptImageModel(id) &&
        id.toLowerCase() !== "gpt-image-1");
    return (
      hasImageRoute &&
      !unsupportedTypes.has(type) &&
      supportsRoute("/images/generations") &&
      supportsOutput("image")
    );
  }

  if (
    unsupportedTypes.has(type) ||
    /^(?:image|image-generation|text-to-image)$/.test(type) ||
    card.capabilities?.completion_chat === false ||
    card.capabilities?.function_calling === false ||
    !supportsOutput("text") ||
    !supportsRoute(
      usesOpenAIResponses(provider, id) ? "/responses" : "/chat/completions",
    )
  ) {
    return false;
  }

  if (
    Array.isArray(endpoints) ||
    card.capabilities?.completion_chat === true ||
    type === "chat"
  ) {
    return true;
  }

  const basename = id.split("/").pop() ?? id;
  return (
    !/(?:^|[-_.])(?:embeddings?|rerank(?:er)?|moderation|realtime|transcrib(?:e|er)|transcription|tts|asr)(?:$|[-_.])/i.test(
      basename,
    ) &&
    !/^(?:bge-|e5-|multilingual-e5-|whisper(?:-|$)|voxtral-|(?:sora|veo|imagen)(?:-|$))/i.test(
      basename,
    ) &&
    !(
      provider === "openai" &&
      (/^(?:text-(?:davinci|curie|babbage|ada)|codex-)/i.test(basename) ||
        /-(?:audio|instruct|codex)(?:-|$)/i.test(basename))
    )
  );
}

export function filterModelCatalog(
  provider: ProviderId,
  candidates: (string | ModelCard | null)[],
  currentModel?: string,
): string[] {
  const models = new Map<string, boolean>();
  for (const card of candidates) {
    const id = getModelId(card);
    if (id && models.get(id) !== false) {
      models.set(
        id,
        supportsModel(
          provider,
          id,
          typeof card === "object" && card ? card : {},
        ),
      );
    }
  }
  const compatible = [...models]
    .filter(([, supported]) => supported)
    .map(([id]) => id);

  if (provider !== "openai") return compatible;

  return compatible
    .filter((id) => {
      const alias = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
      return id === currentModel || alias === id || models.get(alias) !== true;
    })
    .sort(
      (a, b) =>
        Number(isImageGenerationModel(a)) - Number(isImageGenerationModel(b)) ||
        b.localeCompare(a, "en", { numeric: true }),
    );
}
