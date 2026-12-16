import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Redis } from "ioredis";

test("the indexer supervisor runs queued rebuild requests", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "search-supervisor-"));
	const socket = createServer().listen(0, "127.0.0.1");
	await once(socket, "listening");
	const address = socket.address();
	assert(address && typeof address !== "string");
	await new Promise<void>((resolve, reject) =>
		socket.close((error) => (error ? reject(error) : resolve())),
	);
	const redis = spawn(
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
	const redisExited = once(redis, "exit");
	const client = new Redis(address.port, "127.0.0.1", {
		retryStrategy: () => 50,
	});
	client.on("error", (error) => {
		if (!("code" in error) || error.code !== "ECONNREFUSED") throw error;
	});
	const http = createHttpServer((_request, response) =>
		response.end('{"ok":true}'),
	);
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const httpAddress = http.address();
	assert(httpAddress && typeof httpAddress !== "string");
	let supervisor: ReturnType<typeof spawn> | undefined;
	try {
		await client.ping();
		await mkdir(path.join(root, "scripts"));
		await symlink(
			path.join(process.cwd(), "node_modules"),
			path.join(root, "node_modules"),
		);
		await writeFile(
			path.join(root, "scripts/index-search.ts"),
			'import { appendFileSync } from "node:fs"; appendFileSync("runs.txt", "run\\n");',
		);
		const prefix = `supervisor-test-${process.pid}`;
		supervisor = spawn(
			process.execPath,
			[
				"--import",
				"tsx",
				path.join(process.cwd(), "scripts/search-indexer-supervisor.ts"),
			],
			{
				cwd: root,
				env: {
					...process.env,
					THUMB_QUEUE_URL: `redis://127.0.0.1:${address.port}`,
					THUMB_QUEUE_PREFIX: prefix,
					TYPESENSE_PROTOCOL: "http",
					TYPESENSE_HOST: "127.0.0.1",
					TYPESENSE_PORT: String(httpAddress.port),
					SEARCH_INDEX_INTERVAL_SECONDS: "3600",
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const exited = once(supervisor, "exit");
		let output = "";
		supervisor.stdout!.on("data", (chunk) => {
			output += chunk;
		});
		supervisor.stderr!.on("data", (chunk) => {
			output += chunk;
		});
		const waitForRuns = async (count: number) => {
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline) {
				if (supervisor!.exitCode !== null)
					throw new Error(`Supervisor exited: ${output}`);
				const content = await readFile(
					path.join(root, "runs.txt"),
					"utf8",
				).catch(() => "");
				if (content.split("\n").filter(Boolean).length >= count) return;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			throw new Error(`Timed out waiting for rebuild: ${output}`);
		};
		await waitForRuns(1);
		await client.set(`${prefix}:search-rebuild:pending`, "1", "EX", 60);
		await waitForRuns(2);
		const deadline = Date.now() + 5000;
		while (await client.exists(`${prefix}:search-rebuild:processing`)) {
			if (Date.now() >= deadline)
				throw new Error("Rebuild request was not acknowledged");
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		supervisor.kill("SIGTERM");
		const [code] = await exited;
		assert.equal(code, 0, output);
		supervisor = undefined;
	} finally {
		if (supervisor && supervisor.exitCode === null) {
			const exited = once(supervisor, "exit");
			supervisor.kill("SIGTERM");
			await exited;
		}
		client.disconnect();
		redis.kill("SIGTERM");
		await redisExited;
		await new Promise<void>((resolve) => http.close(() => resolve()));
		await rm(root, { recursive: true, force: true });
	}
});
