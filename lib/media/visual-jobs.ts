import type { ConfigSection } from "../config/config.ts";

export const visualQueueUrl =
	process.env.VISUAL_QUEUE_URL?.trim() ||
	process.env.THUMB_QUEUE_URL?.trim() ||
	process.env.BULLMQ_REDIS_URL?.trim() ||
	"";

export const visualQueueName =
	process.env.VISUAL_QUEUE_NAME?.trim() || "visual-jobs";
export const visualQueuePrefix =
	process.env.VISUAL_QUEUE_PREFIX?.trim() ||
	process.env.THUMB_QUEUE_PREFIX?.trim() ||
	"travel-photo-album";

export const visualJobActions = {
	generateVisualEmbedding: "generate-visual-embedding",
} as const;

export interface GenerateVisualEmbeddingJob {
	action: typeof visualJobActions.generateVisualEmbedding;
	sectionId: number;
	section?: ConfigSection;
	filePath: string[];
	variant?: string;
	force?: boolean;
}

export type VisualJobData = GenerateVisualEmbeddingJob;

export function getVisualQueueUrl() {
	return (
		process.env.VISUAL_QUEUE_URL?.trim() ||
		process.env.THUMB_QUEUE_URL?.trim() ||
		process.env.BULLMQ_REDIS_URL?.trim() ||
		visualQueueUrl
	);
}

export function isVisualQueueConfigured() {
	return getVisualQueueUrl().length > 0;
}

export function getVisualWorkerConcurrency() {
	const parsed = Number(process.env.VISUAL_WORKER_CONCURRENCY ?? 2);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : 2;
}
