import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import {
	QueueProgressWidget,
	computeQueueBarProgress,
} from "../app/_components/queue-progress-widget";

test("computeQueueBarProgress calculates vertical fill percentages cleanly", () => {
	assert.equal(computeQueueBarProgress({ queued: 0, active: 0, completed: 0 }), 0);
	assert.equal(computeQueueBarProgress({ queued: 0, active: 0, completed: 25 }), 100);
	assert.equal(computeQueueBarProgress({ queued: 50, active: 2, completed: 50 }), 50);
	assert.equal(computeQueueBarProgress({ queued: 1000, active: 1, completed: 0 }), 8);
});

test("QueueProgressWidget renders four vertical bars for Scan, Media, LLM, and SigLIP", () => {
	const html = renderToStaticMarkup(
		<SWRConfig
			value={{
				provider: () => new Map(),
				fallback: {
					"/api/scans": {
						workers: 1,
						processes: [],
						scans: [
							{ id: "s1", section: "trip", folder: [], state: "active", logs: [] },
							{ id: "s2", section: "trip", folder: [], state: "completed", logs: [] },
						],
					},
					"/api/queue-info": {
						updatedAt: "2026-12-17T12:00:00.000Z",
						queue: {
							configured: true,
							connectionUrl: "redis://127.0.0.1:6399",
							name: "thumb-jobs, description-jobs, visual-jobs",
							prefix: "travel-photo-album",
							counts: {
								waiting: 1200,
								active: 4,
								delayed: 0,
								completed: 300,
								failed: 0,
								paused: 0,
							},
							totalQueued: 1204,
							totalProcessed: 300,
							averageSuccessfulJobTimeMs: 500,
							sampledSuccessfulJobs: 10,
							queues: [
								{
									label: "media",
									configured: true,
									connectionUrl: "redis://127.0.0.1:6399",
									name: "thumb-jobs",
									prefix: "travel-photo-album",
									counts: {
										waiting: 1000,
										active: 2,
										delayed: 0,
										completed: 200,
										failed: 0,
										paused: 0,
									},
									averageSuccessfulJobTimeMs: 200,
									sampledSuccessfulJobs: 10,
									durationHistogram: [],
								},
								{
									label: "description",
									configured: true,
									connectionUrl: "redis://127.0.0.1:6399",
									name: "description-jobs",
									prefix: "travel-photo-album",
									counts: {
										waiting: 150,
										active: 1,
										delayed: 0,
										completed: 50,
										failed: 0,
										paused: 0,
									},
									averageSuccessfulJobTimeMs: 3000,
									sampledSuccessfulJobs: 10,
									durationHistogram: [],
								},
								{
									label: "visual",
									configured: true,
									connectionUrl: "redis://127.0.0.1:6399",
									name: "visual-jobs",
									prefix: "travel-photo-album",
									counts: {
										waiting: 50,
										active: 1,
										delayed: 0,
										completed: 50,
										failed: 0,
										paused: 0,
									},
									averageSuccessfulJobTimeMs: 900,
									sampledSuccessfulJobs: 10,
									durationHistogram: [],
								},
							],
						},
					},
				},
			}}
		>
			<QueueProgressWidget />
		</SWRConfig>,
	);

	assert.match(html, /aria-label="Pipeline queue progress"/);
	for (const label of ["Scan", "Media", "LLM", "SigLIP"]) {
		assert.match(html, new RegExp(label));
	}
	assert.match(html, /1\.2k left/);
	assert.match(html, /5 active/);
});
