// @ts-nocheck
import "../lib/system/load-env.ts";
import process from "process";
import { Queue, Worker } from "bullmq";
import { closeRedisClient } from "../lib/system/cache.ts";
import { writeJobLog } from "../lib/system/job-log.ts";
import {
	createDescriptionQueueConnection,
} from "../lib/media/description-queue.ts";
import {
	descriptionJobActions,
	descriptionQueueName,
	descriptionQueuePrefix,
} from "../lib/media/description-jobs.ts";
import {
	getDescriptionWorkerLockDurationMs,
	processDescriptionJob,
	resolveDescriptionJobName,
} from "../lib/media/description-worker.ts";
import { isAutoDescriptionEnabled, ollamaBaseUrl, ollamaModel } from "../lib/media/image-description.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { ensureOllamaModel } from "../lib/system/ollama-model.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("description-worker");

if (!isAutoDescriptionEnabled()) {
	console.error("description_worker.configuration", {
		"description_worker.result": "failed",
		"description_worker.reason": "set OLLAMA_BASE_URL and OLLAMA_MODEL and restart",
	});
	while (true) await new Promise((resolve) => setTimeout(resolve, 60_000));
}

let lastOllamaError = "";
while (true) {
	try {
		await ensureOllamaModel(ollamaBaseUrl, ollamaModel);
		break;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message !== lastOllamaError) {
			console.warn("description_worker.model", {
				"description_worker.result": "waiting",
				"description_worker.reason": "waiting for Ollama",
				"error.message": message,
			});
			lastOllamaError = message;
		}
		await new Promise((resolve) => setTimeout(resolve, 5000));
	}
}

const connection = createDescriptionQueueConnection();
if (!connection) {
	throw new Error("Description queue is not configured");
}

const queue = new Queue(descriptionQueueName, {
	connection,
	prefix: descriptionQueuePrefix,
});
let processedThisRun = 0;
let totalObserved = 0;
const concurrency = getDescriptionWorkerConcurrency();

const worker = new Worker(
	descriptionQueueName,
	async (job) => {
		await writeJobLog(queue, job, `Started ${job.name}`);
		try {
			const result = await processDescriptionJob(job.name, job.data);
			await writeJobLog(queue, job, `Completed${result?.reason ? `: ${result.reason}` : ""}`);
			return result;
		} catch (error) {
			await writeJobLog(queue, job, `Failed: ${error instanceof Error ? error.message : String(error)}`);
			throw error;
		}
	},
	{
		connection,
		concurrency,
		lockDuration: getDescriptionWorkerLockDurationMs(),
		lockRenewTime: Math.max(Math.floor(getDescriptionWorkerLockDurationMs() / 3), 15_000),
		prefix: descriptionQueuePrefix,
	},
);

function formatJobFilePath(filePath) {
	if (Array.isArray(filePath)) {
		return filePath.filter(Boolean).join("/");
	}
	if (typeof filePath === "string" && filePath.trim().length > 0) {
		return filePath.trim();
	}
	return "unknown-file";
}

function getDescriptionWorkerConcurrency() {
	const parsedConcurrency = Number(process.env.DESCRIPTION_WORKER_CONCURRENCY ?? 1);
	return Number.isInteger(parsedConcurrency) && parsedConcurrency > 0 ? parsedConcurrency : 1;
}

async function logQueueDepth() {
	const counts = await queue.getJobCounts("waiting", "active", "delayed");
	const active = counts.active ?? 0;
	const queued = (counts.waiting ?? 0) + (counts.delayed ?? 0);
	const currentTotal = processedThisRun + active + queued;
	totalObserved = Math.max(totalObserved, currentTotal);
	logger.log("description_worker.queue_depth", {
		"description_worker.result": "succeeded",
		"queue.processed": processedThisRun,
		"queue.active": active,
		"queue.queued": queued,
		"queue.observed_total": totalObserved,
	});
}

worker.on("ready", () => {
	logger.log("description_worker.start", {
		"description_worker.result": "succeeded",
		"queue.name": descriptionQueueName,
		"queue.prefix": descriptionQueuePrefix,
		"worker.concurrency": concurrency,
	});
	void logQueueDepth().catch((error) => {
		console.error("description_worker.queue_depth", { "description_worker.result": "failed", "error.message": error.message });
	});
});

worker.on("active", (job) => {
	const jobName = resolveDescriptionJobName(job.name, job.data);
	if (jobName === descriptionJobActions.generateImageDescription) {
		logger.log("description_worker.job", {
			"description_worker.result": "started",
			"job.id": job.id ?? "",
			"media.file_path": formatJobFilePath(job.data?.filePath),
		});
	}
});

worker.on("completed", (job, result) => {
	const filePath = formatJobFilePath(result?.filePath ?? job?.data?.filePath);
	logger.log("description_worker.job", {
		"description_worker.result": "completed",
		"job.id": job.id ?? "",
		"media.file_path": filePath,
		"job.reason": result?.reason ?? "",
	});
	processedThisRun += 1;
	void logQueueDepth().catch((error) => {
		console.error("description_worker.queue_depth", { "description_worker.result": "failed", "error.message": error.message });
	});
});

worker.on("failed", (job, error) => {
	const jobName = job ? resolveDescriptionJobName(job.name, job.data) : "unknown";
	console.error("description_worker.job", {
		"description_worker.result": "failed",
		"job.id": job?.id ?? "",
		"job.name": jobName,
		"error.message": error.message,
	});
	processedThisRun += 1;
	void logQueueDepth().catch((queueError) => {
		console.error("description_worker.queue_depth", { "description_worker.result": "failed", "error.message": queueError.message });
	});
});

worker.on("error", (error) => {
	console.error("description_worker.runtime", { "description_worker.result": "failed", "error.message": error.message });
});

let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;
	logger.log("description_worker.shutdown", { "description_worker.result": "started", "process.signal": signal });
	await worker.close().catch((error) => {
		console.error("description_worker.shutdown", { "description_worker.result": "failed", "error.message": error.message });
		exitCode = 1;
	});
	await queue.close().catch((error) => {
		console.error("description_worker.shutdown", { "description_worker.result": "failed", "error.message": error.message });
		exitCode = 1;
	});
	await Promise.allSettled([closeThumbKvClient(), closeRedisClient()]);
	logger.log("description_worker.shutdown", {
		"description_worker.result": exitCode === 0 ? "completed" : "failed",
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
	console.error("description_worker.runtime", { "description_worker.result": "failed", "error.message": error.message });
	void shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (error) => {
	console.error("description_worker.runtime", { "description_worker.result": "failed", "error.message": error instanceof Error ? error.message : String(error) });
	void shutdown("unhandledRejection", 1);
});

await worker.waitUntilReady();
await new Promise(() => {});
