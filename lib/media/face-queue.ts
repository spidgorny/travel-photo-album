import crypto from "crypto";
import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import {
	faceQueueName,
	faceQueuePrefix,
	getFaceQueueUrl,
	type FaceJobData,
} from "./face-jobs.ts";

let faceQueue: Queue | null = null;
let faceQueueWarningWasShown = false;
const jobRetryDelayMs = 60 * 1000;

function warnFaceQueue(message: string, error: Error | null = null) {
	if (faceQueueWarningWasShown) {
		return;
	}
	faceQueueWarningWasShown = true;
	console.warn("face_queue.connection", {
		"face_queue.result": "failed",
		"face_queue.reason": message,
		"error.message": error?.message ?? "",
	});
}

export function createFaceQueueConnection() {
	const urlString = getFaceQueueUrl();
	if (!urlString) {
		return null;
	}
	const url = new URL(urlString);
	const db =
		url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;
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

export async function getFaceQueue() {
	if (!getFaceQueueUrl()) {
		warnFaceQueue(
			"queue disabled; set FACE_QUEUE_URL, THUMB_QUEUE_URL, or BULLMQ_REDIS_URL",
		);
		return null;
	}
	const connection = createFaceQueueConnection();
	if (!connection) {
		return null;
	}
	if (!faceQueue) {
		faceQueue = new Queue(faceQueueName, {
			connection,
			prefix: faceQueuePrefix,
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
	return faceQueue;
}

export async function closeFaceQueue() {
	if (faceQueue) {
		await faceQueue.close().catch(() => {});
		faceQueue = null;
	}
}

export class FaceQueue {
	async enqueue(data: FaceJobData, options: JobsOptions = {}) {
		const queue = await getFaceQueue();
		if (!queue) {
			return null;
		}
		const hash = this.makeHash(data);
		return queue.add(data.action, data, {
			deduplication: { id: `face:${data.action}:${hash}` },
			...options,
		});
	}

	async enqueueBulk(dataItems: FaceJobData[]) {
		if (!dataItems.length) return [];
		const queue = await getFaceQueue();
		if (!queue) return [];
		return queue.addBulk(
			dataItems.map((data) => ({
				name: data.action,
				data,
				opts: {
					deduplication: { id: `face:${data.action}:${this.makeHash(data)}` },
				},
			})),
		);
	}

	makeHash(data: FaceJobData) {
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
