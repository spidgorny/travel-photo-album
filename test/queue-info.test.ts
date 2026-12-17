import assert from "node:assert/strict";
import { test } from "node:test";
import {
	computeRecentJobsPerMinute,
	summarizeMediaPipelineSteps,
} from "../lib/system/queue-info.ts";
import { getThumbQueueUrl } from "../lib/media/thumb-jobs.ts";
import { getDescriptionQueueUrl } from "../lib/media/description-jobs.ts";
import { getVisualQueueUrl } from "../lib/media/visual-jobs.ts";
import { getFaceQueueUrl } from "../lib/media/face-jobs.ts";

const NOW = 1_800_000_000_000;

function timestampsEveryMs({
	count,
	intervalMs,
	endMs = NOW,
}: {
	count: number;
	intervalMs: number;
	endMs?: number;
}) {
	return Array.from({ length: count }, (_, index) => endMs - index * intervalMs);
}

test("computeRecentJobsPerMinute uses trailing finish timestamps, not capped retained counts", () => {
	// 300 jobs in the trailing five minutes: 60/min.
	assert.equal(
		computeRecentJobsPerMinute(timestampsEveryMs({ count: 300, intervalMs: 1000 }), {
			nowMs: NOW,
		}),
		60,
	);

	// 600 retained jobs at 1/s: the inclusive window boundary contains the
	// newest 301 timestamps (now and now-300s), so the rate is 60.2/min.
	assert.equal(
		computeRecentJobsPerMinute(timestampsEveryMs({ count: 600, intervalMs: 1000 }), {
			nowMs: NOW,
		}),
		(301 / 300_000) * 60_000,
	);

	// 1,000 retained jobs (BullMQ retention cap) finishing every 100 ms: the
	// retained span is ~100 s, so the rate is ~600/min instead of 0/min from a
	// differenced completed-count capped at 1,000.
	assert.equal(
		computeRecentJobsPerMinute(timestampsEveryMs({ count: 1000, intervalMs: 100 }), {
			nowMs: NOW,
			sampleTruncated: true,
		}),
		(1000 / 99_900) * 60_000,
	);

	// Nothing finished recently.
	assert.equal(
		computeRecentJobsPerMinute([NOW - 10 * 60_000], { nowMs: NOW }),
		0,
	);
	assert.equal(computeRecentJobsPerMinute([], { nowMs: NOW }), null);
});

test("queue URL getters resolve dynamically instead of using stale import-time values", () => {
	const keys = [
		"THUMB_QUEUE_URL",
		"BULLMQ_REDIS_URL",
		"DESCRIPTION_QUEUE_URL",
		"VISUAL_QUEUE_URL",
		"FACE_QUEUE_URL",
	] as const;
	const previous = new Map(keys.map((key) => [key, process.env[key]]));

	try {
		process.env.THUMB_QUEUE_URL = "redis://127.0.0.1:6399";
		process.env.DESCRIPTION_QUEUE_URL = "redis://127.0.0.1:6399";
		process.env.VISUAL_QUEUE_URL = "redis://127.0.0.1:6399";
		process.env.FACE_QUEUE_URL = "redis://127.0.0.1:6399";
		assert.equal(getThumbQueueUrl(), "redis://127.0.0.1:6399");
		assert.equal(getDescriptionQueueUrl(), "redis://127.0.0.1:6399");
		assert.equal(getVisualQueueUrl(), "redis://127.0.0.1:6399");
		assert.equal(getFaceQueueUrl(), "redis://127.0.0.1:6399");

		// Simulate Compose injecting container-network URLs after module import.
		process.env.THUMB_QUEUE_URL = "redis://redis:6379";
		process.env.DESCRIPTION_QUEUE_URL = "redis://redis:6379";
		process.env.VISUAL_QUEUE_URL = "redis://redis:6379";
		process.env.FACE_QUEUE_URL = "redis://redis:6379";
		assert.equal(getThumbQueueUrl(), "redis://redis:6379");
		assert.equal(getDescriptionQueueUrl(), "redis://redis:6379");
		assert.equal(getVisualQueueUrl(), "redis://redis:6379");
		assert.equal(getFaceQueueUrl(), "redis://redis:6379");
	} finally {
		for (const key of keys) {
			const value = previous.get(key);
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	}
});

test("summarizeMediaPipelineSteps separates nested sub-steps without double-counting parents", () => {
	const result = summarizeMediaPipelineSteps([
		{
			finishedOn: NOW,
			returnvalue: {
				pipeline: {
					steps: [
						{ label: "inspect existing thumb + metadata", status: "done", durationMs: 10 },
						{ label: "read source image", status: "done", durationMs: 100 },
						{ label: "parse thumbnail dimensions", status: "done", durationMs: 20 },
						{ label: "resize + encode thumbnail", status: "done", durationMs: 300 },
						{ label: "extract dominant colour", status: "done", durationMs: 30 },
						// Parent includes 350 ms of nested work above: remainder is 30 ms.
						{ label: "build thumbnail buffer", status: "done", durationMs: 380 },
						{ label: "store generated thumbnail", status: "done", durationMs: 25 },
						{ label: "load stored metadata baseline", status: "done", durationMs: 8 },
						{ label: "parse image dimensions", status: "done", durationMs: 15 },
						{ label: "extract GPS / EXIF", status: "done", durationMs: 25 },
						{ label: "reverse geocode GPS", status: "done", durationMs: 2 },
						{ label: "calculate pHash from thumbnail", status: "done", durationMs: 40 },
						// Parent includes 82 ms of nested metadata work: remainder is 18 ms.
						{ label: "build image metadata", status: "done", durationMs: 100 },
						{ label: "store metadata", status: "done", durationMs: 12 },
						{ label: "update search index", status: "done", durationMs: 9 },
						{ label: "queue description job", status: "done", durationMs: 3 },
						{ label: "queue visual embedding job", status: "done", durationMs: 4 },
					],
				},
			},
		},
		{
			finishedOn: NOW + 1000,
			returnvalue: {
				pipeline: {
					steps: [
						{ label: "calculate pHash from thumbnail", status: "done", durationMs: 50 },
						{ label: "store refreshed metadata", status: "done", durationMs: 5 },
						{ label: "update search index", status: "failed", durationMs: 7 },
					],
				},
			},
		},
	]);

	assert.equal(result.sampledJobs, 2);
	const byId = new Map(result.steps.map((step) => [step.id, step]));

	assert.equal(byId.get("thumbnail-resize")?.totalDurationMs, 300);
	assert.equal(byId.get("thumbnail-build")?.totalDurationMs, 30);
	assert.equal(byId.get("metadata-build")?.totalDurationMs, 18);
	assert.equal(byId.get("phash")?.totalDurationMs, 90);
	assert.equal(byId.get("phash")?.jobsCovered, 2);
	assert.equal(byId.get("metadata-store")?.totalDurationMs, 17);
	assert.equal(byId.get("search-index")?.failed, 1);
	assert.equal(byId.get("source-read")?.averageDurationMs, 100);

	const total = result.steps.reduce((sum, step) => sum + step.totalDurationMs, 0);
	const shareSum = result.steps.reduce((sum, step) => sum + step.sharePercent, 0);
	assert.equal(total, 713);
	assert.ok(Math.abs(shareSum - 100) < 0.001);
	assert.equal(result.steps[0].id, "thumbnail-resize");
	// Typical share is the median per-job percentage across all sampled jobs
	// (jobs without the step count as 0%), so rare long jobs cannot dominate it.
	assert.ok(
		Math.abs((byId.get("thumbnail-resize")?.typicalSharePercent ?? -1) - 23.04) < 0.05,
	);
	assert.ok(Math.abs((byId.get("phash")?.typicalSharePercent ?? -1) - 43.39) < 0.05);
	assert.ok(
		Math.abs((byId.get("source-read")?.typicalSharePercent ?? -1) - 7.68) < 0.05,
	);
});
