import crypto from "crypto";
import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import {
	getVisualQueueUrl,
	visualQueueName,
	visualQueuePrefix,
	type VisualJobData,
} from "./visual-jobs.ts";

let visualQueue: Queue | null = null;
let visualQueueWarningWasShown = false;
const jobRetryDelayMs = 60 * 1000;

function warnVisualQueue(message: string, error: Error | null = null) {
	if (visualQueueWarningWasShown) {
		return;
	}
	visualQueueWarningWasShown = true;
	console.warn("visual_queue.connection", {
		"visual_queue.result": "failed",
		"visual_queue.reason": message,
		"error.message": error?.message ?? "",
	});
}

export function createVisualQueueConnection() {
	const urlString = getVisualQueueUrl();
	if (!urlString) {
		return null;
	}
	const url = new URL(urlString);
	const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;
	const connection: ConnectionOptions = {
		host: url.hostname,
		port: url.port ? Number(url.port) : 6379,
		username: url.username || undefined,
		password: url.password || undefined,
		db: typeof db === "number" && !Number.isNaN(db) ? db : undefined,
		enableReadyCheck: false,
		maxRetriesPerRequest: null,
	};
	if (url.protocol === "rediss:") {
		connection.tls = {};
	}
	return connection;
}

export async function getVisualQueue() {
	const urlString = getVisualQueueUrl();
	if (!urlString) {
		warnVisualQueue(
			"queue disabled; set VISUAL_QUEUE_URL, THUMB_QUEUE_URL, or BULLMQ_REDIS_URL",
		);
		return null;
	}
	const connection = createVisualQueueConnection();
	if (!connection) {
		return null;
	}
	if (!visualQueue) {
		visualQueue = new Queue(visualQueueName, {
			connection,
			prefix: visualQueuePrefix,
			defaultJobOptions: {
				attempts: 3,
				backoff: {
					type: "exponential",
					delay: jobRetryDelayMs,
				},
				removeOnComplete: 1000,
				removeOnFail: 1000,
			},
		});
	}
	return visualQueue;
}

export async function closeVisualQueue() {
	if (visualQueue) {
		await visualQueue.close().catch(() => {});
		visualQueue = null;
	}
}

export class VisualQueue {
	async enqueue(data: VisualJobData, options: JobsOptions = {}) {
		const queue = await getVisualQueue();
		if (!queue) {
			return null;
		}
		const hash = this.makeHash(data);
		return queue.add(data.action, data, {
			deduplication: { id: `visual:${data.action}:${hash}` },
			...options,
		});
	}

	async enqueueBulk(dataItems: VisualJobData[]) {
		if (!dataItems.length) return [];
		const queue = await getVisualQueue();
		if (!queue) return [];
		return queue.addBulk(
			dataItems.map((data) => ({
				name: data.action,
				data,
				opts: { deduplication: { id: `visual:${data.action}:${this.makeHash(data)}` } },
			})),
		);
	}

	makeHash(data: VisualJobData) {
		const shasum = crypto.createHash("sha1");
		return shasum
			.update(
				JSON.stringify({
					action: data.action,
					section: data.section?.name ?? data.sectionId,
					filePath: data.filePath,
					variant: data.variant,
					force: Boolean(data.force),
				}),
			)
			.digest("hex");
	}
}
