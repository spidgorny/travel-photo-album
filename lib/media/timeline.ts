import path from "node:path";
import mime from "mime-types";
import type { ConfigSection } from "../config/config.ts";
import {
	listStoredMetaFilePaths,
	readStoredMetaForFile,
} from "./file-meta.ts";
import { formatDayKey, getFileDate } from "./files.ts";
import { getMetadataVersion } from "./metadata-dao.ts";
import { getMediaKind, isSupportedMediaPath } from "./thumb-store.ts";

export interface TimelineItem {
	sectionId: number;
	sectionName: string;
	filePath: string;
	fileName: string;
	folder: string;
	date: string;
	mediaKind: "image" | "video";
	width: number | null;
	height: number | null;
	mimeType: string;
	sizeBytes: number;
	thumbnailUrl: string;
	imageUrl: string;
	metaUrl: string;
}

export interface TimelineBounds {
	earliest: string | null;
	latest: string | null;
	total: number;
	undated: number;
	buckets: Array<{ month: string; count: number }>;
}

interface CacheEntry {
	expiresAt: number;
	items: TimelineItem[];
}

const TIMELINE_CACHE_TTL_MS = 5 * 60 * 1000;
const METADATA_CONCURRENCY = 48;
const sectionCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<TimelineItem[]>>();

function encodedMediaPath(sectionName: string, filePath: string) {
	return [sectionName, ...filePath.split("/")]
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

export function buildTimelineItemLinks(
	sectionName: string,
	filePath: string,
) {
	const encoded = encodedMediaPath(sectionName, filePath);
	return {
		thumbnailUrl: `/api/thumb/${encoded}`,
		imageUrl: `/api/photo/${encoded}`,
		metaUrl: `/api/meta/${encoded}`,
	};
}

function normalizeDate(value: unknown, fileName: string) {
	if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value.trim())) {
		return value.trim().slice(0, 10);
	}
	const inferred = getFileDate(fileName, null);
	return inferred ? formatDayKey(inferred) : "undated";
}

async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workers = Array.from(
		{ length: Math.min(concurrency, items.length) },
		async () => {
			while (true) {
				const index = nextIndex;
				nextIndex += 1;
				if (index >= items.length) return;
				results[index] = await mapper(items[index], index);
			}
		},
	);
	await Promise.all(workers);
	return results;
}

async function buildSectionTimeline(
	section: ConfigSection & { id: number },
): Promise<TimelineItem[]> {
	const candidatePaths = await listStoredMetaFilePaths(section, {
		includeLegacySearchRegistry: getMetadataVersion() === "1",
	}).catch(() => []);
	const uniquePaths = new Map<string, string[]>();
	for (const filePath of candidatePaths) {
		if (
			!filePath.length ||
			!isSupportedMediaPath(filePath) ||
			getMediaKind(filePath) === "unsupported"
		) {
			continue;
		}
		const relative = filePath.join("/");
		if (!uniquePaths.has(relative)) uniquePaths.set(relative, filePath);
	}

	const paths = [...uniquePaths.values()];
	const items = await mapWithConcurrency(
		paths,
		METADATA_CONCURRENCY,
		async (filePath): Promise<TimelineItem | null> => {
			const relative = filePath.join("/");
			const fileName = path.posix.basename(relative);
			const folder = path.posix.dirname(relative);
			try {
				const meta = await readStoredMetaForFile(section, filePath);
				const mediaKind = getMediaKind(filePath);
				if (mediaKind === "unsupported") return null;
				const links = buildTimelineItemLinks(section.name, relative);
				const width =
					typeof meta?.COMPUTED?.Width === "number"
						? meta.COMPUTED.Width
						: typeof meta?.COMPUTED?.width === "number"
							? meta.COMPUTED.width
							: null;
				const height =
					typeof meta?.COMPUTED?.Height === "number"
						? meta.COMPUTED.Height
						: typeof meta?.COMPUTED?.height === "number"
							? meta.COMPUTED.height
							: null;
				const sizeBytes =
					typeof meta?.FileSize === "number" && Number.isFinite(meta.FileSize)
						? meta.FileSize
						: 0;
				const mimeType =
					typeof meta?.MimeType === "string" && meta.MimeType
						? meta.MimeType
						: mime.lookup(fileName) || "application/octet-stream";
				return {
					sectionId: section.id,
					sectionName: section.name,
					filePath: relative,
					fileName,
					folder,
					date: normalizeDate(meta?.date, fileName),
					mediaKind,
					width,
					height,
					mimeType,
					sizeBytes,
					...links,
				};
			} catch {
				return null;
			}
		},
	);

	return items
		.filter((item): item is TimelineItem => Boolean(item))
		.sort((left, right) => {
			if (left.date === "undated" && right.date !== "undated") return 1;
			if (right.date === "undated" && left.date !== "undated") return -1;
			return (
				right.date.localeCompare(left.date) ||
				left.filePath.localeCompare(right.filePath)
			);
		});
}

export async function getSectionTimeline(
	section: ConfigSection & { id: number },
): Promise<TimelineItem[]> {
	const cacheKey = `${section.id}:${section.name}`;
	const now = Date.now();
	const cached = sectionCache.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.items;
	}
	const pending = inFlight.get(cacheKey);
	if (pending) return pending;
	const promise = buildSectionTimeline(section)
		.then((items) => {
			sectionCache.set(cacheKey, {
				expiresAt: Date.now() + TIMELINE_CACHE_TTL_MS,
				items,
			});
			return items;
		})
		.finally(() => {
			inFlight.delete(cacheKey);
		});
	inFlight.set(cacheKey, promise);
	return promise;
}

export interface TimelineDaySummary {
	date: string;
	count: number;
	cover: TimelineItem;
}

function filterTimelineItems(
	items: TimelineItem[],
	from?: string | null,
	to?: string | null,
) {
	return items.filter((item) => {
		if (!from && !to) return true;
		if (item.date === "undated") return false;
		if (from && item.date < from) return false;
		if (to && item.date > to) return false;
		return true;
	});
}

export function groupTimelineDays(
	items: TimelineItem[],
	options: { from?: string | null; to?: string | null } = {},
): TimelineDaySummary[] {
	const filtered = filterTimelineItems(items, options.from, options.to);
	const days = new Map<string, TimelineDaySummary>();
	for (const item of filtered) {
		if (item.date === "undated") continue;
		const existing = days.get(item.date);
		if (existing) {
			existing.count += 1;
		} else {
			days.set(item.date, { date: item.date, count: 1, cover: item });
		}
	}
	return [...days.values()].sort((left, right) =>
		right.date.localeCompare(left.date),
	);
}

export async function querySectionTimeline({
	section,
	cursor,
	limit = 60,
	from,
	to,
}: {
	section: ConfigSection & { id: number };
	cursor?: string | null;
	limit?: number;
	from?: string | null;
	to?: string | null;
}) {
	const items = await getSectionTimeline(section);
	const filtered = filterTimelineItems(items, from, to);
	const offset = decodeCursor(cursor);
	const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
	const page = filtered.slice(offset, offset + safeLimit);
	const nextOffset = offset + page.length;
	return {
		sectionId: section.id,
		sectionName: section.name,
		items: page,
		total: filtered.length,
		nextCursor:
			nextOffset < filtered.length ? encodeCursor(nextOffset) : null,
	};
}

export async function querySectionDays({
	section,
	cursor,
	limit = 100,
	from,
	to,
}: {
	section: ConfigSection & { id: number };
	cursor?: string | null;
	limit?: number;
	from?: string | null;
	to?: string | null;
}) {
	const items = await getSectionTimeline(section);
	const allDays = groupTimelineDays(items, { from, to });
	const offset = decodeCursor(cursor);
	const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
	const page = allDays.slice(offset, offset + safeLimit);
	const nextOffset = offset + page.length;
	return {
		sectionId: section.id,
		sectionName: section.name,
		days: page,
		total: allDays.length,
		nextCursor:
			nextOffset < allDays.length ? encodeCursor(nextOffset) : null,
	};
}

export async function getSectionBounds(
	section: ConfigSection & { id: number },
): Promise<TimelineBounds> {
	const items = await getSectionTimeline(section);
	let earliest: string | null = null;
	let latest: string | null = null;
	let undated = 0;
	const bucketCounts = new Map<string, number>();
	for (const item of items) {
		if (item.date === "undated") {
			undated += 1;
			continue;
		}
		if (!earliest || item.date < earliest) earliest = item.date;
		if (!latest || item.date > latest) latest = item.date;
		const month = item.date.slice(0, 7);
		bucketCounts.set(month, (bucketCounts.get(month) ?? 0) + 1);
	}
	return {
		earliest,
		latest,
		total: items.length,
		undated,
		buckets: [...bucketCounts.entries()]
			.sort(([left], [right]) => right.localeCompare(left))
			.map(([month, count]) => ({ month, count })),
	};
}

export function clearTimelineCache(sectionName?: string) {
	if (!sectionName) {
		sectionCache.clear();
		inFlight.clear();
		return;
	}
	for (const key of sectionCache.keys()) {
		if (key.endsWith(`:${sectionName}`)) sectionCache.delete(key);
	}
}

export function encodeCursor(offset: number) {
	return Buffer.from(String(offset)).toString("base64url");
}

export function decodeCursor(cursor?: string | null) {
	if (!cursor) return 0;
	try {
		const decoded = Number.parseInt(
			Buffer.from(cursor, "base64url").toString("utf8"),
			10,
		);
		return Number.isInteger(decoded) && decoded >= 0 ? decoded : 0;
	} catch {
		return 0;
	}
}
