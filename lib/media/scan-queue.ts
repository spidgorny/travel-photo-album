import { createHash, randomUUID } from "node:crypto";
import { Queue, type Job } from "bullmq";
import { createThumbQueueConnection } from "./thumb-queue.ts";
import { thumbQueuePrefix } from "./thumb-jobs.ts";

export const scanQueueName = "folder-scans";
export const scanQueuePrefix = thumbQueuePrefix;
export interface ScanData {
	section: string;
	folder: string[];
}
export interface ScanProgress {
	directories: number;
	files: number;
	enqueued: number;
	skipped: number;
	inaccessibleDirectories?: number;
}
export interface ScanRecord {
	id: string;
	section: string;
	folder: string[];
	state: string;
	progress: ScanProgress | number;
	createdAt: number;
	startedAt: number | null;
	finishedAt: number | null;
	failure: string | null;
	logs: string[];
}

let scanQueue: Queue<ScanData> | null = null;
export function getScanQueue() {
	if (!scanQueue) {
		const connection = createThumbQueueConnection();
		if (!connection) return null;
		scanQueue = new Queue<ScanData>(scanQueueName, {
			connection: {
				...connection,
				maxRetriesPerRequest: 1,
				connectTimeout: 2000,
			},
			prefix: scanQueuePrefix,
			defaultJobOptions: {
				attempts: 3,
				backoff: { type: "exponential", delay: 5000 },
				keepLogs: 100,
				removeOnComplete: 100,
				removeOnFail: 100,
			},
		});
	}
	return scanQueue;
}

export async function closeScanQueue() {
	if (!scanQueue) return;
	const queue = scanQueue;
	scanQueue = null;
	await queue.close();
}

export async function enqueueFolderScan(
	queue: Queue<ScanData>,
	data: ScanData,
) {
	const id = randomUUID();
	const dedupId = createHash("sha256")
		.update(JSON.stringify([data.section, data.folder]))
		.digest("hex");
	const job = await queue.add("scan", data, {
		jobId: id,
		deduplication: { id: dedupId },
	});
	return { id: job.id!, duplicate: job.id !== id };
}

async function toScanRecord(
	queue: Queue<ScanData>,
	job: Job<ScanData>,
): Promise<ScanRecord> {
	const [state, logs] = await Promise.all([
		job.getState(),
		queue.getJobLogs(job.id!, -50, -1),
	]);
	return {
		id: job.id!,
		section: job.data.section,
		folder: job.data.folder,
		state,
		progress: job.progress as ScanProgress | number,
		createdAt: job.timestamp,
		startedAt: job.processedOn ?? null,
		finishedAt: job.finishedOn ?? null,
		failure: job.failedReason || null,
		logs: logs.logs,
	};
}

export async function getScanRecords(queue: Queue<ScanData>) {
	const [active, queued, history] = await Promise.all([
		queue.getJobs(["active"], 0, 49, true),
		queue.getJobs(["waiting", "delayed"], 0, 49, true),
		queue.getJobs(["completed", "failed"], 0, 49, false),
	]);
	history.sort((a, b) => b.timestamp - a.timestamp);
	const jobs = [...active, ...queued, ...history];
	return Promise.all(jobs.slice(0, 50).map((job) => toScanRecord(queue, job)));
}
