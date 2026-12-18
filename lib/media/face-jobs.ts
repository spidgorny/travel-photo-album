import type { ConfigSection } from "../config/config.ts";

export const faceQueueUrl =
	process.env.FACE_QUEUE_URL?.trim() ||
	process.env.THUMB_QUEUE_URL?.trim() ||
	process.env.BULLMQ_REDIS_URL?.trim() ||
	"";

export const faceQueueName = process.env.FACE_QUEUE_NAME?.trim() || "face-jobs";
export const faceQueuePrefix =
	process.env.FACE_QUEUE_PREFIX?.trim() ||
	process.env.THUMB_QUEUE_PREFIX?.trim() ||
	"travel-photo-album";

export const faceJobActions = {
	analyzeFaces: "analyze-faces",
} as const;

export interface AnalyzeFacesJob {
	action: typeof faceJobActions.analyzeFaces;
	sectionId: number;
	section?: ConfigSection;
	filePath: string[];
	variant?: string;
	force?: boolean;
}

export type FaceJobData = AnalyzeFacesJob;

export function getFaceQueueUrl() {
	return (
		process.env.FACE_QUEUE_URL?.trim() ||
		process.env.THUMB_QUEUE_URL?.trim() ||
		process.env.BULLMQ_REDIS_URL?.trim() ||
		faceQueueUrl
	);
}

export function isFaceQueueConfigured() {
	return getFaceQueueUrl().length > 0;
}

export function getFaceWorkerConcurrency() {
	const parsed = Number(process.env.FACE_WORKER_CONCURRENCY ?? 1);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

export function getFaceModelName() {
	return process.env.FACE_MODEL?.trim() || "buffalo_l";
}

export function getFaceProviders() {
	return process.env.FACE_PROVIDERS?.trim() || "CPUExecutionProvider";
}

export function getFaceMatchThreshold() {
	const parsed = Number(process.env.FACE_MATCH_THRESHOLD ?? 0.45);
	return Number.isFinite(parsed) && parsed >= -1 && parsed <= 1 ? parsed : 0.45;
}

export function getFacePeopleFile() {
	return process.env.FACE_PEOPLE_FILE?.trim() || "";
}

export function getFaceSourceMode(): "original" | "thumbnail" {
	const value = process.env.FACE_SOURCE_MODE?.trim().toLowerCase();
	return value === "thumbnail" ? "thumbnail" : "original";
}

export function getFaceClusterThreshold() {
	const parsed = Number(process.env.FACE_CLUSTER_THRESHOLD ?? 0.45);
	return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0.45;
}
