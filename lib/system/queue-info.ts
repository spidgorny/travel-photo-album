import type { JobType, Queue } from "bullmq";
import { getDescriptionQueue } from "../media/description-queue";
import {
	descriptionQueueName,
	descriptionQueuePrefix,
	getDescriptionQueueUrl,
	getDescriptionWorkerConcurrency,
} from "../media/description-jobs";
import { getFaceQueue } from "../media/face-queue";
import {
	faceQueueName,
	faceQueuePrefix,
	getFaceQueueUrl,
	getFaceWorkerConcurrency,
} from "../media/face-jobs";
import { getScanQueue, scanQueueName, scanQueuePrefix } from "../media/scan-queue";
import { getThumbQueue } from "../media/thumb-queue";
import {
	getThumbQueueUrl,
	getThumbWorkerConcurrency,
	thumbQueueName,
	thumbQueuePrefix,
} from "../media/thumb-jobs";
import { getVisualQueue } from "../media/visual-queue";
import {
	getVisualQueueUrl,
	getVisualWorkerConcurrency,
	visualQueueName,
	visualQueuePrefix,
} from "../media/visual-jobs";

const queueCountTypes = [
	"waiting",
	"active",
	"delayed",
	"completed",
	"failed",
	"paused",
] as const;

type QueueCounts = Record<(typeof queueCountTypes)[number], number>;

type QueueDurationHistogramBucket = {
	startMs: number;
	endMs: number;
	count: number;
	includesLowerTail?: boolean;
	includesUpperTail?: boolean;
};

type QueueTimingStats = {
	averageSuccessfulJobTimeMs: number | null;
	sampledSuccessfulJobs: number;
	durationHistogram: QueueDurationHistogramBucket[];
	throughputJobsPerMinute: number | null;
	pipelineStepStats: QueuePipelineStepStat[];
	pipelineSampledJobs: number;
};

export interface QueuePipelineStepStat {
	id: string;
	label: string;
	runs: number;
	measuredRuns: number;
	jobsCovered: number;
	done: number;
	failed: number;
	skipped: number;
	totalDurationMs: number;
	averageDurationMs: number | null;
	medianDurationMs: number | null;
	p95DurationMs: number | null;
	maxDurationMs: number | null;
	sharePercent: number;
	typicalSharePercent: number;
}

interface RawPipelineStep {
	label?: unknown;
	status?: unknown;
	durationMs?: unknown;
}

interface PipelineStepCategory {
	id: string;
	label: string;
	nested?: boolean;
	parentForNested?: boolean;
}

const PIPELINE_STEP_CATEGORIES: Record<string, PipelineStepCategory> = {
	"inspect existing thumb + metadata": { id: "cache-lookup", label: "Check Kvrocks cache" },
	"read cached thumbnail": { id: "cached-thumbnail-read", label: "Read cached thumbnail" },
	"read source image": { id: "source-read", label: "Read source image (NAS)" },
	"parse thumbnail dimensions": {
		id: "thumbnail-dimensions",
		label: "Parse thumbnail dimensions",
		nested: true,
	},
	"resize + encode thumbnail": {
		id: "thumbnail-resize",
		label: "Resize + encode thumbnail (sharp)",
		nested: true,
	},
	"extract dominant colour": {
		id: "dominant-colour",
		label: "Extract dominant colour",
		nested: true,
	},
	"extract dominant color": {
		id: "dominant-colour",
		label: "Extract dominant colour",
		nested: true,
	},
	"build thumbnail buffer": {
		id: "thumbnail-build",
		label: "Thumbnail build (other)",
		parentForNested: true,
	},
	"generate thumbnail": { id: "thumbnail-generate", label: "Generate thumbnail" },
	"store generated thumbnail": { id: "thumbnail-store", label: "Store thumbnail in Kvrocks" },
	"parse image dimensions": {
		id: "metadata-dimensions",
		label: "Parse image dimensions",
		nested: true,
	},
	"extract gps / exif": {
		id: "gps-exif",
		label: "Extract GPS / EXIF",
		nested: true,
	},
	"reverse geocode gps": {
		id: "geocode",
		label: "Reverse-geocode GPS",
		nested: true,
	},
	"read stored metadata": {
		id: "stored-metadata-read",
		label: "Read stored metadata",
		nested: true,
	},
	"load stored metadata baseline": {
		id: "stored-metadata-read",
		label: "Read stored metadata",
	},
	"calculate phash from thumbnail": {
		id: "phash",
		label: "Calculate pHash",
		nested: true,
	},
	"calculate phash from source": {
		id: "phash",
		label: "Calculate pHash",
		nested: true,
	},
	"calculate phash": { id: "phash", label: "Calculate pHash", nested: true },
	"build image metadata": {
		id: "metadata-build",
		label: "Build metadata (other)",
		parentForNested: true,
	},
	"refresh metadata from source": {
		id: "metadata-build",
		label: "Build metadata (other)",
		parentForNested: true,
	},
	"store metadata": { id: "metadata-store", label: "Store metadata" },
	"store refreshed metadata": { id: "metadata-store", label: "Store metadata" },
	"store image metadata": { id: "metadata-store", label: "Store metadata" },
	"store video metadata": { id: "metadata-store", label: "Store metadata" },
	"probe video metadata": { id: "video-probe", label: "Probe video metadata" },
	"update search index": { id: "search-index", label: "Update Typesense text index" },
	"queue description job": { id: "queue-description", label: "Queue Ollama caption job" },
	"queue visual embedding job": {
		id: "queue-visual",
		label: "Queue SigLIP 2 embedding job",
	},
	"queue face job": {
		id: "queue-face",
		label: "Queue InsightFace job",
	},
	"refresh metadata from existing thumb": {
		id: "metadata-refresh",
		label: "Refresh metadata from thumbnail",
	},
};

function getPipelineStepCategory(label: string): PipelineStepCategory {
	const normalized = label.trim().toLowerCase();
	return (
		PIPELINE_STEP_CATEGORIES[normalized] ?? {
			id: `other:${normalized}`,
			label: label.trim(),
		}
	);
}

function parsePipelineSteps(returnValue: unknown): RawPipelineStep[] {
	let parsed: unknown = returnValue;
	if (typeof parsed === "string") {
		try {
			parsed = JSON.parse(parsed) as unknown;
		} catch {
			return [];
		}
	}
	if (!parsed || typeof parsed !== "object") {
		return [];
	}
	const pipeline = (parsed as { pipeline?: unknown }).pipeline;
	if (!pipeline || typeof pipeline !== "object") {
		return [];
	}
	const steps = (pipeline as { steps?: unknown }).steps;
	return Array.isArray(steps) ? (steps as RawPipelineStep[]) : [];
}

export function summarizeMediaPipelineSteps(
	jobs: ReadonlyArray<{ returnvalue?: unknown; finishedOn?: number | null }>,
	maxJobs = 250,
): { sampledJobs: number; steps: QueuePipelineStepStat[] } {
	const sortedJobs = [...jobs]
		.filter((job) => parsePipelineSteps(job.returnvalue).length > 0)
		.sort((left, right) => (right.finishedOn ?? 0) - (left.finishedOn ?? 0))
		.slice(0, Math.max(0, maxJobs));

	type Accumulator = {
		id: string;
		label: string;
		runs: number;
		done: number;
		failed: number;
		skipped: number;
		totalDurationMs: number;
		durationsMs: number[];
		jobIds: Set<number>;
		shareByJob: Map<number, number>;
	};

	const byCategory = new Map<string, Accumulator>();

	for (const [jobIndex, job] of sortedJobs.entries()) {
		const rawSteps = parsePipelineSteps(job.returnvalue);
		let pendingNestedDurationMs = 0;
		const jobCategoryDurations = new Map<string, number>();

		const addContribution = (
			category: PipelineStepCategory,
			status: string,
			durationMs: number,
		) => {
			let acc = byCategory.get(category.id);
			if (!acc) {
				acc = {
					id: category.id,
					label: category.label,
					runs: 0,
					done: 0,
					failed: 0,
					skipped: 0,
					totalDurationMs: 0,
					durationsMs: [],
					jobIds: new Set<number>(),
					shareByJob: new Map<number, number>(),
				};
				byCategory.set(category.id, acc);
			}
			acc.runs += 1;
			acc.jobIds.add(jobIndex);
			if (status === "skipped") {
				acc.skipped += 1;
				return;
			}
			if (status === "failed") {
				acc.failed += 1;
			} else {
				acc.done += 1;
			}
			const measuredDurationMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
			acc.totalDurationMs += measuredDurationMs;
			acc.durationsMs.push(measuredDurationMs);
			jobCategoryDurations.set(
				category.id,
				(jobCategoryDurations.get(category.id) ?? 0) + measuredDurationMs,
			);
		};

		for (const rawStep of rawSteps) {
			const label = typeof rawStep.label === "string" ? rawStep.label : "";
			if (!label) {
				continue;
			}
			const status = typeof rawStep.status === "string" ? rawStep.status : "done";
			const durationMs =
				typeof rawStep.durationMs === "number" && rawStep.durationMs > 0 ? rawStep.durationMs : 0;
			const category = getPipelineStepCategory(label);

			if (category.nested) {
				addContribution(category, status, durationMs);
				if (status !== "skipped") {
					pendingNestedDurationMs += durationMs;
				}
				continue;
			}

			if (category.parentForNested) {
				addContribution(category, status, Math.max(0, durationMs - pendingNestedDurationMs));
			} else {
				addContribution(category, status, durationMs);
			}
			pendingNestedDurationMs = 0;
		}

		const jobTotalDurationMs = [...jobCategoryDurations.values()].reduce(
			(sum, value) => sum + value,
			0,
		);
		if (jobTotalDurationMs > 0) {
			for (const [categoryId, durationMs] of jobCategoryDurations) {
				byCategory
					.get(categoryId)
					?.shareByJob.set(jobIndex, (durationMs / jobTotalDurationMs) * 100);
			}
		}
	}

	const totalMeasuredMs = [...byCategory.values()].reduce(
		(sum, acc) => sum + acc.totalDurationMs,
		0,
	);

	const steps: QueuePipelineStepStat[] = [...byCategory.values()]
		.map((acc) => {
			const sortedDurations = [...acc.durationsMs].sort((a, b) => a - b);
			const allJobShares = Array.from({ length: sortedJobs.length }, () => 0);
			for (const [jobIndex, share] of acc.shareByJob) {
				allJobShares[jobIndex] = share;
			}
			const sortedShares = [...allJobShares].sort((a, b) => a - b);
			return {
				id: acc.id,
				label: acc.label,
				runs: acc.runs,
				measuredRuns: acc.durationsMs.length,
				jobsCovered: acc.jobIds.size,
				done: acc.done,
				failed: acc.failed,
				skipped: acc.skipped,
				totalDurationMs: acc.totalDurationMs,
				averageDurationMs: sortedDurations.length
					? acc.totalDurationMs / sortedDurations.length
					: null,
				medianDurationMs: sortedDurations.length
					? getPercentile(sortedDurations, 0.5)
					: null,
				p95DurationMs: sortedDurations.length
					? getPercentile(sortedDurations, 0.95)
					: null,
				maxDurationMs: sortedDurations.length
					? sortedDurations[sortedDurations.length - 1]
					: null,
				sharePercent: totalMeasuredMs > 0 ? (acc.totalDurationMs / totalMeasuredMs) * 100 : 0,
				typicalSharePercent: sortedJobs.length
					? getPercentile(sortedShares, 0.5)
					: 0,
			};
		})
		.sort((a, b) => b.totalDurationMs - a.totalDurationMs || a.label.localeCompare(b.label));

	return { sampledJobs: sortedJobs.length, steps };
}

export function computeRecentJobsPerMinute(
	finishedOnTimestamps: readonly number[],
	options: {
		nowMs?: number;
		windowMs?: number;
		sampleTruncated?: boolean;
	} = {},
): number | null {
	const windowMs = options.windowMs ?? 5 * 60_000;
	const valid = finishedOnTimestamps
		.filter((value) => Number.isFinite(value) && value > 0)
		.sort((a, b) => b - a);
	if (!valid.length) {
		return null;
	}

	const latest = valid[0];
	const anchor = Math.max(options.nowMs ?? Date.now(), latest);
	const windowStart = anchor - windowMs;
	const inWindow = valid.filter((value) => value >= windowStart);
	if (!inWindow.length) {
		return 0;
	}

	if (options.sampleTruncated && inWindow.length === valid.length) {
		const spanMs = latest - valid[valid.length - 1];
		const denominatorMs = Math.max(spanMs, 60_000);
		return (inWindow.length / denominatorMs) * 60_000;
	}

	return (inWindow.length / windowMs) * 60_000;
}

const QUEUE_INFO_CACHE_TTL_MS = 4_000;
const QUEUE_TIMING_TIMEOUT_MS = 4_000;
const QUEUE_SINGLE_TIMEOUT_MS = 8_000;

let cachedQueueInfo: {
	expiresAt: number;
	promise: Promise<Awaited<ReturnType<typeof computeQueueInfo>>>;
} | null = null;

export async function getQueueInfo() {
	const now = Date.now();
	if (cachedQueueInfo && cachedQueueInfo.expiresAt > now) {
		return cachedQueueInfo.promise;
	}
	const promise = computeQueueInfo();
	cachedQueueInfo = { expiresAt: now + QUEUE_INFO_CACHE_TTL_MS, promise };
	try {
		return await promise;
	} catch (error) {
		cachedQueueInfo = null;
		throw error;
	}
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), timeoutMs);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

function emptyTimingStats(): QueueTimingStats {
	return {
		averageSuccessfulJobTimeMs: null,
		sampledSuccessfulJobs: 0,
		durationHistogram: [],
		throughputJobsPerMinute: null,
		pipelineStepStats: [],
		pipelineSampledJobs: 0,
	};
}

async function computeQueueInfo() {
	const thumbQueueUrl = getThumbQueueUrl();
	const descriptionQueueUrl = getDescriptionQueueUrl();
	const visualQueueUrl = getVisualQueueUrl();
	const faceQueueUrl = getFaceQueueUrl();
	const scanQueue = getScanQueue();
	const [thumbQueue, descriptionQueue, visualQueue, faceQueue] = await Promise.all([
		getThumbQueue(),
		getDescriptionQueue(),
		getVisualQueue(),
		getFaceQueue(),
	]);

	const queueInfos = (
		await Promise.all([
			getSingleQueueInfo({
				label: "scan",
				queue: scanQueue,
				connectionUrl: thumbQueueUrl || null,
				name: scanQueueName,
				prefix: scanQueuePrefix,
				concurrency: 1,
			}),
			getSingleQueueInfo({
				label: "media",
				queue: thumbQueue,
				connectionUrl: thumbQueueUrl || null,
				name: thumbQueueName,
				prefix: thumbQueuePrefix,
				concurrency: getThumbWorkerConcurrency(),
			}),
			getSingleQueueInfo({
				label: "description",
				queue: descriptionQueue,
				connectionUrl: descriptionQueueUrl || null,
				name: descriptionQueueName,
				prefix: descriptionQueuePrefix,
				concurrency: getDescriptionWorkerConcurrency(),
			}),
			getSingleQueueInfo({
				label: "visual",
				queue: visualQueue,
				connectionUrl: visualQueueUrl || null,
				name: visualQueueName,
				prefix: visualQueuePrefix,
				concurrency: getVisualWorkerConcurrency(),
			}),
			getSingleQueueInfo({
				label: "faces",
				queue: faceQueue,
				connectionUrl: faceQueueUrl || null,
				name: faceQueueName,
				prefix: faceQueuePrefix,
				concurrency: getFaceWorkerConcurrency(),
			}),
		])
	).filter((queueInfo): queueInfo is NonNullable<typeof queueInfo> => Boolean(queueInfo));

	if (queueInfos.length === 0) {
		return {
			configured: false,
			connectionUrl: thumbQueueUrl || descriptionQueueUrl || visualQueueUrl || faceQueueUrl || null,
			name: [scanQueueName, thumbQueueName, descriptionQueueName, visualQueueName, faceQueueName]
				.filter(Boolean)
				.join(", "),
			prefix: [
				scanQueuePrefix,
				thumbQueuePrefix,
				descriptionQueuePrefix,
				visualQueuePrefix,
				faceQueuePrefix,
			]
				.filter(Boolean)
				.join(", "),
			counts: emptyQueueCounts(),
			totalQueued: 0,
			totalProcessed: 0,
			averageSuccessfulJobTimeMs: null,
			sampledSuccessfulJobs: 0,
			durationHistogram: [],
			throughputJobsPerMinute: null,
			pipelineStepStats: [],
			pipelineSampledJobs: 0,
			queues: [],
		};
	}

	const counts = queueInfos.reduce<QueueCounts>((summary, queueInfo) => {
		for (const countType of queueCountTypes) {
			summary[countType] += queueInfo.counts[countType] ?? 0;
		}
		return summary;
	}, emptyQueueCounts());

	return {
		configured: true,
		connectionUrl:
			queueInfos.length === 1
				? queueInfos[0]?.connectionUrl ?? null
				: [thumbQueueUrl, descriptionQueueUrl, visualQueueUrl, faceQueueUrl]
						.filter(Boolean)
						.join(", "),
		name: queueInfos.map((queueInfo) => queueInfo.name).join(", "),
		prefix: queueInfos.map((queueInfo) => queueInfo.prefix).join(", "),
		counts,
		totalQueued:
			(counts.waiting ?? 0) +
			(counts.active ?? 0) +
			(counts.delayed ?? 0) +
			(counts.paused ?? 0),
		totalProcessed: (counts.completed ?? 0) + (counts.failed ?? 0),
		...mergeQueueTimingStats(queueInfos),
		queues: queueInfos,
	};
}

async function getSingleQueueInfo({
	label,
	queue,
	connectionUrl,
	name,
	prefix,
	concurrency,
}: {
	label: "scan" | "media" | "description" | "visual" | "faces";
	queue: Queue | null;
	connectionUrl: string | null;
	name: string;
	prefix: string;
	concurrency: number;
}) {
	if (!queue) {
		return connectionUrl
			? {
					label,
					configured: false,
					connectionUrl,
					name,
					prefix,
					concurrency,
					counts: emptyQueueCounts(),
					averageSuccessfulJobTimeMs: null,
					sampledSuccessfulJobs: 0,
					durationHistogram: [],
					throughputJobsPerMinute: null,
					pipelineStepStats: [],
					pipelineSampledJobs: 0,
			  }
			: null;
	}

	const countsAndTiming = await withTimeout(
		Promise.all([
			// "paused" is no longer part of bullmq's JobType union, but the state key
			// still exists and getCounts resolves it at runtime.
			queue.getJobCounts(...(queueCountTypes as unknown as JobType[])),
			getQueueTimingStats(queue, label),
		]) as Promise<
			[
				Awaited<ReturnType<typeof queue.getJobCounts>>,
				Awaited<ReturnType<typeof getQueueTimingStats>>,
			]
		>,
		QUEUE_SINGLE_TIMEOUT_MS,
		null,
	).catch(() => null);

	if (!countsAndTiming) {
		return {
			label,
			configured: false,
			connectionUrl,
			name,
			prefix,
			concurrency,
			error: `Timed out or failed after ${QUEUE_SINGLE_TIMEOUT_MS}ms`,
			counts: emptyQueueCounts(),
			...emptyTimingStats(),
		};
	}
	const [counts, timingStats] = countsAndTiming;
	return {
		label,
		configured: true,
		connectionUrl,
		name,
		prefix,
		concurrency,
		counts: {
			waiting: counts.waiting ?? 0,
			active: counts.active ?? 0,
			delayed: counts.delayed ?? 0,
			completed: counts.completed ?? 0,
			failed: counts.failed ?? 0,
			paused: counts.paused ?? 0,
		},
		...timingStats,
	};
}

async function getQueueTimingStats(
	queue: Queue,
	label: "scan" | "media" | "description" | "visual" | "faces",
): Promise<QueueTimingStats> {
	// Hydrating up to 2,000 jobs per queue is the expensive part of queue-info.
	// Bound it so one slow/unreachable queue degrades to empty timing stats
	// instead of hanging the whole dashboard.
	return withTimeout(
		computeQueueTimingStats(queue, label),
		QUEUE_TIMING_TIMEOUT_MS,
		emptyTimingStats(),
	);
}

async function computeQueueTimingStats(
	queue: Queue,
	label: "scan" | "media" | "description" | "visual" | "faces",
): Promise<QueueTimingStats> {
	const [completedJobs, failedJobs] = await Promise.all([
		queue.getJobs(["completed"], 0, 999, false),
		queue.getJobs(["failed"], 0, 999, false).catch(() => []),
	]);
	let totalDurationMs = 0;
	let sampledSuccessfulJobs = 0;
	const successfulDurations: number[] = [];
	const finishedOnTimestamps: number[] = [];

	for (const job of completedJobs) {
		if (!job) {
			continue;
		}
		if (typeof job.finishedOn === "number" && job.finishedOn > 0) {
			finishedOnTimestamps.push(job.finishedOn);
		}
		if (
			typeof job.processedOn !== "number" ||
			typeof job.finishedOn !== "number" ||
			job.finishedOn < job.processedOn
		) {
			continue;
		}

		const durationMs = job.finishedOn - job.processedOn;
		totalDurationMs += durationMs;
		sampledSuccessfulJobs += 1;
		successfulDurations.push(durationMs);
	}

	// Throughput counts every finished attempt outcome (completed + failed), so a
	// stage that is actively processing but currently failing does not read as 0/min.
	// Averages/histograms below still use successful jobs only.
	for (const job of failedJobs) {
		if (job && typeof job.finishedOn === "number" && job.finishedOn > 0) {
			finishedOnTimestamps.push(job.finishedOn);
		}
	}

	const throughputJobsPerMinute = computeRecentJobsPerMinute(finishedOnTimestamps, {
		sampleTruncated: completedJobs.length >= 1000 || failedJobs.length >= 1000,
	});
	const pipeline =
		label === "media"
			? summarizeMediaPipelineSteps(
					completedJobs.map((job) =>
						job
							? {
									returnvalue: (job as { returnvalue?: unknown }).returnvalue,
									finishedOn: job.finishedOn ?? null,
								}
							: { returnvalue: undefined, finishedOn: null },
					),
					250,
				)
			: { sampledJobs: 0, steps: [] as QueuePipelineStepStat[] };

	return {
		averageSuccessfulJobTimeMs:
			sampledSuccessfulJobs > 0 ? totalDurationMs / sampledSuccessfulJobs : null,
		sampledSuccessfulJobs,
		durationHistogram: buildDurationHistogram(successfulDurations),
		throughputJobsPerMinute,
		pipelineStepStats: pipeline.steps,
		pipelineSampledJobs: pipeline.sampledJobs,
	};
}

function mergeQueueTimingStats(
	queueInfos: Array<{
		averageSuccessfulJobTimeMs: number | null;
		sampledSuccessfulJobs: number;
		throughputJobsPerMinute?: number | null;
		pipelineSampledJobs?: number;
	}>,
): QueueTimingStats {
	let totalDurationMs = 0;
	let sampledSuccessfulJobs = 0;
	let throughputJobsPerMinute: number | null = null;
	let pipelineSampledJobs = 0;

	for (const queueInfo of queueInfos) {
		if (typeof queueInfo.throughputJobsPerMinute === "number") {
			throughputJobsPerMinute = (throughputJobsPerMinute ?? 0) + queueInfo.throughputJobsPerMinute;
		}
		pipelineSampledJobs += queueInfo.pipelineSampledJobs ?? 0;
		if (
			queueInfo.averageSuccessfulJobTimeMs === null ||
			queueInfo.sampledSuccessfulJobs <= 0
		) {
			continue;
		}

		totalDurationMs +=
			queueInfo.averageSuccessfulJobTimeMs * queueInfo.sampledSuccessfulJobs;
		sampledSuccessfulJobs += queueInfo.sampledSuccessfulJobs;
	}

	return {
		averageSuccessfulJobTimeMs:
			sampledSuccessfulJobs > 0 ? totalDurationMs / sampledSuccessfulJobs : null,
		sampledSuccessfulJobs,
		durationHistogram: [],
		throughputJobsPerMinute,
		pipelineStepStats: [],
		pipelineSampledJobs,
	};
}

function buildDurationHistogram(
	durationsMs: number[],
	targetBucketCount = 18,
): QueueDurationHistogramBucket[] {
	if (durationsMs.length === 0) {
		return [];
	}

	const sortedDurations = [...durationsMs].sort((left, right) => left - right);
	if (targetBucketCount <= 2) {
		return buildTailOnlyHistogram(sortedDurations, targetBucketCount);
	}

	const lowerTypicalDurationMs = getPercentile(sortedDurations, 0.1);
	const upperTypicalDurationMs = getPercentile(sortedDurations, 0.9);
	const typicalRangeMs = Math.max(
		upperTypicalDurationMs - lowerTypicalDurationMs,
		Math.max(getPercentile(sortedDurations, 0.5) * 0.35, 250),
	);
	const innerBucketCount = targetBucketCount - 2;
	const bucketSizeMs = chooseHistogramBucketSize(typicalRangeMs / innerBucketCount);
	const startMs = Math.max(0, Math.floor(lowerTypicalDurationMs / bucketSizeMs) * bucketSizeMs);
	const endMs = Math.max(startMs + bucketSizeMs, startMs + innerBucketCount * bucketSizeMs);
	const counts = Array.from({ length: targetBucketCount }, () => 0);
	let includesLowerTail = false;
	let includesUpperTail = false;

	for (const durationMs of sortedDurations) {
		if (durationMs < startMs) {
			counts[0] += 1;
			includesLowerTail = true;
			continue;
		}
		if (durationMs >= endMs) {
			counts[targetBucketCount - 1] += 1;
			includesUpperTail = true;
			continue;
		}
		const index = Math.min(
			targetBucketCount - 2,
			1 + Math.floor((durationMs - startMs) / bucketSizeMs),
		);
		counts[index] += 1;
	}

	return counts.map((count, index) => {
		if (index === 0) {
			return {
				startMs: 0,
				endMs: startMs,
				count,
				includesLowerTail,
				includesUpperTail: false,
			};
		}
		if (index === targetBucketCount - 1) {
			return {
				startMs: endMs,
				endMs: endMs + bucketSizeMs,
				count,
				includesLowerTail: false,
				includesUpperTail,
			};
		}
		const innerIndex = index - 1;
		return {
			startMs: startMs + innerIndex * bucketSizeMs,
			endMs: startMs + (innerIndex + 1) * bucketSizeMs,
			count,
			includesLowerTail: false,
			includesUpperTail: false,
		};
	});
}

function buildTailOnlyHistogram(
	sortedDurations: number[],
	targetBucketCount: number,
): QueueDurationHistogramBucket[] {
	const minDurationMs = sortedDurations[0] ?? 0;
	const maxDurationMs = sortedDurations[sortedDurations.length - 1] ?? minDurationMs;
	const bucketSizeMs = chooseHistogramBucketSize(
		Math.max(maxDurationMs - minDurationMs, 1) / Math.max(targetBucketCount, 1),
	);
	const startMs = Math.max(0, Math.floor(minDurationMs / bucketSizeMs) * bucketSizeMs);
	const counts = Array.from({ length: targetBucketCount }, () => 0);

	for (const durationMs of sortedDurations) {
		const index = Math.min(
			targetBucketCount - 1,
			Math.max(0, Math.floor((durationMs - startMs) / bucketSizeMs)),
		);
		counts[index] += 1;
	}

	return counts.map((count, index) => ({
		startMs: startMs + index * bucketSizeMs,
		endMs: startMs + (index + 1) * bucketSizeMs,
		count,
	}));
}

function getPercentile(sortedDurations: number[], percentile: number) {
	if (sortedDurations.length === 0) {
		return 0;
	}

	const clampedPercentile = Math.min(Math.max(percentile, 0), 1);
	const position = (sortedDurations.length - 1) * clampedPercentile;
	const lowerIndex = Math.floor(position);
	const upperIndex = Math.ceil(position);
	const lowerValue = sortedDurations[lowerIndex] ?? 0;
	const upperValue = sortedDurations[upperIndex] ?? lowerValue;
	if (lowerIndex === upperIndex) {
		return lowerValue;
	}
	const fraction = position - lowerIndex;
	return lowerValue + (upperValue - lowerValue) * fraction;
}

function chooseHistogramBucketSize(rawBucketSizeMs: number) {
	if (!Number.isFinite(rawBucketSizeMs) || rawBucketSizeMs <= 1) {
		return 1;
	}

	const magnitude = 10 ** Math.floor(Math.log10(rawBucketSizeMs));
	const normalized = rawBucketSizeMs / magnitude;

	if (normalized <= 1) {
		return magnitude;
	}
	if (normalized <= 2) {
		return 2 * magnitude;
	}
	if (normalized <= 2.5) {
		return 2.5 * magnitude;
	}
	if (normalized <= 5) {
		return 5 * magnitude;
	}
	return 10 * magnitude;
}

function emptyQueueCounts(): QueueCounts {
	return {
		waiting: 0,
		active: 0,
		delayed: 0,
		completed: 0,
		failed: 0,
		paused: 0,
	};
}
