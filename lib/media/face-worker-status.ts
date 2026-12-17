import { createClient } from "redis";
import { getThumbKvClient, thumbKvPrefix } from "./thumb-store.ts";

const faceWorkerStatusKey = `${thumbKvPrefix}:face-worker:status`;

export interface FaceWorkerHeartbeat {
	ready: boolean;
	model: string;
	peopleCount: number;
	concurrency: number;
	updatedAt: string;
	lastCompletedAt?: string;
	lastError?: string;
	lastCompletedFile?: string;
}

export async function writeFaceWorkerHeartbeat(heartbeat: FaceWorkerHeartbeat) {
	const client = await getThumbKvClient().catch(() => null);
	if (!client) return;
	await client
		.set(faceWorkerStatusKey, JSON.stringify(heartbeat))
		.catch(() => {});
}

export async function readFaceWorkerHeartbeat(): Promise<FaceWorkerHeartbeat | null> {
	// Health probes must not touch the shared thumbnail-store client: a failed
	// connect there disables thumbnail reads for the rest of the server process.
	const url =
		process.env.THUMB_KV_URL?.trim() || process.env.REDIS_URL?.trim() || "";
	if (!url) return null;
	const client = createClient({
		url,
		socket: { connectTimeout: 2000, reconnectStrategy: false },
	});
	client.on("error", () => {});
	try {
		await client.connect();
		const raw = await client.get(faceWorkerStatusKey);
		if (typeof raw !== "string" || raw.length === 0) return null;
		const parsed = JSON.parse(raw) as Partial<FaceWorkerHeartbeat>;
		if (typeof parsed.updatedAt !== "string") return null;
		return {
			ready: parsed.ready === true,
			model: typeof parsed.model === "string" ? parsed.model : "",
			peopleCount:
				typeof parsed.peopleCount === "number" ? parsed.peopleCount : 0,
			concurrency:
				typeof parsed.concurrency === "number" ? parsed.concurrency : 0,
			updatedAt: parsed.updatedAt,
			lastCompletedAt:
				typeof parsed.lastCompletedAt === "string"
					? parsed.lastCompletedAt
					: undefined,
			lastError:
				typeof parsed.lastError === "string" ? parsed.lastError : undefined,
			lastCompletedFile:
				typeof parsed.lastCompletedFile === "string"
					? parsed.lastCompletedFile
					: undefined,
		};
	} catch {
		return null;
	} finally {
		if (client.isOpen) await client.disconnect().catch(() => {});
	}
}

export async function clearFaceWorkerHeartbeat() {
	const client = await getThumbKvClient().catch(() => null);
	if (!client) return;
	await client.del(faceWorkerStatusKey).catch(() => {});
}
