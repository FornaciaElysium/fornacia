import { useQuery } from "@tanstack/react-query";
import { api, type ModelKind } from "./api";

const slow = { staleTime: 5 * 60_000, retry: 1 } as const;

export const useModels = () => useQuery({ queryKey: ["models"], queryFn: api.models, ...slow });
export const usePricing = () => useQuery({ queryKey: ["pricing"], queryFn: api.pricing, ...slow });
export const useTiers = () => useQuery({ queryKey: ["tiers"], queryFn: api.tiers, ...slow });
export const useGpus = () => useQuery({ queryKey: ["gpus"], queryFn: api.gpus, ...slow });
export const useX402 = () => useQuery({ queryKey: ["x402"], queryFn: api.x402, ...slow });
export const useStats = () => useQuery({ queryKey: ["stats"], queryFn: api.stats, refetchInterval: 30_000, retry: 1 });

/** Copy that the catalogue does not carry: what each model is for and how it is priced. */
export const MODEL_META: Record<string, { blurb: string; unit: string; price: string; input: string; output: string; maker: string }> = {
  "flux-schnell": {
    blurb: "Sharp text-to-image in four steps. Strong with type, product shots and concept art.",
    unit: "per image",
    price: "$0.012 up to 1 MP · $0.016 above",
    input: "prompt, width, height, seed",
    output: "PNG, up to 1536 × 1536",
    maker: "Black Forest Labs",
  },
  "z-image-turbo": {
    blurb: "Photoreal images in eight steps, in five aspect ratios. Takes your trained characters. The cheapest output on the forge.",
    unit: "per image",
    price: "$0.010 flat, $0.015 with a character",
    input: "prompt, aspect, seed, character",
    output: "PNG · 1:1 16:9 9:16 4:3 3:4",
    maker: "Tongyi-MAI",
  },
  "wan-video-small": {
    blurb: "Text-to-video at 480p. Two to five seconds of motion from a single prompt.",
    unit: "per second",
    price: "$0.03 per second of video",
    input: "prompt, seconds 2–5, aspect, seed",
    output: "MP4, 480p, 16:9 or 9:16",
    maker: "Wan-AI",
  },
  "trellis-3d": {
    blurb: "One picture in, a textured 3D mesh out. Ready for games, AR and printing.",
    unit: "per model",
    price: "$0.08 per mesh",
    input: "imageUrl (https), seed",
    output: "GLB mesh with textures",
    maker: "Microsoft",
  },
  "chatterbox-tts": {
    blurb: "Natural speech with emotion control. Clone a voice from a short sample.",
    unit: "per 1k characters",
    price: "$0.02 per 1,000 characters",
    input: "text up to 5,000 chars, voiceUrl",
    output: "WAV audio",
    maker: "Resemble AI",
  },
};

export const KIND_LABEL: Record<ModelKind, string> = { image: "Image", video: "Video", "3d": "3D", audio: "Voice" };

export const CLASS_LABEL: Record<string, string> = {
  consumer: "Consumer",
  pro: "Professional",
  datacenter: "Datacenter",
  top: "Frontier",
};
