import assert from "node:assert/strict";
import { test } from "node:test";
import {
	renderQueueTui,
	type QueueTuiSnapshot,
} from "../lib/system/queue-tui-view.ts";

function makeSnapshot(): QueueTuiSnapshot {
	return {
		updatedAt: "2026-12-17T18:30:00.000Z",
		queue: {
			configured: true,
			connectionUrl: "redis://default:secret@redis:6379",
			name: "folder-scans, thumb-jobs, description-jobs, visual-jobs, face-jobs",
			prefix: "travel-photo-album",
			counts: {
				waiting: 39760,
				active: 3,
				delayed: 2,
				completed: 120,
				failed: 4,
				paused: 0,
			},
			totalQueued: 39765,
			totalProcessed: 124,
			averageSuccessfulJobTimeMs: 16000,
			throughputJobsPerMinute: 3.5,
			queues: [
				{
					label: "scan",
					configured: true,
					connectionUrl: "redis://default:secret@redis:6379",
					name: "folder-scans",
					prefix: "travel-photo-album",
					concurrency: 1,
					counts: {
						waiting: 0,
						active: 0,
						delayed: 0,
						completed: 5,
						failed: 0,
						paused: 0,
					},
					averageSuccessfulJobTimeMs: 1200,
					sampledSuccessfulJobs: 5,
					throughputJobsPerMinute: 0,
				},
				{
					label: "media",
					configured: true,
					connectionUrl: "redis://default:secret@redis:6379",
					name: "thumb-jobs",
					prefix: "travel-photo-album",
					concurrency: 2,
					counts: {
						waiting: 0,
						active: 0,
						delayed: 0,
						completed: 100,
						failed: 0,
						paused: 0,
					},
					averageSuccessfulJobTimeMs: 420,
					sampledSuccessfulJobs: 50,
					throughputJobsPerMinute: 0,
				},
				{
					label: "description",
					configured: true,
					connectionUrl: "redis://default:secret@redis:6379",
					name: "description-jobs",
					prefix: "travel-photo-album",
					concurrency: 1,
					counts: {
						waiting: 39760,
						active: 2,
						delayed: 2,
						completed: 78,
						failed: 1,
						paused: 0,
					},
					averageSuccessfulJobTimeMs: 16000,
					sampledSuccessfulJobs: 40,
					throughputJobsPerMinute: 3.5,
				},
				{
					label: "visual",
					configured: true,
					connectionUrl: "redis://default:secret@redis:6379",
					name: "visual-jobs",
					prefix: "travel-photo-album",
					concurrency: 2,
					counts: {
						waiting: 0,
						active: 0,
						delayed: 0,
						completed: 10,
						failed: 0,
						paused: 0,
					},
					averageSuccessfulJobTimeMs: 1100,
					sampledSuccessfulJobs: 10,
					throughputJobsPerMinute: 0,
				},
				{
					label: "faces",
					configured: true,
					connectionUrl: "redis://default:secret@redis:6379",
					name: "face-jobs",
					prefix: "travel-photo-album",
					concurrency: 1,
					counts: {
						waiting: 0,
						active: 1,
						delayed: 0,
						completed: 10,
						failed: 3,
						paused: 0,
					},
					averageSuccessfulJobTimeMs: 900,
					sampledSuccessfulJobs: 10,
					throughputJobsPerMinute: 0.5,
				},
			],
		},
		processes: [
			{
				label: "media",
				status: "idle",
				workers: 1,
				active: 0,
				waiting: 0,
				jobs: [],
			},
			{
				label: "description",
				status: "running",
				workers: 2,
				active: 2,
				waiting: 39762,
				jobs: [
					{
						id: "1",
						name: "generate-image-description",
						file: "2022/marina-5t/final-backup/Pictures/Screenshots/Screenshot_20220510-105938.jpg",
						startedAt: 1_700_000_000_000,
						logs: ["2026-12-17T18:29:50.000Z Started generate-image-description"],
					},
				],
			},
			{
				label: "visual",
				status: "idle",
				workers: 1,
				active: 0,
				waiting: 0,
				jobs: [],
			},
			{
				label: "faces",
				status: "running",
				workers: 1,
				active: 1,
				waiting: 0,
				jobs: [
					{
						id: "2",
						name: "analyze-faces",
						file: "2026-vietnam/2026-03-26-11-17-32.jpg",
						startedAt: 1_700_000_000_000,
						logs: [],
					},
				],
			},
		],
	};
}

test("queue TUI renders busy load, queue stats, active jobs, and redacts credentials", () => {
	const output = renderQueueTui(makeSnapshot(), {
		width: 140,
		color: false,
		now: 1_700_000_012_000,
		intervalMs: 2000,
	});
	assert.match(output, /Pipeline Queue TUI/);
	assert.match(output, /BUSY \/ SATURATED/);
	assert.match(output, /OVERALL/);
	assert.match(output, /39,765 queued/);
	assert.match(output, /3 active\/7 slots/);
	assert.match(output, /description/);
	assert.match(output, /SATURATED/);
	assert.match(output, /Screenshot_20220510-105938\.jpg/);
	assert.match(output, /12\.0s elapsed/);
	assert.match(output, /Keys: q quit/);
	assert.match(output, /redis:\/\/\*\*\*@redis:6379/);
	assert.equal(output.includes("secret"), false);
	assert.equal(output.includes("\x1b["), false);
	const colored = renderQueueTui(makeSnapshot(), { width: 140, color: true });
	assert.equal(colored.includes("\x1b["), true);
	for (const line of output.trimEnd().split("\n")) {
		assert(line.length <= 140, `line too long (${line.length}): ${line}`);
	}
});

test("queue TUI shows idle/offline state with no active jobs", () => {
	const snapshot = makeSnapshot();
	snapshot.queue.counts = {
		waiting: 0,
		active: 0,
		delayed: 0,
		completed: 120,
		failed: 0,
		paused: 0,
	};
	snapshot.queue.totalQueued = 0;
	snapshot.queue.throughputJobsPerMinute = 0;
	for (const queue of snapshot.queue.queues ?? []) {
		queue.counts = {
			waiting: 0,
			active: 0,
			delayed: 0,
			completed: 5,
			failed: 0,
			paused: 0,
		};
	}
	snapshot.processes = snapshot.processes.map((process) => ({
		...process,
		status: "idle",
		active: 0,
		waiting: 0,
		jobs: [],
	}));
	const output = renderQueueTui(snapshot, {
		width: 120,
		color: false,
		now: 1_700_000_012_000,
	});
	assert.match(output, /\bIDLE\b/);
	assert.match(output, /ACTIVE JOBS\n {2}none/);
	assert.equal(output.includes("Screenshot_20220510-105938.jpg"), false);
});
