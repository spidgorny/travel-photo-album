import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { Redis } from "ioredis";

test("rebuild requests deduplicate and rebuild locks serialize writers", async () => {
	const listener = createServer().listen(0, "127.0.0.1");
	await once(listener, "listening");
	const address = listener.address();
	assert(address && typeof address !== "string");
	await new Promise<void>((resolve, reject) =>
		listener.close((error) => (error ? reject(error) : resolve())),
	);
	const server = spawn(
		"redis-server",
		[
			"--port",
			String(address.port),
			"--bind",
			"127.0.0.1",
			"--save",
			"",
			"--appendonly",
			"no",
		],
		{ stdio: "ignore" },
	);
	process.env.THUMB_QUEUE_URL = `redis://127.0.0.1:${address.port}`;
	process.env.THUMB_QUEUE_PREFIX = `rebuild-test-${process.pid}`;
	process.env.THUMB_KV_URL = `redis://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_URL = "http://typesense.invalid";
	process.env.TYPESENSE_API_KEY = "test-key";
	process.env.TYPESENSE_SEARCH_ENTRIES_COLLECTION = "test_entries";
	process.env.TYPESENSE_SEARCH_GROUPS_COLLECTION = "test_groups";
	process.env.KV_METADATA_VERSION = "2";
	const client = new Redis(address.port, "127.0.0.1", {
		retryStrategy: () => 50,
	});
	const {
		acquireSearchRebuildLock,
		claimSearchRebuildRequest,
		completeSearchRebuildRequest,
		requestSearchRebuild,
	} = await import("../lib/search/rebuild-request.ts");
	const { closeScanQueue } = await import("../lib/media/scan-queue.ts");
	const { closeProcessRegistry, createProcessReporter } =
		await import("../lib/system/process-registry.ts");
	const { POST } = await import("../app/api/search-rebuild/route.ts");
	const { rebuildSearchIndex } = await import("../lib/search/search-index.ts");
	const { closeThumbKvClient } = await import("../lib/media/thumb-store.ts");
	try {
		await client.ping();
		assert.equal((await POST()).status, 503);
		const reporter = await createProcessReporter(
			"search-service",
			"test indexer",
		);
		assert.equal((await POST()).status, 202);
		assert.deepEqual(await (await POST()).json(), {
			queued: true,
			duplicate: true,
		});
		await reporter.finish("completed", "stopped");
		assert.equal((await POST()).status, 503);
		const firstRequest = await claimSearchRebuildRequest(client);
		assert(firstRequest);
		assert.equal(await claimSearchRebuildRequest(client), firstRequest);
		await completeSearchRebuildRequest(client, firstRequest);
		assert.equal(await claimSearchRebuildRequest(client), null);
		assert.equal(await requestSearchRebuild(client), true);
		assert.equal(await requestSearchRebuild(client), false);
		const secondRequest = await claimSearchRebuildRequest(client);
		assert(secondRequest);
		await completeSearchRebuildRequest(client, firstRequest);
		assert.equal(await claimSearchRebuildRequest(client), secondRequest);
		await completeSearchRebuildRequest(client, secondRequest);
		assert.equal(await claimSearchRebuildRequest(client), null);
		const release = await acquireSearchRebuildLock(client);
		assert(release);
		assert.equal(await acquireSearchRebuildLock(client), null);
		await release();
		const secondRelease = await acquireSearchRebuildLock(client);
		assert(secondRelease);
		await secondRelease();
		const originalFetch = globalThis.fetch;
		const methods: string[] = [];
		globalThis.fetch = async (input, options) => {
			methods.push(options?.method ?? "GET");
			return new Response(
				String(input).includes("/documents/search?")
					? JSON.stringify({ found: 1 })
					: "{}",
				{ status: 200 },
			);
		};
		try {
			await assert.rejects(
				rebuildSearchIndex([
					{
						id: 0,
						name: "offline",
						path: "/missing",
						thumbPath: "/missing-metadata",
					},
				]),
				/Metadata directory unavailable/,
			);
			assert(!methods.includes("DELETE"));
			assert(!methods.includes("POST"));
			await assert.rejects(
				rebuildSearchIndex([{ id: 1, name: "empty", path: "/missing" }]),
				/No metadata found/,
			);
			assert(!methods.includes("DELETE"));
			assert(!methods.includes("POST"));
		} finally {
			globalThis.fetch = originalFetch;
		}
		const { writeStoredMetaForFile } = await import("../lib/media/file-meta.ts");
		const section = { id: 2, name: "test", path: "/missing" };
		await writeStoredMetaForFile(section, ["20260101-photo.jpg"], {
			COMPUTED: {},
			description: "test image",
		});
		const mutations: string[] = [];
		globalThis.fetch = async (input, options) => {
			const url = String(input);
			const method = options?.method ?? "GET";
			mutations.push(`${method} ${url}`);
			if (url.includes("/documents/import")) return new Response("failed", { status: 500 });
			return new Response("{}", { status: 200 });
		};
		try {
			await assert.rejects(rebuildSearchIndex([section]), /Typesense request failed/);
			assert(mutations.some((call) => call.includes("test_entries/documents/import")));
			assert(!mutations.some((call) => call.includes("test_groups/documents/import")));
		} finally {
			globalThis.fetch = originalFetch;
		}
	} finally {
		await closeThumbKvClient();
		await closeScanQueue();
		await closeProcessRegistry();
		client.disconnect();
		server.kill("SIGTERM");
		await once(server, "exit");
	}
});
