import type { Queue } from "bullmq";
import { getDescriptionQueue } from "../media/description-queue";
import { getFaceQueue } from "../media/face-queue";
import { getThumbQueue } from "../media/thumb-queue";
import { getVisualQueue } from "../media/visual-queue";

export interface ProcessJob {
	id: string;
	name: string;
	file: string | null;
	startedAt: number | null;
	possiblyStalled?: boolean;
	logs: string[];
}

export interface ProcessQueue {
	label: "media" | "description" | "visual" | "faces";
	status: "running" | "idle" | "unavailable";
	workers: number;
	active: number;
	waiting: number;
	stalled?: number;
	jobs: ProcessJob[];
	error?: string;
}

const pendingReads = new Map<ProcessQueue["label"], Promise<ProcessQueue>>();

// Mirrors the workers' lock-duration defaults (media/visual 2 min, description
// 10 min). Workers renew locks automatically, so an active job older than its
// lock duration without finishing is almost certainly stalled/orphaned.
function getLockDurationMs(label: ProcessQueue["label"]) {
	const defaults = {
		media: 120_000,
		description: 600_000,
		visual: 120_000,
		faces: 300_000,
	} as const;
	const raw =
		label === "media"
			? process.env.BULLMQ_WORKER_LOCK_DURATION_MS
			: label === "description"
				? (process.env.DESCRIPTION_WORKER_LOCK_DURATION_MS ??
					process.env.BULLMQ_WORKER_LOCK_DURATION_MS)
				: label === "visual"
					? (process.env.VISUAL_WORKER_LOCK_DURATION_MS ??
						process.env.BULLMQ_WORKER_LOCK_DURATION_MS)
					: (process.env.FACE_WORKER_LOCK_DURATION_MS ??
						process.env.BULLMQ_WORKER_LOCK_DURATION_MS);
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed >= 30_000 ? parsed : defaults[label];
}

function readWithTimeout(label: ProcessQueue["label"], queue: Queue | null) {
	let pending = pendingReads.get(label);
	if (!pending) {
		const source = getProcessQueue(label, queue);
		pending = new Promise<ProcessQueue>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("Redis did not respond")),
				3000,
			);
			source.then(
				(value) => {
					clearTimeout(timer);
					resolve(value);
				},
				(error) => {
					clearTimeout(timer);
					reject(error);
				},
			);
		});
		pendingReads.set(label, pending);
		void source.then(
			() => pendingReads.delete(label),
			() => pendingReads.delete(label),
		);
	}
	return pending;
}

async function getProcessQueue(
	label: ProcessQueue["label"],
	queue: Queue | null,
): Promise<ProcessQueue> {
	if (!queue) {
		return {
			label,
			status: "unavailable",
			workers: 0,
			active: 0,
			waiting: 0,
			jobs: [],
			error: "Queue is not configured",
		};
	}

	const [workers, counts, jobs] = await Promise.all([
		queue.getWorkers(),
		queue.getJobCounts("active", "waiting", "delayed"),
		queue.getJobs(["active"], 0, 19, true),
	]);
	const lockDurationMs = getLockDurationMs(label);
	const now = Date.now();
	const detailedJobs: ProcessJob[] = await Promise.all(
		jobs.map(async (job): Promise<ProcessJob> => {
			const filePath: unknown = job.data?.filePath;
			const file = Array.isArray(filePath)
				? filePath
						.filter((part): part is string => typeof part === "string")
						.join("/")
				: typeof filePath === "string"
					? filePath
					: null;
			const logs = job.id ? (await queue.getJobLogs(job.id, -20, -1)).logs : [];
			const startedAt = job.processedOn ?? null;
			return {
				id: job.id ?? "",
				name: job.name,
				file: file || null,
				startedAt,
				possiblyStalled: startedAt !== null && now - startedAt > lockDurationMs,
				logs,
			};
		}),
	);
	const stalled = detailedJobs.filter((job) => job.possiblyStalled).length;
	return {
		label,
		status:
			workers.length === 0
				? "unavailable"
				: counts.active > 0
					? "running"
					: "idle",
		workers: workers.length,
		active: counts.active ?? 0,
		waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0),
		stalled,
		jobs: detailedJobs,
	};
}

export async function getProcessInfo() {
	const [media, description, visual, faces] = await Promise.all([
		getThumbQueue(),
		getDescriptionQueue(),
		getVisualQueue(),
		getFaceQueue(),
	]);
	const labels: Array<ProcessQueue["label"]> = ["media", "description", "visual", "faces"];
	const queues = await Promise.allSettled([
		readWithTimeout("media", media),
		readWithTimeout("description", description),
		readWithTimeout("visual", visual),
		readWithTimeout("faces", faces),
	]);
	return queues.map((result, index): ProcessQueue =>
		result.status === "fulfilled"
			? result.value
			: {
					label: labels[index] ?? "media",
					status: "unavailable",
					workers: 0,
					active: 0,
					waiting: 0,
					stalled: 0,
					jobs: [],
					error:
						result.reason instanceof Error
							? result.reason.message
							: String(result.reason),
				},
	);
}
