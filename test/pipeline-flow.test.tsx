import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { PipelineFlow, computeStageLoadState } from "../app/queues/pipeline-flow";
import type { QueueInfo } from "../app/_components/ui-types";

test("computeStageLoadState classifies worker saturation accurately", () => {
	assert.deepEqual(
		computeStageLoadState({ workers: 2, active: 2, waiting: 100, delayed: 0 }),
		{ state: "saturated", loadPercent: 100 },
	);
	assert.deepEqual(
		computeStageLoadState({ workers: 0, active: 0, waiting: 15, delayed: 0 }),
		{ state: "backlogged", loadPercent: 100 },
	);
	assert.deepEqual(
		computeStageLoadState({ workers: 2, active: 1, waiting: 0, delayed: 0 }),
		{ state: "active", loadPercent: 50 },
	);
	assert.deepEqual(
		computeStageLoadState({ workers: 1, active: 0, waiting: 0, delayed: 0 }),
		{ state: "idle", loadPercent: 6 },
	);
	assert.deepEqual(
		computeStageLoadState({ workers: 0, active: 0, waiting: 0, delayed: 0 }),
		{ state: "offline", loadPercent: 0 },
	);
});

test("PipelineFlow renders all parallel processing stages with live load stats", () => {
	const queue: QueueInfo = {
		configured: true,
		connectionUrl: "redis://127.0.0.1:6399",
		name: "thumb-jobs, description-jobs, visual-jobs",
		prefix: "travel-photo-album",
		counts: { waiting: 150, active: 5, delayed: 0, completed: 400, failed: 2, paused: 0 },
		totalQueued: 155,
		totalProcessed: 402,
		averageSuccessfulJobTimeMs: 1200,
		sampledSuccessfulJobs: 100,
		queues: [
			{
				label: "media",
				configured: true,
				connectionUrl: "redis://127.0.0.1:6399",
				name: "thumb-jobs",
				prefix: "travel-photo-album",
				concurrency: 2,
				counts: { waiting: 100, active: 2, delayed: 0, completed: 250, failed: 0, paused: 0 },
				averageSuccessfulJobTimeMs: 420,
				sampledSuccessfulJobs: 50,
				durationHistogram: [],
			},
			{
				label: "description",
				configured: true,
				connectionUrl: "redis://127.0.0.1:6399",
				name: "description-jobs",
				prefix: "travel-photo-album",
				concurrency: 1,
				counts: { waiting: 30, active: 1, delayed: 0, completed: 100, failed: 2, paused: 0 },
				averageSuccessfulJobTimeMs: 3200,
				sampledSuccessfulJobs: 25,
				durationHistogram: [],
			},
			{
				label: "visual",
				configured: true,
				connectionUrl: "redis://127.0.0.1:6399",
				name: "visual-jobs",
				prefix: "travel-photo-album",
				concurrency: 2,
				counts: { waiting: 20, active: 2, delayed: 0, completed: 50, failed: 0, paused: 0 },
				averageSuccessfulJobTimeMs: 1100,
				sampledSuccessfulJobs: 25,
				durationHistogram: [],
			},
			{
				label: "faces",
				configured: true,
				connectionUrl: "redis://127.0.0.1:6399",
				name: "face-jobs",
				prefix: "travel-photo-album",
				concurrency: 1,
				counts: { waiting: 5, active: 1, delayed: 0, completed: 10, failed: 0, paused: 0 },
				averageSuccessfulJobTimeMs: 900,
				sampledSuccessfulJobs: 10,
				durationHistogram: [],
			},
		],
	};

	const html = renderToStaticMarkup(
		<SWRConfig
			value={{
				provider: () => new Map(),
				fallback: {
					"/api/scans": { workers: 1, scans: [], processes: [] },
					"/api/processes": {
						updatedAt: "2026-12-17T11:00:00.000Z",
						queues: [
							{
								label: "media",
								status: "running",
								workers: 2,
								active: 2,
								waiting: 100,
								jobs: [{ id: "1", name: "warm", file: "trip/a.jpg", startedAt: 1, logs: [] }],
							},
							{
								label: "description",
								status: "running",
								workers: 1,
								active: 1,
								waiting: 30,
								jobs: [{ id: "2", name: "desc", file: "trip/b.jpg", startedAt: 1, logs: [] }],
							},
							{
								label: "visual",
								status: "running",
								workers: 2,
								active: 2,
								waiting: 20,
								jobs: [{ id: "3", name: "vis", file: "trip/c.jpg", startedAt: 1, logs: [] }],
							},
						],
					},
				},
			}}
		>
			<PipelineFlow
				queue={queue}
				throughputByQueue={{
					media: { jobsPerMinute: 45.2 },
					description: { jobsPerMinute: 12.5 },
					visual: { jobsPerMinute: 31.0 },
					faces: { jobsPerMinute: 8.0 },
				}}
			/>
		</SWRConfig>,
	);

	for (const expected of [
		"Live Processing Pipeline",
		"Folder Discovery",
		"Thumb + EXIF + pHash",
		"Ollama Vision (llava:7b)",
		"SigLIP 2 Visual Vectors",
		"InsightFace Detection",
		"Typesense Index",
		"visual-jobs",
		"face-jobs",
		"trip/a.jpg",
		"trip/b.jpg",
		"trip/c.jpg",
		"45.2/m",
		"31.0/m",
		"2×2",
		"1×1",
	]) {
		assert.match(html, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	}
});
