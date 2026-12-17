// @ts-nocheck
import crypto from "crypto";
import fs from "fs";
import { isDeepStrictEqual } from "node:util";
import FfmpegCommand from "fluent-ffmpeg";
import { Queue } from "bullmq";
import invariant from "tiny-invariant";
import { getConfig, resolveSection as normalizeConfigSection } from "../config/config.ts";
import { DescriptionQueue } from "../media/description-queue.ts";
import {
	descriptionJobActions,
	isDescriptionQueueConfigured,
} from "../media/description-jobs.ts";
import { VisualQueue } from "../media/visual-queue.ts";
import {
	isVisualQueueConfigured,
	visualJobActions,
} from "../media/visual-jobs.ts";
import { FaceQueue } from "../media/face-queue.ts";
import {
	faceJobActions,
	isFaceQueueConfigured,
} from "../media/face-jobs.ts";
import { inspectFileEnrichment } from "../media/enrichment-status.ts";
import {
	buildImageMetaData,
	buildPerceptualHashFromBuffer,
	getStoredMetaDate,
	normalizeStoredDescription,
	readStoredMetaForFile,
	updateStoredMetaForFile,
	normalizeStoredPhash,
} from "../media/file-meta.ts";
import { hasHiddenPathSegment, joinContainedSectionPath, joinSectionPath } from "../media/files.ts";
import { upsertSearchEntryFromStoredMeta } from "../search/search-index.ts";
import {
thumbJobActions,
thumbQueueName,
thumbQueuePrefix,
getThumbQueueUrl,
getThumbWorkerConcurrency,
} from "../media/thumb-jobs.ts";
import {
buildGeneratedImageThumb,
ensureSectionThumb,
getMediaKind,
hasStoredSectionThumb,
isVideoPath,
persistGeneratedImageThumb,
readStoredSectionThumb,
thumbnailTargetWidth,
} from "../media/thumb-store.ts";

const defaultWorkerLockDurationMs = 2 * 60 * 1000;
const legacyEnsureSectionThumbJobName = "ensure-section-thumb";
const jobRetryDelayMs = 60 * 60 * 1000;

async function storeGeneratedMetadata(section, filePath, incoming, baseline = null) {
	return updateStoredMetaForFile(section, filePath, (current) => {
		const merged = { ...(current ?? {}) };
		for (const [key, value] of Object.entries(incoming)) {
			const before = baseline?.[key];
			const latest = current?.[key];
			if (isDeepStrictEqual(before, latest)) merged[key] = value;
		}
		return merged;
	});
}

export const mediaQueueName = thumbQueueName;
export const mediaQueuePrefix = thumbQueuePrefix;

export const mediaJobNames = {
getMetaForFile: thumbJobActions.getMetaForFile,
storeMetaForVideo: thumbJobActions.storeMetaForVideo,
warmSectionFile: thumbJobActions.warmSectionFile,
legacyEnsureSectionThumb: legacyEnsureSectionThumbJobName,
} as const;

export function getMediaRedisUrl() {
const redisUrl =
getThumbQueueUrl() ||
process.env.BULLMQ_REDIS_URL?.trim() ||
process.env.THUMB_KV_URL?.trim() ||
process.env.REDIS_URL?.trim();
invariant(
redisUrl,
"Set THUMB_QUEUE_URL or BULLMQ_REDIS_URL before starting the worker",
);
return redisUrl;
}

export function getWorkerConcurrency() {
return getThumbWorkerConcurrency();
}

export function getWorkerLockDurationMs() {
const parsedLockDuration = Number(
process.env.BULLMQ_WORKER_LOCK_DURATION_MS ?? defaultWorkerLockDurationMs,
);
return Number.isInteger(parsedLockDuration) && parsedLockDuration >= 30_000
? parsedLockDuration
: defaultWorkerLockDurationMs;
}

export function getMediaQueueConnection() {
const redisUrl = new URL(getMediaRedisUrl());
const dbPath = redisUrl.pathname.replace(/^\//, "");
const db = dbPath ? Number(dbPath) : 0;
return {
host: redisUrl.hostname,
port: Number(redisUrl.port || (redisUrl.protocol === "rediss:" ? 6380 : 6379)),
username: redisUrl.username ? decodeURIComponent(redisUrl.username) : undefined,
password: redisUrl.password ? decodeURIComponent(redisUrl.password) : undefined,
db: Number.isFinite(db) ? db : 0,
tls: redisUrl.protocol === "rediss:" ? {} : undefined,
enableReadyCheck: false,
maxRetriesPerRequest: null,
};
}

export function createMediaQueue() {
return new Queue(mediaQueueName, {
connection: getMediaQueueConnection(),
prefix: mediaQueuePrefix,
defaultJobOptions: {
attempts: 3,
backoff: {
	type: "fixed",
	delay: jobRetryDelayMs,
},
removeOnComplete: 1000,
removeOnFail: 1000,
},
});
}

export function buildMediaJobId(jobName, payload) {
return crypto
.createHash("sha1")
.update(JSON.stringify({ jobName, payload }))
.digest("hex");
}

export function getEnsureSectionThumbVariant(payload) {
return payload?.variant || `w${thumbnailTargetWidth}-jpeg`;
}

export function normalizeFilePath(filePath) {
if (Array.isArray(filePath)) {
return filePath.filter(Boolean);
}
if (typeof filePath === "string") {
return filePath.split("/").filter(Boolean);
}
return [];
}

export function resolveSection(sectionId, section) {
const config = getConfig();
const configSection = Number.isInteger(sectionId)
? config.sections?.[sectionId] ?? null
: null;
const normalizedPayloadSection = section ? normalizeConfigSection(section) : null;
const matchedConfigSection =
!configSection && normalizedPayloadSection
	? config.sections?.find((candidate) => isSameSection(candidate, normalizedPayloadSection)) ?? null
	: null;
if (!configSection && !matchedConfigSection && !section && !normalizedPayloadSection) {
return null;
}
const resolvedSection = normalizeConfigSection({
...(configSection ?? matchedConfigSection ?? {}),
...(section ?? {}),
});
if (typeof section?.path === "string" && section.path.length > 0) {
return {
	...resolvedSection,
	path: section.path,
};
}
return resolvedSection;
}

function isSameSection(left, right) {
const leftKeys = getSectionIdentityKeys(left);
const rightKeys = getSectionIdentityKeys(right);
return leftKeys.some((key) => rightKeys.has(key));
}

function getSectionIdentityKeys(section) {
const keys = new Set();
for (const candidate of [
section?.name,
section?.path,
section?.dockerPath,
section?.macPath,
section?.linuxPath,
section?.winPath,
section?.pathWindows,
]) {
if (typeof candidate === "string" && candidate.trim().length > 0) {
	keys.add(candidate.trim());
}
}
return keys;
}

export function resolveMediaJobName(jobName, payload) {
return payload?.action || jobName;
}

function createPipelineSteps() {
return [];
}

async function runPipelineStep(steps, label, action) {
const startedAt = Date.now();
try {
	const value = await action();
	steps.push({
		label,
		status: "done",
		durationMs: Date.now() - startedAt,
	});
	return value;
} catch (error) {
	steps.push({
		label,
		status: "failed",
		durationMs: Date.now() - startedAt,
		detail: error instanceof Error ? error.message : String(error),
	});
	throw error;
}
}

async function runBestEffortPipelineStep(steps, label, action) {
	const startedAt = Date.now();
	try {
		const value = await action();
		steps.push({
			label,
			status: "done",
			durationMs: Date.now() - startedAt,
		});
		return value;
	} catch (error) {
		steps.push({
			label,
			status: "failed",
			durationMs: Date.now() - startedAt,
			detail: error instanceof Error ? error.message : String(error),
		});
		console.warn("media_worker.pipeline_step", {
			"media_worker.result": "failed",
			"media_worker.step": label,
			"error.message": error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

function addPipelineStep(steps, label, status, detail) {
steps.push({
	label,
	status,
	durationMs: 0,
	detail,
});
}

function addMeasuredPipelineStep(steps, label, status, durationMs, detail) {
	steps.push({
		label,
		status,
		durationMs,
		detail,
	});
}

function addTimingPipelineStep(steps, timing) {
	addMeasuredPipelineStep(steps, timing.label, timing.status, timing.durationMs, timing.detail);
}

function withPipeline(result, steps) {
return {
	...result,
	pipeline: {
		steps,
	},
};
}

function createImageSourceBufferLoader(section, filePath) {
let bufferPromise = null;
return async function getImageSourceBuffer() {
	if (!bufferPromise) {
		invariant(section?.path, "section.path");
		bufferPromise = fs.promises.readFile(joinContainedSectionPath(section.path, filePath));
	}
	return bufferPromise;
};
}

export async function processMediaJob(jobName, payload) {
const resolvedJobName = resolveMediaJobName(jobName, payload);
invariant(resolvedJobName, "job name is required");

switch (resolvedJobName) {
case mediaJobNames.getMetaForFile:
return storeImageMetadata(payload);
case mediaJobNames.storeMetaForVideo:
return storeVideoMetadata(payload);
case mediaJobNames.warmSectionFile:
case mediaJobNames.legacyEnsureSectionThumb:
return warmSectionThumb(payload);
default:
invariant(false, `no handler for ${resolvedJobName}`);
}
}

async function storeImageMetadata(payload) {
const steps = createPipelineSteps();
const sectionId = Number(payload?.sectionId);
const section = resolveSection(payload?.sectionId, payload?.section);
const filePath = normalizeFilePath(payload?.filePath);
if (getMediaKind(filePath) !== "image") {
	return withPipeline({
		action: mediaJobNames.getMetaForFile,
		filePath: filePath.join("/"),
		skipped: true,
		reason: "unsupported-media",
	}, steps);
}
const metaData = {
	...(payload?.metaData ?? {}),
	date: getStoredMetaDate(joinSectionPath(section.path, filePath), payload?.metaData ?? {}),
};
const storedMeta = await runPipelineStep(steps, "store image metadata", () =>
	storeGeneratedMetadata(section, filePath, metaData),
);
await runBestEffortPipelineStep(steps, "update search index", () =>
	upsertSearchEntryFromStoredMeta({ ...section, id: sectionId }, filePath, storedMeta.entry),
);
return withPipeline({
	action: mediaJobNames.getMetaForFile,
	metaFile: storedMeta.metaFile,
	baseName: storedMeta.baseName,
}, steps);
}

async function storeVideoMetadata(payload) {
const steps = createPipelineSteps();
const sectionId = Number(payload?.sectionId);
const section = resolveSection(payload?.sectionId, payload?.section);
const filePath = normalizeFilePath(payload?.filePath);
const videoStream = payload?.data?.streams?.find(
(stream) => stream.codec_type === "video",
);
invariant(videoStream, "video stream not found");
const COMPUTED = { Width: videoStream.width, Height: videoStream.height };
const metaData = {
	...payload.data,
	COMPUTED,
	date: getStoredMetaDate(joinSectionPath(section.path, filePath)),
};
const storedMeta = await runPipelineStep(steps, "store video metadata", () =>
	storeGeneratedMetadata(section, filePath, metaData),
);
await runBestEffortPipelineStep(steps, "update search index", () =>
	upsertSearchEntryFromStoredMeta({ ...section, id: sectionId }, filePath, storedMeta.entry),
);
return withPipeline({
action: mediaJobNames.storeMetaForVideo,
metaFile: storedMeta.metaFile,
baseName: storedMeta.baseName,
}, steps);
}

async function warmSectionThumb(payload) {
	const steps = createPipelineSteps();
	const sectionId = Number(payload?.sectionId);
	const section = resolveSection(sectionId, payload?.section);
	const filePath = normalizeFilePath(payload?.filePath);
	invariant(Number.isInteger(sectionId), "sectionId is required for warm-section-file");
	invariant(section, "section not found");
	invariant(section.path, "section.path");
	if (hasHiddenPathSegment(filePath)) {
		return withPipeline({
			action: mediaJobNames.warmSectionFile,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "hidden-path",
		}, steps);
	}
	const mediaKind = getMediaKind(filePath);
	if (mediaKind === "unsupported") {
	return withPipeline({
		action: mediaJobNames.warmSectionFile,
		filePath: filePath.join("/"),
		skipped: true,
		reason: "unsupported-media",
	}, steps);
	}
	const variant = getEnsureSectionThumbVariant(payload);
	const getImageSourceBuffer =
	mediaKind === "image" && !isVideoPath(filePath)
		? createImageSourceBufferLoader(section, filePath)
		: null;
	let cachedThumbExists = false;
	let cachedMeta = null;
	if (!(payload?.force ?? false)) {
	const [hasThumb, storedMeta] = await runPipelineStep(
		steps,
		"inspect existing thumb + metadata",
		() =>
			Promise.all([
				hasStoredSectionThumb(section, filePath, variant),
				readStoredMetaForFile(section, filePath),
			]),
	);
	cachedThumbExists = hasThumb;
	const hasMeta = Boolean(storedMeta?.COMPUTED?.Width && storedMeta?.COMPUTED?.Height);
	cachedMeta = hasMeta ? storedMeta : null;
	const isImage = mediaKind === "image" && !isVideoPath(filePath);
	const hasDescription = Boolean(normalizeStoredDescription(storedMeta?.description));
	const hasPhash = Boolean(normalizeStoredPhash(storedMeta?.phash));
	let needsDescription =
		isImage && isDescriptionQueueConfigured() && !hasDescription;
	let needsVisual = false;
	let needsFace = false;
	const needsPhash = isImage && !hasPhash;
	if (hasThumb && hasMeta) {
		const enrichment = await inspectFileEnrichment({
			section,
			filePath,
			variant,
			meta: storedMeta,
			checkVisual: isVisualQueueConfigured(),
			checkFace: isImage && isFaceQueueConfigured(),
		});
		needsDescription =
			isImage && isDescriptionQueueConfigured() && !enrichment.hasDescription;
		needsVisual = isVisualQueueConfigured() && !enrichment.hasVisual;
		needsFace = isImage && isFaceQueueConfigured() && !enrichment.hasFace;
	}
	if (hasThumb && hasMeta && needsPhash) {
		const thumbForPhash = await runPipelineStep(steps, "read cached thumbnail", () =>
			readStoredSectionThumb(section, filePath, variant),
		);
		const startedAt = Date.now();
		const phash = thumbForPhash?.buffer?.length
			? await buildPerceptualHashFromBuffer(thumbForPhash.buffer)
			: null;
		addMeasuredPipelineStep(
			steps,
			"calculate pHash from thumbnail",
			phash ? "done" : "failed",
			Date.now() - startedAt,
			phash ? undefined : "thumbnail unavailable or unreadable",
		);
		const metaData = phash
			? null
			: await runPipelineStep(steps, "refresh metadata from source", async () => {
				const sourceBuffer = getImageSourceBuffer
					? await runPipelineStep(steps, "read source image", () => getImageSourceBuffer())
					: undefined;
				return buildImageMetaData(section, filePath, {
					sourceBuffer,
					phashSourceBuffer: thumbForPhash?.buffer,
					existingMeta: storedMeta,
					onTiming: (timing) => addTimingPipelineStep(steps, timing),
					onPhashTiming: (timing) => addTimingPipelineStep(steps, timing),
				});
			});
		const stored = await runPipelineStep(steps, "store refreshed metadata", () =>
			phash
				? updateStoredMetaForFile(section, filePath, (current) => ({
					...(current ?? storedMeta),
					phash: normalizeStoredPhash(current?.phash) ?? phash,
				}))
				: storeGeneratedMetadata(section, filePath, metaData, storedMeta),
		);
		await runBestEffortPipelineStep(steps, "update search index", () =>
			upsertSearchEntryFromStoredMeta({ ...section, id: sectionId }, filePath, stored.entry),
		);
	} else {
		addPipelineStep(
			steps,
			"refresh metadata from existing thumb",
			"skipped",
			"full pipeline will handle metadata if needed",
		);
		addPipelineStep(steps, "store refreshed metadata", "skipped", "no precheck refresh needed");
	}
	if (hasThumb && hasMeta && needsDescription) {
		await runPipelineStep(steps, "queue description job", () =>
			enqueueImageDescription(sectionId, section, filePath, variant, false),
		);
		if (needsVisual && isVisualQueueConfigured()) {
			await runBestEffortPipelineStep(steps, "queue visual embedding job", () =>
				enqueueVisualEmbedding(sectionId, section, filePath, variant, false),
			);
		} else if (isVisualQueueConfigured()) {
			addPipelineStep(steps, "queue visual embedding job", "skipped", "visual already indexed");
		}
		if (needsFace && isImage && isFaceQueueConfigured()) {
			await runBestEffortPipelineStep(steps, "queue face job", () =>
				enqueueFaceAnalysis(sectionId, section, filePath, variant, false),
			);
		} else if (isImage && isFaceQueueConfigured()) {
			addPipelineStep(steps, "queue face job", "skipped", "faces already indexed");
		}
		return withPipeline({
			action: mediaJobNames.warmSectionFile,
			filePath: filePath.join("/"),
			queuedDescription: true,
			queuedVisual: needsVisual,
			queuedFace: needsFace,
			refreshedPhash: needsPhash,
			reason: needsPhash ? "missing-phash-and-description" : "missing-description",
		}, steps);
	}
	if (hasThumb && hasMeta && !needsDescription) {
		addPipelineStep(
			steps,
			"queue description job",
			"skipped",
			isDescriptionQueueConfigured() ? "description already present" : "description queue disabled",
		);
		if (needsVisual && isVisualQueueConfigured()) {
			await runBestEffortPipelineStep(steps, "queue visual embedding job", () =>
				enqueueVisualEmbedding(sectionId, section, filePath, variant, false),
			);
		} else {
			addPipelineStep(
				steps,
				"queue visual embedding job",
				"skipped",
				isVisualQueueConfigured() ? "visual already indexed" : "visual queue disabled",
			);
		}
		if (needsFace && isImage && isFaceQueueConfigured()) {
			await runBestEffortPipelineStep(steps, "queue face job", () =>
				enqueueFaceAnalysis(sectionId, section, filePath, variant, false),
			);
		} else if (isImage) {
			addPipelineStep(
				steps,
				"queue face job",
				"skipped",
				isFaceQueueConfigured() ? "faces already indexed" : "face queue disabled",
			);
		}
		return withPipeline({
			action: mediaJobNames.warmSectionFile,
			filePath: filePath.join("/"),
			skipped: !needsPhash && !needsVisual && !needsFace,
			queuedVisual: needsVisual,
			queuedFace: needsFace,
			refreshedPhash: needsPhash,
			reason: needsPhash
				? "missing-phash"
				: needsVisual
					? "missing-visual"
					: needsFace
						? "missing-face"
						: "already-indexed",
		}, steps);
	}
	}
	const existingThumb = cachedThumbExists
		? await runPipelineStep(steps, "read cached thumbnail", () =>
			readStoredSectionThumb(section, filePath, variant),
		)
		: null;
	const thumb = existingThumb ?? (
		mediaKind === "image" && !isVideoPath(filePath)
			? await (async () => {
				const sourceBuffer = await runPipelineStep(steps, "read source image", () =>
					getImageSourceBuffer(),
				);
				const generatedThumb = await runPipelineStep(steps, "build thumbnail buffer", () =>
					buildGeneratedImageThumb(section, filePath, variant, sourceBuffer, {
						onTiming: (timing) => addTimingPipelineStep(steps, timing),
					}),
				);
				return runPipelineStep(steps, "store generated thumbnail", () =>
					persistGeneratedImageThumb(section, filePath, generatedThumb, variant),
				);
			})()
			: await runPipelineStep(steps, "generate thumbnail", async () =>
				ensureSectionThumb(section, filePath, variant, undefined, {
					sourceBuffer: getImageSourceBuffer ? await getImageSourceBuffer() : undefined,
				}),
			)
	);
	if (mediaKind === "image" && !isVideoPath(filePath)) {
		const baseline = await runPipelineStep(steps, "load stored metadata baseline", () =>
			readStoredMetaForFile(section, filePath),
		);
		const thumbPhashSource =
			thumb.kind === "buffer" ? thumb.buffer : thumb.generatedBuffer;
		const metadataSourceBuffer =
			existingThumb && getImageSourceBuffer
				? await runPipelineStep(steps, "read source image", () => getImageSourceBuffer())
				: undefined;
		const metaData = await runPipelineStep(steps, "build image metadata", async () =>
			buildImageMetaData(section, filePath, {
				sourceBuffer:
					metadataSourceBuffer ??
					(getImageSourceBuffer ? await getImageSourceBuffer() : undefined),
				phashSourceBuffer: thumbPhashSource,
				existingMeta: baseline,
				onTiming: (timing) => addTimingPipelineStep(steps, timing),
				onPhashTiming: (timing) => addTimingPipelineStep(steps, timing),
			}),
		);
		const stored = await runPipelineStep(steps, "store metadata", () =>
			storeGeneratedMetadata(section, filePath, metaData, baseline),
		);
		await runBestEffortPipelineStep(steps, "update search index", () =>
			upsertSearchEntryFromStoredMeta({ ...section, id: sectionId }, filePath, stored.entry),
		);
		const force = payload?.force ?? false;
		const enrichment = force
			? { hasDescription: true, hasVisual: true, hasFace: true }
			: await inspectFileEnrichment({
					section,
					filePath,
					variant,
					meta: stored.entry,
					checkVisual: isVisualQueueConfigured(),
					checkFace: isFaceQueueConfigured(),
				});
		const needsDescription = force || !enrichment.hasDescription;
		const needsVisual = force || !enrichment.hasVisual;
		const needsFace = force || !enrichment.hasFace;
		if (isDescriptionQueueConfigured() && needsDescription) {
			await runPipelineStep(steps, "queue description job", () =>
				enqueueImageDescription(sectionId, section, filePath, variant, force),
			);
		} else {
			addPipelineStep(
				steps,
				"queue description job",
				"skipped",
				isDescriptionQueueConfigured() ? "description already present" : "description queue disabled",
			);
		}
		if (isVisualQueueConfigured() && needsVisual) {
			await runBestEffortPipelineStep(steps, "queue visual embedding job", () =>
				enqueueVisualEmbedding(sectionId, section, filePath, variant, force),
			);
		} else {
			addPipelineStep(
				steps,
				"queue visual embedding job",
				"skipped",
				isVisualQueueConfigured() ? "visual already indexed" : "visual queue disabled",
			);
		}
		if (isFaceQueueConfigured() && needsFace) {
			await runBestEffortPipelineStep(steps, "queue face job", () =>
				enqueueFaceAnalysis(sectionId, section, filePath, variant, force),
			);
		} else {
			addPipelineStep(
				steps,
				"queue face job",
				"skipped",
				isFaceQueueConfigured() ? "faces already indexed" : "face queue disabled",
			);
		}
	} else {
		if (!cachedMeta) {
			const data = await runPipelineStep(steps, "probe video metadata", () =>
				new Promise((resolve, reject) =>
					FfmpegCommand.ffprobe(joinContainedSectionPath(section.path, filePath), (error, result) =>
						error ? reject(error) : resolve(result),
					),
				),
			);
			await runPipelineStep(steps, "store video metadata", () =>
				storeVideoMetadata({ sectionId, section, filePath, data }),
			);
		} else {
			addPipelineStep(steps, "probe video metadata", "skipped", "metadata already present");
		}
		addPipelineStep(steps, "queue description job", "skipped", "not an image");
		addPipelineStep(steps, "queue face job", "skipped", "not an image");
		if (isVisualQueueConfigured()) {
			const force = payload?.force ?? false;
			let needsVisual = force;
			if (!needsVisual) {
				const storedMeta = await readStoredMetaForFile(section, filePath);
				const enrichment = await inspectFileEnrichment({
					section,
					filePath,
					variant,
					meta: storedMeta,
					checkVisual: true,
					checkFace: false,
				});
				needsVisual = !enrichment.hasVisual;
			}
			if (needsVisual) {
				await runBestEffortPipelineStep(steps, "queue visual embedding job", () =>
					enqueueVisualEmbedding(sectionId, section, filePath, variant, force),
				);
			} else {
				addPipelineStep(steps, "queue visual embedding job", "skipped", "visual already indexed");
			}
		}
	}
	return withPipeline({
		action: mediaJobNames.warmSectionFile,
		filePath: filePath.join("/"),
		kind: thumb.kind,
		source: thumb.source,
	}, steps);
}

async function enqueueVisualEmbedding(
	sectionId,
	section,
	filePath,
	variant,
	force = false,
) {
	if (!isVisualQueueConfigured()) {
		return null;
	}
	const queue = new VisualQueue();
	return queue.enqueue({
		action: visualJobActions.generateVisualEmbedding,
		sectionId,
		section,
		filePath,
		variant,
		force,
	});
}

async function enqueueFaceAnalysis(
	sectionId,
	section,
	filePath,
	variant,
	force = false,
) {
	if (!isFaceQueueConfigured()) {
		return null;
	}
	const queue = new FaceQueue();
	return queue.enqueue({
		action: faceJobActions.analyzeFaces,
		sectionId,
		section,
		filePath,
		variant,
		force,
	});
}

async function enqueueImageDescription(
sectionId,
section,
filePath,
variant,
force = false,
) {
if (!isDescriptionQueueConfigured()) {
	return null;
}
const queue = new DescriptionQueue();
return queue.enqueue({
	action: descriptionJobActions.generateImageDescription,
	sectionId,
	section,
	filePath,
	variant,
	force,
});
}
