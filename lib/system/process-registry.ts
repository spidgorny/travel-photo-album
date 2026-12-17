import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { scanQueuePrefix } from "../media/scan-queue.ts";
import { getThumbQueueUrl } from "../media/thumb-jobs.ts";

export type TrackedProcessKind =
	"queue-scan" | "warmup" | "search-run" | "search-service";
export type TrackedProcessState =
	"running" | "idle" | "completed" | "failed" | "unavailable";
export interface TrackedProcess {
	id: string;
	kind: TrackedProcessKind;
	label: string;
	state: TrackedProcessState;
	startedAt: number;
	updatedAt: number;
	message: string;
	logs: string[];
}

const prefix = `${scanQueuePrefix}:processes:v1`;
const retentionSeconds = 7 * 24 * 60 * 60;
const heartbeatSeconds = 30;
let registryClient: Redis | null = null;

export async function getProcessRegistryClient() {
	const queueUrl = getThumbQueueUrl();
	if (!queueUrl)
		throw new Error("Process tracking requires a configured BullMQ Redis");
	if (!registryClient || registryClient.status === "end") {
		registryClient = new Redis(queueUrl, {
			connectTimeout: 2000,
			maxRetriesPerRequest: 1,
			retryStrategy: () => null,
		});
		registryClient.on("error", (error) =>
			console.error("process_registry.connection", {
				"process_registry.result": "failed",
				"error.message": error.message,
			}),
		);
	}
	await registryClient.ping();
	return registryClient;
}

export async function closeProcessRegistry() {
	if (!registryClient) return;
	const client = registryClient;
	registryClient = null;
	if (client.status !== "end") await client.quit();
}

export async function createProcessReporter(
	kind: TrackedProcessKind,
	label: string,
) {
	const id = randomUUID();
	const now = Date.now();
	let record: TrackedProcess = {
		id,
		kind,
		label,
		state: "running",
		startedAt: now,
		updatedAt: now,
		message: "",
		logs: [],
	};
	let pending: Promise<void> | null = null;
	let lastError: unknown = null;
	let revision = 0;
	let persistedRevision = 0;
	let heartbeatEnabled = true;

	async function persist(snapshot: TrackedProcess, heartbeat: boolean) {
		const client = await getProcessRegistryClient();
		const tx = client
			.multi()
			.set(
				`${prefix}:record:${id}`,
				JSON.stringify(snapshot),
				"EX",
				retentionSeconds,
			)
			.zadd(`${prefix}:recent`, snapshot.updatedAt, id)
			.zremrangebyrank(`${prefix}:recent`, 0, -101);
		if (heartbeat)
			tx.set(`${prefix}:heartbeat:${id}`, "1", "EX", heartbeatSeconds);
		else tx.del(`${prefix}:heartbeat:${id}`);
		const results = await tx.exec();
		const failure = results?.find(([error]) => error);
		if (failure?.[0]) throw failure[0];
	}

	await persist(record, true);
	function flush() {
		if (pending) return;
		pending = (async () => {
			while (persistedRevision < revision) {
				const targetRevision = revision;
				try {
					await persist(record, heartbeatEnabled);
					lastError = null;
				} catch (error) {
					lastError = error;
					console.error("process_registry.update", {
						"process_registry.result": "failed",
						"error.message": error instanceof Error ? error.message : String(error),
					});
				}
				persistedRevision = targetRevision;
			}
		})().finally(() => {
			pending = null;
			if (persistedRevision < revision) flush();
		});
	}
	function schedule(next: TrackedProcess, heartbeat = true) {
		record = next;
		heartbeatEnabled = heartbeat;
		revision += 1;
		flush();
	}
	const timer = setInterval(() => {
		schedule({ ...record, updatedAt: Date.now() });
	}, 10_000);
	timer.unref();
	return {
		note(message: string, state: TrackedProcessState = record.state) {
			schedule({
				...record,
				state,
				updatedAt: Date.now(),
				message: message.slice(0, 1000),
				logs: [
					...record.logs,
					`${new Date().toISOString()} ${message.slice(0, 1000)}`,
				].slice(-100),
			});
		},
		async finish(state: "completed" | "failed", message: string) {
			clearInterval(timer);
			schedule(
				{
					...record,
					state,
					updatedAt: Date.now(),
					message: message.slice(0, 1000),
					logs: [
						...record.logs,
						`${new Date().toISOString()} ${message.slice(0, 1000)}`,
					].slice(-100),
				},
				false,
			);
			while (pending) await pending;
			if (lastError) throw lastError;
		},
	};
}

export async function getTrackedProcesses(): Promise<TrackedProcess[]> {
	const client = await getProcessRegistryClient();
	const ids = await client.zrevrange(`${prefix}:recent`, 0, 24);
	if (!ids.length) return [];
	const tx = client.multi();
	for (const id of ids) {
		tx.get(`${prefix}:record:${id}`);
		tx.exists(`${prefix}:heartbeat:${id}`);
	}
	const results = await tx.exec();
	if (!results) throw new Error("Unable to read process registry");
	const processes: TrackedProcess[] = [];
	for (let index = 0; index < ids.length; index++) {
		const [recordError, value] = results[index * 2];
		const [heartbeatError, alive] = results[index * 2 + 1];
		if (recordError || heartbeatError) throw recordError || heartbeatError;
		if (typeof value !== "string") continue;
		const record = JSON.parse(value) as TrackedProcess;
		record.logs = record.logs.slice(-20);
		if ((record.state === "running" || record.state === "idle") && !alive) {
			record.state = "unavailable";
		}
		processes.push(record);
	}
	return processes;
}
