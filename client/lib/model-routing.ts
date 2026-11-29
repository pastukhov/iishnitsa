import type { ProviderId } from "@/lib/providers";

export function usesOpenAIResponses(provider: ProviderId, model: string) {
  return (
    provider === "openai" &&
    (model === "gpt-5.6" ||
      /^gpt-(?:5\.6|6(?:\.\d+)?)-(?:sol|astra|terra|luna)(?:-|$)/.test(model))
  );
}

export function isOpenAIGptImageModel(model: string) {
  return /^(?:gpt-image-|chatgpt-image-latest$)/i.test(model);
}

export function isImageGenerationModel(model: string): boolean {
  return (
    isOpenAIGptImageModel(model) ||
    /(?:^dall-e-|stable-diffusion|sdxl|(?:^|[\/_.-])flux(?:$|[\/_.-]))/i.test(
      model,
    )
  );
}
