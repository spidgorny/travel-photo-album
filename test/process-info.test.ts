import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Queue, Worker } from "bullmq";

test("reports worker state and bounded active-job logs", async () => {
	const listener = createServer();
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const address = listener.address();
	assert(address && typeof address !== "string");
	const port = address.port;
	await new Promise<void>((resolve, reject) =>
		listener.close((error) => (error ? reject(error) : resolve())),
	);

	const redis = spawn(
		"redis-server",
		[
			"--port",
			String(port),
			"--bind",
			"127.0.0.1",
			"--save",
			"",
			"--appendonly",
			"no",
		],
		{ stdio: "ignore" },
	);
	const connection = { host: "127.0.0.1", port, maxRetriesPerRequest: null };
	process.env.THUMB_QUEUE_URL = `redis://127.0.0.1:${port}`;
	process.env.DESCRIPTION_QUEUE_URL = process.env.THUMB_QUEUE_URL;
	process.env.THUMB_QUEUE_PREFIX = `process-test-${process.pid}`;
	process.env.DESCRIPTION_QUEUE_PREFIX = process.env.THUMB_QUEUE_PREFIX;

	const { getProcessInfo } = await import("../lib/system/process-info.ts");
	const { closeThumbQueue } = await import("../lib/media/thumb-queue.ts");
	const { closeDescriptionQueue } =
		await import("../lib/media/description-queue.ts");
	const { closeFaceQueue } = await import("../lib/media/face-queue.ts");
	const { writeJobLog } = await import("../lib/system/job-log.ts");
	let queue: Queue | undefined;
	let releaseJob: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		releaseJob = resolve;
	});
	let worker: Worker | undefined;

	try {
		const jobQueue = new Queue("thumb-jobs", {
			connection,
			prefix: process.env.THUMB_QUEUE_PREFIX,
		});
		queue = jobQueue;
		await jobQueue.waitUntilReady();
		let media = (await getProcessInfo())[0];
		assert.equal(media.status, "unavailable");

		worker = new Worker(
			"thumb-jobs",
			async (job) => {
				for (let index = 0; index < 55; index++) {
					await writeJobLog(jobQueue, job, `line ${index}`);
				}
				await gate;
			},
			{ connection, prefix: process.env.THUMB_QUEUE_PREFIX },
		);
		await worker.waitUntilReady();
		media = (await getProcessInfo())[0];
		assert.equal(media.status, "idle");

		const job = await jobQueue.add("test-job", {
			filePath: ["folder", "photo.jpg"],
		});
		for (let attempt = 0; attempt < 100; attempt++) {
			media = (await getProcessInfo())[0];
			if (media.jobs[0]?.logs.some((line) => line.endsWith("line 54"))) break;
			await delay(30);
		}
		assert.equal(media.status, "running");
		assert.equal(media.active, 1);
		assert.equal(media.jobs[0]?.file, "folder/photo.jpg");
		assert.equal(media.jobs[0]?.logs.length, 20);
		assert.match(media.jobs[0].logs.at(-1) ?? "", /line 54$/);
		assert.equal((await jobQueue.getJobLogs(job.id!)).count, 50);
	} finally {
		releaseJob();
		await worker?.close();
		await Promise.all([
			queue?.close(),
			closeThumbQueue(),
			closeDescriptionQueue(),
			closeFaceQueue(),
		]);
		redis.kill("SIGTERM");
		if (redis.exitCode === null) await once(redis, "exit");
	}
});
