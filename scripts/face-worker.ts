import "../lib/system/load-env.ts";
import process from "node:process";
import { Queue, Worker } from "bullmq";
import { closeRedisClient } from "../lib/system/cache.ts";
import { writeJobLog } from "../lib/system/job-log.ts";
import { Logger } from "../lib/system/logger.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import {
	faceJobActions,
	faceQueueName,
	faceQueuePrefix,
	getFaceWorkerConcurrency,
	isFaceQueueConfigured,
	type FaceJobData,
} from "../lib/media/face-jobs.ts";
import { createFaceQueueConnection } from "../lib/media/face-queue.ts";
import {
	getFaceWorkerLockDurationMs,
	processFaceJob,
	resolveFaceJobName,
} from "../lib/media/face-worker.ts";
import { PythonFaceAnalyzerPool } from "../lib/media/face-analyzer.ts";
import {
	clearFaceWorkerHeartbeat,
	writeFaceWorkerHeartbeat,
} from "../lib/media/face-worker-status.ts";

const logger = new Logger("face-worker");

if (!isFaceQueueConfigured()) {
	console.error("face_worker.configuration", {
		"face_worker.result": "failed",
		"face_worker.reason":
			"set FACE_QUEUE_URL, THUMB_QUEUE_URL, or BULLMQ_REDIS_URL and restart",
	});
	while (true) await new Promise((resolve) => setTimeout(resolve, 60_000));
}

const concurrency = getFaceWorkerConcurrency();
const analyzerPool = new PythonFaceAnalyzerPool(concurrency);

let lastStartupError = "";
while (true) {
	try {
		await analyzerPool.start();
		const info = analyzerPool.getReadyInfo();
		logger.log("face_worker.model", {
			"face_worker.result": "ready",
			"face.model": info.model,
			"face.known_people": info.peopleCount,
		});
		break;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message !== lastStartupError) {
			console.warn("face_worker.model", {
				"face_worker.result": "waiting",
				"face_worker.reason": "waiting for InsightFace model",
				"error.message": message,
			});
			lastStartupError = message;
		}
		await new Promise((resolve) => setTimeout(resolve, 5000));
	}
}

const connection = createFaceQueueConnection();
if (!connection) {
	throw new Error("Face queue is not configured");
}

const queue = new Queue(faceQueueName, {
	connection,
	prefix: faceQueuePrefix,
});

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
let lastCompletedAt: string | undefined;
let lastCompletedFile: string | undefined;
let lastError: string | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

function heartbeat() {
	const info = analyzerPool.getReadyInfo();
	return writeFaceWorkerHeartbeat({
		ready: true,
		model: info.model,
		peopleCount: info.peopleCount,
		concurrency,
		updatedAt: new Date().toISOString(),
		lastCompletedAt,
		lastCompletedFile,
		lastError,
	});
}

const worker = new Worker<FaceJobData>(
	faceQueueName,
	async (job) => {
		await writeJobLog(queue, job, `Started ${job.name}`);
		try {
			const result = await processFaceJob(job.name, job.data, {
				analyzer: analyzerPool,
			});
			const detail =
				"reason" in result && result.reason
					? `: ${result.reason}`
					: "faces" in result
						? `: ${result.faces} face(s)`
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
		lockDuration: getFaceWorkerLockDurationMs(),
		lockRenewTime: Math.max(
			Math.floor(getFaceWorkerLockDurationMs() / 3),
			15_000,
		),
		prefix: faceQueuePrefix,
	},
);

async function logQueueDepth() {
	const counts = await queue.getJobCounts("waiting", "active", "delayed");
	const active = counts.active ?? 0;
	const queued = (counts.waiting ?? 0) + (counts.delayed ?? 0);
	const currentTotal = processedThisRun + active + queued;
	totalObserved = Math.max(totalObserved, currentTotal);
	logger.log("face_worker.queue_depth", {
		"face_worker.result": "succeeded",
		"queue.processed": processedThisRun,
		"queue.active": active,
		"queue.queued": queued,
		"queue.observed_total": totalObserved,
	});
}

worker.on("ready", () => {
	logger.log("face_worker.start", {
		"face_worker.result": "succeeded",
		"queue.name": faceQueueName,
		"queue.prefix": faceQueuePrefix,
		"worker.concurrency": concurrency,
	});
	void heartbeat();
	heartbeatTimer = setInterval(() => void heartbeat(), 15_000);
	heartbeatTimer.unref?.();
	void logQueueDepth().catch((error) => {
		console.error("face_worker.queue_depth", {
			"face_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
	});
});

worker.on("active", (job) => {
	const jobName = resolveFaceJobName(job.name, job.data);
	if (jobName === faceJobActions.analyzeFaces) {
		logger.log("face_worker.job", {
			"face_worker.result": "started",
			"job.id": job.id ?? "",
			"media.file_path": formatJobFilePath(job.data?.filePath),
		});
	}
});

worker.on("completed", (job, result) => {
	const filePath = formatJobFilePath(result?.filePath ?? job?.data?.filePath);
	lastCompletedAt = new Date().toISOString();
	lastCompletedFile = filePath;
	lastError = undefined;
	logger.log("face_worker.job", {
		"face_worker.result": "completed",
		"job.id": job.id ?? "",
		"media.file_path": filePath,
		"job.reason": "reason" in result ? (result.reason ?? "") : "",
	});
	processedThisRun += 1;
	void heartbeat();
	void logQueueDepth().catch((error) => {
		console.error("face_worker.queue_depth", {
			"face_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
	});
});

worker.on("failed", (job, error) => {
	const jobName = job ? resolveFaceJobName(job.name, job.data) : "unknown";
	lastError = error.message.slice(0, 500);
	console.error("face_worker.job", {
		"face_worker.result": "failed",
		"job.id": job?.id ?? "",
		"job.name": jobName,
		"error.message": error.message,
	});
	processedThisRun += 1;
	void heartbeat();
	void logQueueDepth().catch((queueError) => {
		console.error("face_worker.queue_depth", {
			"face_worker.result": "failed",
			"error.message":
				queueError instanceof Error ? queueError.message : String(queueError),
		});
	});
});

worker.on("error", (error) => {
	console.error("face_worker.runtime", {
		"face_worker.result": "failed",
		"error.message": error.message,
	});
});

let shuttingDown = false;

async function shutdown(signal: string, exitCode = 0) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	if (heartbeatTimer) clearInterval(heartbeatTimer);
	logger.log("face_worker.shutdown", {
		"face_worker.result": "started",
		"process.signal": signal,
	});
	await worker.close().catch((error) => {
		console.error("face_worker.shutdown", {
			"face_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		exitCode = 1;
	});
	await queue.close().catch((error) => {
		console.error("face_worker.shutdown", {
			"face_worker.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		exitCode = 1;
	});
	await analyzerPool.close();
	await clearFaceWorkerHeartbeat();
	await Promise.allSettled([closeThumbKvClient(), closeRedisClient()]);
	logger.log("face_worker.shutdown", {
		"face_worker.result": exitCode === 0 ? "completed" : "failed",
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
	console.error("face_worker.runtime", {
		"face_worker.result": "failed",
		"error.message": error.message,
	});
	void shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (error) => {
	console.error("face_worker.runtime", {
		"face_worker.result": "failed",
		"error.message": error instanceof Error ? error.message : String(error),
	});
	void shutdown("unhandledRejection", 1);
});

await worker.waitUntilReady();
await new Promise(() => {});
