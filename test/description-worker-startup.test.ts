import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const workerScript = fileURLToPath(
	new URL("../scripts/description-worker.ts", import.meta.url),
);

test("the worker stays idle when its model configuration is missing", async () => {
	const root = await mkdtemp(
		path.join(os.tmpdir(), "description-unconfigured-"),
	);
	const child = spawn(
		process.execPath,
		["--import", require.resolve("tsx"), workerScript],
		{
			cwd: root,
			env: {
				...process.env,
				OLLAMA_BASE_URL: "",
				OLLAMA_MODEL: "",
				DESCRIPTION_QUEUE_URL: "",
				THUMB_QUEUE_URL: "",
				BULLMQ_REDIS_URL: "",
				THUMB_KV_URL: "",
				REDIS_URL: "",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	try {
		let output = "";
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(
				() => reject(new Error(`Worker did not wait: ${output}`)),
				10_000,
			);
			child.stderr.on("data", (chunk: Buffer) => {
				output += chunk.toString();
				if (output.includes("set OLLAMA_BASE_URL and OLLAMA_MODEL")) {
					clearTimeout(timeout);
					resolve();
				}
			});
			child.once("exit", (code) => {
				clearTimeout(timeout);
				reject(new Error(`Worker exited unexpectedly: ${code}; ${output}`));
			});
		});
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(child.exitCode, null);
		assert.equal(child.signalCode, null);
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGTERM");
			await once(child, "exit");
		}
		await rm(root, { recursive: true, force: true });
	}
});

test("the worker waits for Ollama without connecting to the queue", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "description-wait-"));
	let queueConnections = 0;
	let ollamaReady = false;
	const queue = createTcpServer((socket) => {
		queueConnections++;
		socket.destroy();
	});

	test("the worker does not consume jobs when the configured model is missing", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "description-model-wait-"),
		);
		let queueConnections = 0;
		const queue = createTcpServer((socket) => {
			queueConnections++;
			socket.destroy();
		});
		const ollama = createServer((request, response) => {
			response.setHeader("Content-Type", "application/json");
			if (request.url === "/api/tags") {
				response.end(JSON.stringify({ models: [] }));
			} else response.writeHead(404).end();
		});
		await Promise.all([
			new Promise<void>((resolve) => queue.listen(0, "127.0.0.1", resolve)),
			new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve)),
		]);
		const queueAddress = queue.address();
		const ollamaAddress = ollama.address();
		assert(queueAddress && typeof queueAddress !== "string");
		assert(ollamaAddress && typeof ollamaAddress !== "string");
		const child = spawn(
			process.execPath,
			["--import", require.resolve("tsx"), workerScript],
			{
				cwd: root,
				env: {
					...process.env,
					OLLAMA_BASE_URL: `http://127.0.0.1:${ollamaAddress.port}`,
					OLLAMA_MODEL: "test-model",
					DESCRIPTION_QUEUE_URL: `redis://127.0.0.1:${queueAddress.port}`,
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		try {
			let output = "";
			const deadline = Date.now() + 10_000;
			child.stderr.on("data", (chunk: Buffer) => {
				output += chunk.toString();
			});
			while (
				!output.includes("model test-model is not installed") &&
				child.exitCode === null &&
				Date.now() < deadline
			) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			assert.match(output, /model test-model is not installed/);
			assert.equal(child.exitCode, null);
			assert.equal(queueConnections, 0);
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGTERM");
				await once(child, "exit");
			}
			await Promise.all([
				new Promise<void>((resolve) => queue.close(() => resolve())),
				new Promise<void>((resolve) => ollama.close(() => resolve())),
			]);
			await rm(root, { recursive: true, force: true });
		}
	});
	const ollama = createServer((_request, response) => {
		response
			.writeHead(ollamaReady ? 200 : 503, {
				"Content-Type": "application/json",
			})
			.end(JSON.stringify({ models: [{ name: "test-model:latest" }] }));
	});
	await Promise.all([
		new Promise<void>((resolve) => queue.listen(0, "127.0.0.1", resolve)),
		new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve)),
	]);
	const queueAddress = queue.address();
	const ollamaAddress = ollama.address();
	assert(queueAddress && typeof queueAddress !== "string");
	assert(ollamaAddress && typeof ollamaAddress !== "string");
	const child = spawn(
		process.execPath,
		["--import", require.resolve("tsx"), workerScript],
		{
			cwd: root,
			env: {
				...process.env,
				OLLAMA_BASE_URL: `http://127.0.0.1:${ollamaAddress.port}`,
				OLLAMA_MODEL: "test-model",
				DESCRIPTION_QUEUE_URL: `redis://127.0.0.1:${queueAddress.port}`,
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	try {
		let output = "";
		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(
				() => reject(new Error(`Worker did not wait: ${output}`)),
				10_000,
			);
			child.stderr.on("data", (chunk: Buffer) => {
				output += chunk.toString();
				if (output.includes("waiting for Ollama")) {
					clearTimeout(timeout);
					resolve();
				}
			});
			child.once("exit", (code) => {
				clearTimeout(timeout);
				reject(new Error(`Worker exited unexpectedly: ${code}; ${output}`));
			});
		});
		assert.equal(queueConnections, 0);
		assert.equal(child.exitCode, null);
		ollamaReady = true;
		const deadline = Date.now() + 10_000;
		while (queueConnections === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.ok(
			queueConnections > 0,
			"worker did not reconnect when Ollama became available",
		);
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await once(child, "exit");
		}
		await Promise.all([
			new Promise<void>((resolve) => queue.close(() => resolve())),
			new Promise<void>((resolve) => ollama.close(() => resolve())),
		]);
		await rm(root, { recursive: true, force: true });
	}
});
