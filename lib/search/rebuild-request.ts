import type { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { scanQueuePrefix } from "../media/scan-queue.ts";

const requestKey = `${scanQueuePrefix}:search-rebuild:pending`;
const processingKey = `${scanQueuePrefix}:search-rebuild:processing`;
const lockKey = `${scanQueuePrefix}:search-rebuild:lock`;

export async function requestSearchRebuild(client: Redis): Promise<boolean> {
	return (
		(await client.set(
			requestKey,
			randomUUID(),
			"EX",
			7 * 24 * 60 * 60,
			"NX",
		)) === "OK"
	);
}

export async function claimSearchRebuildRequest(
	client: Redis,
): Promise<string | null> {
	const result = await client.eval(
		`
		local current = redis.call("GET", KEYS[2])
		if current then return current end
		local pending = redis.call("GET", KEYS[1])
		if not pending then return nil end
		redis.call("RENAME", KEYS[1], KEYS[2])
		redis.call("PERSIST", KEYS[2])
		return pending
	`,
		2,
		requestKey,
		processingKey,
	);
	if (result !== null && typeof result !== "string")
		throw new Error("Invalid search rebuild request");
	return result;
}

export async function completeSearchRebuildRequest(
	client: Redis,
	request: string,
): Promise<void> {
	await client.eval(
		"if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
		1,
		processingKey,
		request,
	);
}

export async function acquireSearchRebuildLock(client: Redis) {
	const token = randomUUID();
	if ((await client.set(lockKey, token, "NX")) !== "OK") return null;
	return async () => {
		const released = await client.eval(
			"if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
			1,
			lockKey,
			token,
		);
		if (released !== 1)
			throw new Error("Search rebuild lock ownership was lost");
	};
}
