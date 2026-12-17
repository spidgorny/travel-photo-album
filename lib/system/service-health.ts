import fs from "node:fs/promises";
import path from "node:path";
import { createClient } from "redis";
import { getConfig } from "../config/config";
import { getOllamaConfig } from "../media/image-description";
import { getMetadataVersion } from "../media/metadata-dao";
import { readFaceWorkerHeartbeat } from "../media/face-worker-status";
import { getProcessInfo } from "./process-info";
import { getQueueInfo } from "./queue-info";

export type ServiceHealthStatus = "healthy" | "degraded" | "down" | "unconfigured";

export interface ServiceMetric {
	label: string;
	value: string;
}

export interface ServiceCheckResult {
	id: string;
	name: string;
	category: "storage" | "queue" | "search" | "ai";
	status: ServiceHealthStatus;
	summary: string;
	endpoint?: string | null;
	latencyMs: number | null;
	metrics: ServiceMetric[];
	tags?: string[];
	error?: string;
	href?: string;
	hrefLabel?: string;
}

export interface CollectionHealthItem {
	id: number;
	name: string;
	path: string | null;
	thumbPath: string | null;
	accessible: boolean;
	thumbAccessible: boolean | null;
	error?: string;
}

export interface SystemHealthSnapshot {
	status: "healthy" | "degraded" | "down";
	checkedAt: string;
	runtime: {
		nodeVersion: string;
		platform: string;
		arch: string;
		uptimeSeconds: number;
		rssBytes: number;
		heapUsedBytes: number;
		metadataVersion: string;
	};
	services: ServiceCheckResult[];
	collections: CollectionHealthItem[];
	dataDir: {
		path: string;
		writable: boolean;
		error?: string;
	};
}

export function redactConnectionUrl(rawUrl: string | undefined | null): string | null {
	const trimmed = rawUrl?.trim();
	if (!trimmed) {
		return null;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.username || parsed.password) {
			parsed.username = parsed.username ? "***" : "";
			parsed.password = parsed.password ? "***" : "";
		}
		return parsed.toString().replace(/\/$/, "");
	} catch {
		return trimmed.replace(/\/\/[^@/]+@/, "//***@");
	}
}

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function parseRedisInfoField(info: string, field: string): string | null {
	const match = info.match(new RegExp(`^${field}:([^\\r\\n]+)$`, "m"));
	return match?.[1]?.trim() ?? null;
}

async function probeRedisService({
	id,
	name,
	category,
	rawUrl,
	extraMetrics = [],
}: {
	id: string;
	name: string;
	category: ServiceCheckResult["category"];
	rawUrl: string;
	extraMetrics?: ServiceMetric[];
}): Promise<ServiceCheckResult> {
	const endpoint = redactConnectionUrl(rawUrl);
	if (!rawUrl) {
		return {
			id,
			name,
			category,
			status: "unconfigured",
			summary: "Connection URL not configured",
			endpoint: null,
			latencyMs: null,
			metrics: extraMetrics,
		};
	}

	const startedAt = Date.now();
	const client = createClient({
		url: rawUrl,
		socket: {
			connectTimeout: 3000,
			reconnectStrategy: false,
		},
	});
	client.on("error", () => {});

	try {
		await client.connect();
		const pong = await client.ping();
		const latencyMs = Date.now() - startedAt;
		const [dbSize, memoryInfo, serverInfo] = await Promise.all([
			client.dbSize().catch(() => null),
			client.info("memory").catch(() => ""),
			client.info("server").catch(() => ""),
		]);
		const usedMemoryHuman = parseRedisInfoField(memoryInfo, "used_memory_human");
		const usedMemory = parseRedisInfoField(memoryInfo, "used_memory");
		const version =
			parseRedisInfoField(serverInfo, "kvrocks_version") ??
			parseRedisInfoField(serverInfo, "redis_version");

		const metrics: ServiceMetric[] = [...extraMetrics];
		if (dbSize !== null) {
			metrics.push({ label: "Keys", value: dbSize.toLocaleString() });
		}
		if (usedMemoryHuman) {
			metrics.push({ label: "Memory", value: usedMemoryHuman });
		} else if (usedMemory && Number.isFinite(Number(usedMemory))) {
			metrics.push({ label: "Memory", value: formatBytes(Number(usedMemory)) });
		}
		if (version) {
			metrics.push({ label: "Version", value: version });
		}

		return {
			id,
			name,
			category,
			status: pong === "PONG" ? "healthy" : "degraded",
			summary: pong === "PONG" ? `Connected (${latencyMs} ms)` : `Unexpected PING reply: ${pong}`,
			endpoint,
			latencyMs,
			metrics,
		};
	} catch (error) {
		return {
			id,
			name,
			category,
			status: "down",
			summary: "Connection failed",
			endpoint,
			latencyMs: Date.now() - startedAt,
			metrics: extraMetrics,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		if (client.isOpen) {
			await client.disconnect().catch(() => {});
		}
	}
}

async function probeQueues(): Promise<ServiceCheckResult> {
	const startedAt = Date.now();
	try {
		const [queueInfo, processes] = await Promise.all([getQueueInfo(), getProcessInfo()]);
		const latencyMs = Date.now() - startedAt;
		if (!queueInfo.configured) {
			return {
				id: "queues",
				name: "BullMQ Queues & Workers",
				category: "queue",
				status: "unconfigured",
				summary: "Queue Redis is not configured",
				endpoint: null,
				latencyMs,
				metrics: [],
				href: "/queues",
				hrefLabel: "Open queues",
			};
		}

		const mediaProc = processes.find((p) => p.label === "media");
		const descProc = processes.find((p) => p.label === "description");
		const visualProc = processes.find((p) => p.label === "visual");
		const faceProc = processes.find((p) => p.label === "faces");
		const totalWorkers =
			(mediaProc?.workers ?? 0) +
			(descProc?.workers ?? 0) +
			(visualProc?.workers ?? 0) +
			(faceProc?.workers ?? 0);
		const activeJobs = queueInfo.counts.active;
		const queuedJobs = queueInfo.counts.waiting + queueInfo.counts.delayed;
		const failedJobs = queueInfo.counts.failed;
		const errors = processes
			.map((proc) => (proc.error ? `${proc.label}: ${proc.error}` : null))
			.filter((value): value is string => Boolean(value));

		const concurrencyByLabel = new Map(
			(queueInfo.queues ?? []).map((item) => [item.label, item.concurrency]),
		);
		const formatWorkers = (
			label: "media" | "description" | "visual" | "faces",
			workers: number,
		) => {
			const concurrency = concurrencyByLabel.get(label);
			return concurrency ? `${workers}×${concurrency}` : String(workers);
		};

		let status: ServiceHealthStatus = "healthy";
		let summary = `${totalWorkers} worker${totalWorkers === 1 ? "" : "s"} online`;
		if (errors.length === processes.length && totalWorkers === 0) {
			status = "down";
			summary = "Queue broker unavailable";
		} else if (totalWorkers === 0) {
			status = "degraded";
			summary = "No active workers connected";
		} else if (activeJobs > 0) {
			summary = `${totalWorkers} worker${totalWorkers === 1 ? "" : "s"} · ${activeJobs} running`;
		}

		return {
			id: "queues",
			name: "BullMQ Queues & Workers",
			category: "queue",
			status,
			summary,
			endpoint: redactConnectionUrl(queueInfo.connectionUrl),
			latencyMs,
			metrics: [
				{ label: "Media workers", value: formatWorkers("media", mediaProc?.workers ?? 0) },
				{ label: "Desc workers", value: formatWorkers("description", descProc?.workers ?? 0) },
				{ label: "Visual workers", value: formatWorkers("visual", visualProc?.workers ?? 0) },
				{ label: "Face workers", value: formatWorkers("faces", faceProc?.workers ?? 0) },
				{ label: "Queued", value: queuedJobs.toLocaleString() },
				{ label: "Active", value: activeJobs.toLocaleString() },
				{ label: "Completed", value: queueInfo.counts.completed.toLocaleString() },
				{ label: "Failed", value: failedJobs.toLocaleString() },
			],
			error: errors.length ? errors.join("; ") : undefined,
			href: "/queues",
			hrefLabel: "Queue details",
		};
	} catch (error) {
		return {
			id: "queues",
			name: "BullMQ Queues & Workers",
			category: "queue",
			status: "down",
			summary: "Failed to inspect queues",
			endpoint: null,
			latencyMs: Date.now() - startedAt,
			metrics: [],
			error: error instanceof Error ? error.message : String(error),
			href: "/queues",
			hrefLabel: "Queue details",
		};
	}
}

async function probeTypesense(): Promise<ServiceCheckResult> {
	const key = process.env.TYPESENSE_API_KEY?.trim() || "";
	const host = process.env.TYPESENSE_HOST?.trim() || "";
	const protocol = process.env.TYPESENSE_PROTOCOL?.trim() || "http";
	const port = process.env.TYPESENSE_PORT?.trim() || "";
	const entriesCollection =
		process.env.TYPESENSE_ENTRIES_COLLECTION?.trim() || "photo_search_entries";
	const baseUrl = (
		process.env.TYPESENSE_URL?.trim() ||
		(host ? `${protocol}://${host}${port ? `:${port}` : ""}` : "")
	).replace(/\/+$/, "");

	if (!baseUrl) {
		return {
			id: "typesense",
			name: "Typesense Search",
			category: "search",
			status: "unconfigured",
			summary: "Typesense host not configured",
			endpoint: null,
			latencyMs: null,
			metrics: [],
			href: "/search",
			hrefLabel: "Open search",
		};
	}

	const startedAt = Date.now();
	try {
		const healthRes = await fetch(`${baseUrl}/health`, {
			signal: AbortSignal.timeout(4000),
			cache: "no-store",
		});
		const latencyMs = Date.now() - startedAt;
		if (!healthRes.ok) {
			throw new Error(`HTTP ${healthRes.status} from /health`);
		}
		const healthPayload = (await healthRes.json()) as { ok?: boolean };
		if (!healthPayload.ok) {
			return {
				id: "typesense",
				name: "Typesense Search",
				category: "search",
				status: "degraded",
				summary: "Typesense reported unhealthy",
				endpoint: redactConnectionUrl(baseUrl),
				latencyMs,
				metrics: [],
				href: "/search",
				hrefLabel: "Open search",
			};
		}

		const metrics: ServiceMetric[] = [];
		const tags: string[] = [];
		let collectionWarning: string | undefined;

		if (key) {
			const collectionsRes = await fetch(`${baseUrl}/collections`, {
				headers: { "X-TYPESENSE-API-KEY": key },
				signal: AbortSignal.timeout(4000),
				cache: "no-store",
			});
			if (collectionsRes.ok) {
				const collections = (await collectionsRes.json()) as Array<{
					name?: string;
					num_documents?: number;
				}>;
				const textCol = collections.find((item) => item.name === entriesCollection);
				const visualCols = collections.filter((item) => item.name?.startsWith("photo_visual_"));
				const visualDocs = visualCols.reduce((sum, item) => sum + (item.num_documents ?? 0), 0);

				metrics.push({
					label: "Text docs",
					value: textCol ? (textCol.num_documents ?? 0).toLocaleString() : "not indexed",
				});
				metrics.push({
					label: "Visual vectors",
					value: visualCols.length ? visualDocs.toLocaleString() : "0",
				});
				metrics.push({
					label: "Collections",
					value: String(collections.length),
				});
				for (const item of collections.slice(0, 4)) {
					if (item.name) {
						tags.push(`${item.name} (${(item.num_documents ?? 0).toLocaleString()})`);
					}
				}
			} else {
				collectionWarning = `Collections API returned HTTP ${collectionsRes.status}`;
			}
		} else {
			collectionWarning = "TYPESENSE_API_KEY is not set";
		}

		return {
			id: "typesense",
			name: "Typesense Search",
			category: "search",
			status: collectionWarning ? "degraded" : "healthy",
			summary: collectionWarning
				? `Reachable (${latencyMs} ms), auth/index issue`
				: `Healthy (${latencyMs} ms)`,
			endpoint: redactConnectionUrl(baseUrl),
			latencyMs,
			metrics,
			tags,
			error: collectionWarning,
			href: "/search",
			hrefLabel: "Open search",
		};
	} catch (error) {
		return {
			id: "typesense",
			name: "Typesense Search",
			category: "search",
			status: "down",
			summary: "Unreachable",
			endpoint: redactConnectionUrl(baseUrl),
			latencyMs: Date.now() - startedAt,
			metrics: [],
			error: error instanceof Error ? error.message : String(error),
			href: "/search",
			hrefLabel: "Open search",
		};
	}
}

async function probeFaces(): Promise<ServiceCheckResult> {
	const startedAt = Date.now();
	try {
		const [heartbeat, queueInfo, processes] = await Promise.all([
			readFaceWorkerHeartbeat(),
			getQueueInfo().catch(() => null),
			getProcessInfo().catch(() => []),
		]);
		const latencyMs = Date.now() - startedAt;
		const faceQueue = queueInfo?.queues?.find((item) => item.label === "faces");
		const faceProc = processes.find((process) => process.label === "faces");
		const metrics: ServiceMetric[] = [];

		if (!heartbeat) {
			return {
				id: "faces",
				name: "InsightFace Face Analysis",
				category: "ai",
				status: "down",
				summary: "Offline (optional faces profile)",
				endpoint: faceQueue?.connectionUrl ?? null,
				latencyMs,
				metrics: [],
				error: "No face worker heartbeat found in Kvrocks",
				href: "/queues",
				hrefLabel: "Queue details",
			};
		}

		const updatedAtMs = Date.parse(heartbeat.updatedAt);
		const ageMs = Number.isFinite(updatedAtMs) ? Date.now() - updatedAtMs : Infinity;
		const stale = !Number.isFinite(ageMs) || ageMs > 90_000;
		const workers = faceProc?.workers ?? 0;
		metrics.push({ label: "Model", value: heartbeat.model || "unknown" });
		metrics.push({ label: "Known people", value: String(heartbeat.peopleCount) });
		metrics.push({
			label: "Workers",
			value: heartbeat.concurrency ? `${workers}×${heartbeat.concurrency}` : String(workers),
		});
		if (faceQueue) {
			metrics.push({
				label: "Waiting / active / failed",
				value: `${faceQueue.counts.waiting} / ${faceQueue.counts.active} / ${faceQueue.counts.failed}`,
			});
			metrics.push({
				label: "Finished/min",
				value:
					typeof faceQueue.throughputJobsPerMinute === "number"
						? faceQueue.throughputJobsPerMinute.toFixed(2)
						: "--",
			});
			metrics.push({
				label: "Avg success time",
				value:
					faceQueue.averageSuccessfulJobTimeMs !== null
						? `${Math.round(faceQueue.averageSuccessfulJobTimeMs)} ms`
						: "--",
			});
		}
		if (heartbeat.lastError) {
			metrics.push({ label: "Recent error", value: heartbeat.lastError.slice(0, 120) });
		}

		return {
			id: "faces",
			name: "InsightFace Face Analysis",
			category: "ai",
			status: heartbeat.ready && !stale ? "healthy" : "degraded",
			summary: !heartbeat.ready
				? "Worker online, model not ready"
				: stale
					? "Worker heartbeat stale"
					: `${heartbeat.model || "InsightFace"} ready (${latencyMs} ms)`,
			endpoint: faceQueue?.connectionUrl ?? null,
			latencyMs,
			metrics,
			error: stale
				? `Last heartbeat ${Math.round(ageMs / 1000)}s ago`
				: heartbeat.lastError,
			href: "/queues",
			hrefLabel: "Queue details",
		};
	} catch (error) {
		return {
			id: "faces",
			name: "InsightFace Face Analysis",
			category: "ai",
			status: "down",
			summary: "Offline (optional faces profile)",
			endpoint: null,
			latencyMs: Date.now() - startedAt,
			metrics: [],
			error: error instanceof Error ? error.message : String(error),
			href: "/queues",
			hrefLabel: "Queue details",
		};
	}
}

async function probeOllama(): Promise<ServiceCheckResult> {
	const { baseUrl, model } = getOllamaConfig();
	if (!baseUrl) {
		return {
			id: "ollama",
			name: "Ollama Vision LLM",
			category: "ai",
			status: "unconfigured",
			summary: "OLLAMA_BASE_URL not configured",
			endpoint: null,
			latencyMs: null,
			metrics: [{ label: "Configured model", value: model || "none" }],
		};
	}

	const normalizedBase = baseUrl.replace(/\/+$/, "");
	const startedAt = Date.now();
	try {
		const tagsRes = await fetch(`${normalizedBase}/api/tags`, {
			signal: AbortSignal.timeout(4000),
			cache: "no-store",
		});
		const latencyMs = Date.now() - startedAt;
		if (!tagsRes.ok) {
			throw new Error(`HTTP ${tagsRes.status} from /api/tags`);
		}
		const tagsPayload = (await tagsRes.json()) as {
			models?: Array<{ name?: string; size?: number }>;
		};
		const installedModels = (tagsPayload.models ?? [])
			.map((item) => item.name)
			.filter((name): name is string => Boolean(name));

		const modelInstalled = Boolean(
			model &&
				installedModels.some(
					(installed) =>
						installed === model || (!model.includes(":") && installed === `${model}:latest`),
				),
		);

		let runningModels: string[] = [];
		try {
			const psRes = await fetch(`${normalizedBase}/api/ps`, {
				signal: AbortSignal.timeout(2000),
				cache: "no-store",
			});
			if (psRes.ok) {
				const psPayload = (await psRes.json()) as {
					models?: Array<{ name?: string }>;
				};
				runningModels = (psPayload.models ?? [])
					.map((item) => item.name)
					.filter((name): name is string => Boolean(name));
			}
		} catch {}

		let status: ServiceHealthStatus = "healthy";
		let summary = `Model ${model} ready (${latencyMs} ms)`;
		let error: string | undefined;

		if (!model) {
			status = "degraded";
			summary = `Reachable (${latencyMs} ms), OLLAMA_MODEL unset`;
			error = "Set OLLAMA_MODEL in .env to enable captioning";
		} else if (!modelInstalled) {
			status = "degraded";
			summary = `Reachable (${latencyMs} ms), ${model} not pulled`;
			error = `Configured model "${model}" is not in Ollama's installed model list`;
		}

		return {
			id: "ollama",
			name: "Ollama Vision LLM",
			category: "ai",
			status,
			summary,
			endpoint: redactConnectionUrl(normalizedBase),
			latencyMs,
			metrics: [
				{ label: "Target model", value: model || "unset" },
				{ label: "Installed", value: String(installedModels.length) },
				{
					label: "Loaded in RAM",
					value: runningModels.length ? runningModels.join(", ") : "idle",
				},
			],
			tags: installedModels.slice(0, 6),
			error,
		};
	} catch (error) {
		return {
			id: "ollama",
			name: "Ollama Vision LLM",
			category: "ai",
			status: "down",
			summary: "Unreachable",
			endpoint: redactConnectionUrl(normalizedBase),
			latencyMs: Date.now() - startedAt,
			metrics: [{ label: "Target model", value: model || "unset" }],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function probeSiglip(): Promise<ServiceCheckResult> {
	const rawUrl = process.env.SIGLIP_URL?.trim() || "http://127.0.0.1:8091";
	const normalizedBase = rawUrl.replace(/\/+$/, "");
	const startedAt = Date.now();
	try {
		const res = await fetch(`${normalizedBase}/health`, {
			signal: AbortSignal.timeout(4000),
			cache: "no-store",
		});
		const latencyMs = Date.now() - startedAt;
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} from /health`);
		}
		const payload = (await res.json()) as { model_id?: string };
		const modelId = typeof payload.model_id === "string" ? payload.model_id : "";
		const parts = modelId.split(":");
		const modelName = parts[0] || "unknown";
		const revision = parts[1] ? parts[1].slice(0, 12) : "unknown";
		const runtimeTags = parts.slice(2, -1).filter((part) => part.includes("="));

		return {
			id: "siglip",
			name: "SigLIP 2 Visual Search",
			category: "ai",
			status: modelId ? "healthy" : "degraded",
			summary: modelId ? `${modelName} ready (${latencyMs} ms)` : "Missing model_id in health response",
			endpoint: redactConnectionUrl(normalizedBase),
			latencyMs,
			metrics: [
				{ label: "Model", value: modelName },
				{ label: "Revision", value: revision },
			],
			tags: runtimeTags,
			href: "/search?mode=visual",
			hrefLabel: "Visual search",
		};
	} catch (error) {
		return {
			id: "siglip",
			name: "SigLIP 2 Visual Search",
			category: "ai",
			status: "down",
			summary: "Offline (optional visual profile)",
			endpoint: redactConnectionUrl(normalizedBase),
			latencyMs: Date.now() - startedAt,
			metrics: [],
			error: error instanceof Error ? error.message : String(error),
			href: "/search?mode=visual",
			hrefLabel: "Visual search",
		};
	}
}

async function probeCollections(): Promise<CollectionHealthItem[]> {
	const sections = getConfig().sections ?? [];
	return Promise.all(
		sections.map(async (section, index): Promise<CollectionHealthItem> => {
			const resolvedPath = section.path?.trim() || null;
			const thumbPath = section.thumbPath?.trim() || null;
			let accessible = false;
			let error: string | undefined;

			if (resolvedPath) {
				try {
					await fs.access(resolvedPath, fs.constants.R_OK);
					accessible = true;
				} catch (err) {
					error = err instanceof Error ? err.message : String(err);
				}
			} else {
				error = "No path resolved for this platform";
			}

			let thumbAccessible: boolean | null = null;
			if (thumbPath) {
				try {
					await fs.access(thumbPath, fs.constants.R_OK);
					thumbAccessible = true;
				} catch {
					thumbAccessible = false;
				}
			}

			return {
				id: index,
				name: section.name,
				path: resolvedPath,
				thumbPath,
				accessible,
				thumbAccessible,
				error,
			};
		}),
	);
}

async function probeDataDir() {
	const dataDirPath = path.join(process.cwd(), "data");
	try {
		await fs.access(dataDirPath, fs.constants.W_OK);
		return { path: dataDirPath, writable: true };
	} catch (error) {
		return {
			path: dataDirPath,
			writable: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export async function getSystemHealth(): Promise<SystemHealthSnapshot> {
	const kvUrl = process.env.THUMB_KV_URL?.trim() || process.env.REDIS_URL?.trim() || "";
	const bullmqUrl =
		process.env.BULLMQ_REDIS_URL?.trim() || process.env.THUMB_QUEUE_URL?.trim() || "";
	const metadataVersion = `v${getMetadataVersion()}`;

	const [kvrocks, redis, queues, typesense, ollama, siglip, faces, collections, dataDir] =
		await Promise.all([
			probeRedisService({
				id: "kvrocks",
				name: "Kvrocks KV Store",
				category: "storage",
				rawUrl: kvUrl,
				extraMetrics: [{ label: "Metadata", value: metadataVersion }],
			}),
			probeRedisService({
				id: "redis",
				name: "Redis Broker",
				category: "queue",
				rawUrl: bullmqUrl,
			}),
			probeQueues(),
			probeTypesense(),
			probeOllama(),
			probeSiglip(),
			probeFaces(),
			probeCollections(),
			probeDataDir(),
		]);

	const services = [kvrocks, redis, queues, typesense, ollama, siglip, faces];
	const requiredDown = [kvrocks, redis, typesense].some((service) => service.status === "down");
	const anyIssue = services.some(
		(service) => service.status === "down" || service.status === "degraded",
	);
	const status: SystemHealthSnapshot["status"] = requiredDown
		? "down"
		: anyIssue
			? "degraded"
			: "healthy";

	const memory = process.memoryUsage();
	return {
		status,
		checkedAt: new Date().toISOString(),
		runtime: {
			nodeVersion: process.version,
			platform: process.platform,
			arch: process.arch,
			uptimeSeconds: Math.round(process.uptime()),
			rssBytes: memory.rss,
			heapUsedBytes: memory.heapUsed,
			metadataVersion,
		},
		services,
		collections,
		dataDir,
	};
}
