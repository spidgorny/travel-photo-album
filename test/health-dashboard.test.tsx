import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	AppRouterContext,
	type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { HealthDashboard } from "../app/health/health-dashboard";
import {
	redactConnectionUrl,
	type SystemHealthSnapshot,
} from "../lib/system/service-health";

const router: AppRouterInstance = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
	bfcacheId: "test",
};

test("redactConnectionUrl strips embedded credentials from service URLs", () => {
	assert.equal(
		redactConnectionUrl("redis://default:s3cr3t@kvrocks:6666"),
		"redis://***:***@kvrocks:6666",
	);
	assert.equal(redactConnectionUrl("http://127.0.0.1:8108/"), "http://127.0.0.1:8108");
	assert.equal(redactConnectionUrl(""), null);
});

test("HealthDashboard renders widgets for every dependent service and collection", () => {
	const snapshot: SystemHealthSnapshot = {
		status: "degraded",
		checkedAt: "2026-12-17T10:00:00.000Z",
		runtime: {
			nodeVersion: "v24.24.0",
			platform: "darwin",
			arch: "arm64",
			uptimeSeconds: 3665,
			rssBytes: 120 * 1024 * 1024,
			heapUsedBytes: 42 * 1024 * 1024,
			metadataVersion: "v2",
		},
		services: [
			{
				id: "kvrocks",
				name: "Kvrocks KV Store",
				category: "storage",
				status: "healthy",
				summary: "Connected (4 ms)",
				endpoint: "redis://127.0.0.1:6666",
				latencyMs: 4,
				metrics: [{ label: "Keys", value: "1,234" }],
			},
			{
				id: "redis",
				name: "Redis Broker",
				category: "queue",
				status: "healthy",
				summary: "Connected (2 ms)",
				endpoint: "redis://127.0.0.1:6399",
				latencyMs: 2,
				metrics: [{ label: "Version", value: "7.4.0" }],
			},
			{
				id: "queues",
				name: "BullMQ Queues & Workers",
				category: "queue",
				status: "healthy",
				summary: "2 workers online",
				endpoint: "redis://127.0.0.1:6399",
				latencyMs: 8,
				metrics: [{ label: "Queued", value: "12" }],
				href: "/queues",
				hrefLabel: "Queue details",
			},
			{
				id: "typesense",
				name: "Typesense Search",
				category: "search",
				status: "healthy",
				summary: "Healthy (6 ms)",
				endpoint: "http://127.0.0.1:8108",
				latencyMs: 6,
				metrics: [{ label: "Text docs", value: "950" }],
				href: "/search",
				hrefLabel: "Open search",
			},
			{
				id: "ollama",
				name: "Ollama Vision LLM",
				category: "ai",
				status: "degraded",
				summary: "Reachable (11 ms), llava:7b not pulled",
				endpoint: "http://127.0.0.1:11434",
				latencyMs: 11,
				metrics: [{ label: "Target model", value: "llava:7b" }],
				error: 'Configured model "llava:7b" is not in Ollama\'s installed model list',
			},
			{
				id: "siglip",
				name: "SigLIP 2 Visual Search",
				category: "ai",
				status: "healthy",
				summary: "siglip2-base-patch16-224 ready (9 ms)",
				endpoint: "http://127.0.0.1:8091",
				latencyMs: 9,
				metrics: [{ label: "Model", value: "siglip2-base-patch16-224" }],
				href: "/search?mode=visual",
				hrefLabel: "Visual search",
			},
		],
		collections: [
			{
				id: 0,
				name: "volumes-photo-new",
				path: "/Volumes/photo/new",
				thumbPath: null,
				accessible: true,
				thumbAccessible: null,
			},
		],
		dataDir: {
			path: "/app/data",
			writable: true,
		},
	};

	const html = renderToStaticMarkup(
		<AppRouterContext.Provider value={router}>
			<HealthDashboard
				sections={[{ id: 0, name: "volumes-photo-new", path: "/Volumes/photo/new" }]}
				initialData={snapshot}
			/>
		</AppRouterContext.Provider>,
	);

	for (const label of [
		"Kvrocks KV Store",
		"Redis Broker",
		"BullMQ Queues &amp; Workers",
		"Typesense Search",
		"Ollama Vision LLM",
		"SigLIP 2 Visual Search",
		"volumes-photo-new",
		"v24.24.0",
	]) {
		assert.match(html, new RegExp(label));
	}
});
