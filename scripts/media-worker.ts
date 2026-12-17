// @ts-nocheck
import "../lib/system/load-env.ts";
import process from "process";
import { Queue, Worker } from "bullmq";
import { closeRedisClient } from "../lib/system/cache.ts";
import { writeJobLog } from "../lib/system/job-log.ts";
import { processScanJob } from "../lib/media/scan-processor.ts";
import { scanQueueName, scanQueuePrefix } from "../lib/media/scan-queue.ts";
import {
	getMediaQueueConnection,
	getWorkerConcurrency,
	getWorkerLockDurationMs,
	mediaQueueName,
	mediaQueuePrefix,
	processMediaJob,
	resolveMediaJobName,
} from "../lib/media/media-worker.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { getThumbQueueUrl } from "../lib/media/thumb-jobs.ts";
import { getDescriptionQueueUrl } from "../lib/media/description-jobs.ts";
import { getVisualQueueUrl } from "../lib/media/visual-jobs.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("media-worker");

function formatEndpoint(rawUrl?: string | null) {
	if (!rawUrl) {
		return "not configured";
	}
	try {
		const url = new URL(rawUrl);
		return `${url.protocol}//${url.hostname}:${url.port || "(default)"}${url.pathname === "/" ? "" : url.pathname}`;
	} catch {
		return "invalid URL";
	}
}

{
	const mediaConnection = getMediaQueueConnection();
	logger.log("media_worker.endpoints", {
		"redis.media": `${mediaConnection.host}:${mediaConnection.port}/${mediaConnection.db ?? 0}`,
		"redis.thumbQueue": formatEndpoint(getThumbQueueUrl()),
		"redis.descriptionQueue": formatEndpoint(getDescriptionQueueUrl()),
		"redis.visualQueue": formatEndpoint(getVisualQueueUrl()),
		"kv.thumb": formatEndpoint(process.env.THUMB_KV_URL?.trim() || process.env.REDIS_URL?.trim()),
	});
}

const queue = new Queue(mediaQueueName, {
	connection: getMediaQueueConnection(),
	prefix: mediaQueuePrefix,
});
let processedThisRun = 0;
let totalObserved = 0;

const worker = new Worker(
	mediaQueueName,
	async (job) => {
		await writeJobLog(queue, job, `Started ${job.name}`);
		try {
			const result = await processMediaJob(job.name, job.data);
			const steps = Array.isArray(result?.pipeline?.steps) ? result.pipeline.steps : [];
			for (const step of steps) {
				await writeJobLog(queue, job, `${step.label}: ${step.status}${step.detail ? ` — ${step.detail}` : ""}`);
			}
			await writeJobLog(queue, job, "Completed");
			return result;
		} catch (error) {
			await writeJobLog(queue, job, `Failed: ${error instanceof Error ? error.message : String(error)}`);
			throw error;
		}
	},
	{
		connection: getMediaQueueConnection(),
		concurrency: getWorkerConcurrency(),
		lockDuration: getWorkerLockDurationMs(),
		lockRenewTime: Math.max(Math.floor(getWorkerLockDurationMs() / 3), 15_000),
		prefix: mediaQueuePrefix,
	},
);

const scanWorker = new Worker(
	scanQueueName,
	(job) => processScanJob(job),
	{
		connection: getMediaQueueConnection(),
		prefix: scanQueuePrefix,
		concurrency: 1,
		lockDuration: getWorkerLockDurationMs(),
		lockRenewTime: Math.max(Math.floor(getWorkerLockDurationMs() / 3), 15_000),
	},
);
scanWorker.on("error", (error) => console.error("scan_worker.runtime", { "scan_worker.result": "failed", "error.message": error.message }));
scanWorker.on("failed", (job, error) => console.error("scan_worker.job", { "scan_worker.result": "failed", "job.id": job?.id ?? "", "error.message": error.message }));
scanWorker.on("stalled", (jobId) => console.warn("scan_worker.job", { "scan_worker.result": "retried", "job.id": jobId }));

async function logQueueDepth() {
	const counts = await queue.getJobCounts("waiting", "active", "delayed");
	const active = counts.active ?? 0;
	const queued = (counts.waiting ?? 0) + (counts.delayed ?? 0);
	const currentTotal = processedThisRun + active + queued;
	totalObserved = Math.max(totalObserved, currentTotal);
	logger.log("media_worker.queue_depth", {
		"media_worker.result": "succeeded",
		"queue.processed": processedThisRun,
		"queue.active": active,
		"queue.queued": queued,
		"queue.observed_total": totalObserved,
	});
}

function formatJobFilePath(filePath) {
	if (Array.isArray(filePath)) {
		return filePath.join("/") || "unknown";
	}
	return typeof filePath === "string" && filePath.length > 0 ? filePath : "unknown";
}

worker.on("ready", () => {
	logger.log("media_worker.start", {
		"media_worker.result": "succeeded",
		"queue.name": mediaQueueName,
		"queue.prefix": mediaQueuePrefix,
		"worker.concurrency": getWorkerConcurrency(),
	});
	void logQueueDepth().catch((error) => {
		console.error("media_worker.queue_depth", { "media_worker.result": "failed", "error.message": error.message });
	});
});

worker.on("completed", (job, result) => {
	const filePath = formatJobFilePath(result?.filePath || job?.data?.filePath);
	logger.log("media_worker.job", {
		"media_worker.result": "completed",
		"job.id": job?.id ?? "",
		"media.file_path": filePath,
	});
	processedThisRun += 1;
	void logQueueDepth().catch((error) => {
		console.error("media_worker.queue_depth", { "media_worker.result": "failed", "error.message": error.message });
	});
});

worker.on("failed", (job, error) => {
	const jobName = job ? resolveMediaJobName(job.name, job.data) : "unknown";
	const filePath = formatJobFilePath(job?.data?.filePath);
	console.error("media_worker.job", { "media_worker.result": "failed", "job.id": job?.id ?? "", "job.name": jobName, "media.file_path": filePath, "error.message": error.message });
	processedThisRun += 1;
	void logQueueDepth().catch((queueError) => {
		console.error("media_worker.queue_depth", { "media_worker.result": "failed", "error.message": queueError.message });
	});
});

worker.on("error", (error) => {
	console.error("media_worker.runtime", { "media_worker.result": "failed", "error.message": error.message });
});

let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	logger.log("media_worker.shutdown", { "media_worker.result": "started", "process.signal": signal });
	await scanWorker.close().catch((error) => {
		console.error("media_worker.shutdown", { "media_worker.result": "failed", "worker.name": "scan", "error.message": error.message });
		exitCode = 1;
	});
	await worker.close().catch((error) => {
		console.error("media_worker.shutdown", { "media_worker.result": "failed", "worker.name": "media", "error.message": error.message });
		exitCode = 1;
	});
	await queue.close().catch((error) => {
		console.error("media_worker.shutdown", { "media_worker.result": "failed", "worker.name": "queue", "error.message": error.message });
		exitCode = 1;
	});
	await Promise.allSettled([closeThumbKvClient(), closeRedisClient()]);
	logger.log("media_worker.shutdown", {
		"media_worker.result": exitCode === 0 ? "completed" : "failed",
	});
	process.exit(exitCode);
}

process.on("SIGINT", () => {
	void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
	void shutdown("SIGTERM");
});
process.on("uncaughtException", (error) => {
	console.error("media_worker.runtime", { "media_worker.result": "failed", "error.message": error.message });
	void shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (error) => {
	console.error("media_worker.runtime", { "media_worker.result": "failed", "error.message": error instanceof Error ? error.message : String(error) });
	void shutdown("unhandledRejection", 1);
});

await Promise.all([worker.waitUntilReady(), scanWorker.waitUntilReady()]);
await new Promise(() => {});
