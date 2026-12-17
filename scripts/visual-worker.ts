import "../lib/system/load-env.ts";
import process from "node:process";
import { Queue, Worker } from "bullmq";
import { closeRedisClient } from "../lib/system/cache.ts";
import { writeJobLog } from "../lib/system/job-log.ts";
import { Logger } from "../lib/system/logger.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import {
	isVisualQueueConfigured,
	visualJobActions,
	visualQueueName,
	visualQueuePrefix,
	type VisualJobData,
} from "../lib/media/visual-jobs.ts";
import { createVisualQueueConnection } from "../lib/media/visual-queue.ts";
import {
	getVisualWorkerLockDurationMs,
	processVisualJob,
	resolveVisualJobName,
} from "../lib/media/visual-worker.ts";
import { getVisualModelId } from "../lib/search/visual-search.ts";

const logger = new Logger("visual-worker");

if (!isVisualQueueConfigured()) {
	console.error("visual_worker.configuration", {
		"visual_worker.result": "failed",
		"visual_worker.reason": "set VISUAL_QUEUE_URL, THUMB_QUEUE_URL, or BULLMQ_REDIS_URL and restart",
	});
	while (true) await new Promise((resolve) => setTimeout(resolve, 60_000));
}

let lastSiglipError = "";
while (true) {
	try {
		const modelId = await getVisualModelId();
		logger.log("visual_worker.model", {
			"visual_worker.result": "ready",
			"siglip.model_id": modelId,
		});
		break;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message !== lastSiglipError) {
			console.warn("visual_worker.model", {
				"visual_worker.result": "waiting",
				"visual_worker.reason": "waiting for SigLIP 2 service",
				"error.message": message,
			});
			lastSiglipError = message;
		}
		await new Promise((resolve) => setTimeout(resolve, 5000));
	}
}

const connection = createVisualQueueConnection();
if (!connection) {
	throw new Error("Visual queue is not configured");
}

const queue = new Queue(visualQueueName, {
	connection,
	prefix: visualQueuePrefix,
});

function getVisualWorkerConcurrency() {
	const parsed = Number(process.env.VISUAL_WORKER_CONCURRENCY ?? 2);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : 2;
}

function formatJobFilePath(filePath: unknown) {
	if (Array.isArray(filePath)) {
		return filePath.filter(Boolean).join("/");
	}
	if (typeof filePath === "string" && filePath.trim().length > 0) {
		return filePath.trim();
	}
	return "unknown-file";
}

let processedThisRun = 0;
let totalObserved = 0;
const concurrency = getVisualWorkerConcurrency();

const worker = new Worker<VisualJobData>(
	visualQueueName,
	async (job) => {
		await writeJobLog(queue, job, `Started ${job.name}`);
		try {
			const result = await processVisualJob(job.name, job.data);
			const detail =
				"reason" in result && result.reason
					? `: ${result.reason}`
					: "dimensions" in result && result.dimensions
						? `: ${result.dimensions}d`
						: "";
			await writeJobLog(queue, job, `Completed${detail}`);
			return result;
		} catch (error) {
			await writeJobLog(
				queue,
				job,
				`Failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			throw error;
		}
	},
	{
		connection,
		concurrency,
		lockDuration: getVisualWorkerLockDurationMs(),
		lockRenewTime: Math.max(Math.floor(getVisualWorkerLockDurationMs() / 3), 15_000),
		prefix: visualQueuePrefix,
	},
);

async function logQueueDepth() {
	const counts = await queue.getJobCounts("waiting", "active", "delayed");
	const active = counts.active ?? 0;
	const queued = (counts.waiting ?? 0) + (counts.delayed ?? 0);
	const currentTotal = processedThisRun + active + queued;
	totalObserved = Math.max(totalObserved, currentTotal);
	logger.log("visual_worker.queue_depth", {
		"visual_worker.result": "succeeded",
		"queue.processed": processedThisRun,
		"queue.active": active,
		"queue.queued": queued,
		"queue.observed_total": totalObserved,
	});
}

worker.on("ready", () => {
	logger.log("visual_worker.start", {
		"visual_worker.result": "succeeded",
		"queue.name": visualQueueName,
		"queue.prefix": visualQueuePrefix,
		"worker.concurrency": concurrency,
	});
	void logQueueDepth().catch((error) => {
		console.error("visual_worker.queue_depth", {
			"visual_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
	});
});

worker.on("active", (job) => {
	const jobName = resolveVisualJobName(job.name, job.data);
	if (jobName === visualJobActions.generateVisualEmbedding) {
		logger.log("visual_worker.job", {
			"visual_worker.result": "started",
			"job.id": job.id ?? "",
			"media.file_path": formatJobFilePath(job.data?.filePath),
		});
	}
});

worker.on("completed", (job, result) => {
	const filePath = formatJobFilePath(result?.filePath ?? job?.data?.filePath);
	logger.log("visual_worker.job", {
		"visual_worker.result": "completed",
		"job.id": job.id ?? "",
		"media.file_path": filePath,
		"job.reason": "reason" in result ? (result.reason ?? "") : "",
	});
	processedThisRun += 1;
	void logQueueDepth().catch((error) => {
		console.error("visual_worker.queue_depth", {
			"visual_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
	});
});

worker.on("failed", (job, error) => {
	const jobName = job ? resolveVisualJobName(job.name, job.data) : "unknown";
	console.error("visual_worker.job", {
		"visual_worker.result": "failed",
		"job.id": job?.id ?? "",
		"job.name": jobName,
		"error.message": error.message,
	});
	processedThisRun += 1;
	void logQueueDepth().catch((queueError) => {
		console.error("visual_worker.queue_depth", {
			"visual_worker.result": "failed",
			"error.message": queueError instanceof Error ? queueError.message : String(queueError),
		});
	});
});

worker.on("error", (error) => {
	console.error("visual_worker.runtime", {
		"visual_worker.result": "failed",
		"error.message": error.message,
	});
});

let shuttingDown = false;

async function shutdown(signal: string, exitCode = 0) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	logger.log("visual_worker.shutdown", {
		"visual_worker.result": "started",
		"process.signal": signal,
	});
	await worker.close().catch((error) => {
		console.error("visual_worker.shutdown", {
			"visual_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		exitCode = 1;
	});
	await queue.close().catch((error) => {
		console.error("visual_worker.shutdown", {
			"visual_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		exitCode = 1;
	});
	await Promise.allSettled([closeThumbKvClient(), closeRedisClient()]);
	logger.log("visual_worker.shutdown", {
		"visual_worker.result": exitCode === 0 ? "completed" : "failed",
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
	console.error("visual_worker.runtime", {
		"visual_worker.result": "failed",
		"error.message": error.message,
	});
	void shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (error) => {
	console.error("visual_worker.runtime", {
		"visual_worker.result": "failed",
		"error.message": error instanceof Error ? error.message : String(error),
	});
	void shutdown("unhandledRejection", 1);
});

await worker.waitUntilReady();
await new Promise(() => {});
