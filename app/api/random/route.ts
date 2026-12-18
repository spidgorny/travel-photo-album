import fs from "node:fs/promises";
import path from "node:path";
import mime from "mime-types";
import { NextResponse } from "next/server";
import { getConfig, type ConfigSection } from "../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	isSafePathSegments,
	jsonError,
} from "../../../lib/api/api-route";
import {
	normalizeStoredDescription,
	normalizeStoredPhash,
	readStoredMetaForFile,
	listStoredMetaFilePaths,
} from "../../../lib/media/file-meta";
import type { StoredDirectoryMetaEntry } from "../../../lib/media/files-types";
import { formatDayKey, getFileDate, joinContainedSectionPath } from "../../../lib/media/files";
import { getMetadataVersion } from "../../../lib/media/metadata-dao";
import { boundScanEntries, readScanDirectory } from "../../../lib/media/scan-path";
import {
	getMediaKind,
	getStoredDimensions,
	isSupportedMediaPath,
} from "../../../lib/media/thumb-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RandomCandidate {
	section: ConfigSection & { id: number };
	filePath: string[];
}

interface CandidateCacheEntry {
	expiresAt: number;
	candidates: RandomCandidate[];
}

const CANDIDATE_CACHE_TTL_MS = 30_000;
const MAX_CANDIDATE_ATTEMPTS = 25;
const candidateCache = new Map<string, CandidateCacheEntry>();

const corsHeaders = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, OPTIONS",
	"Cache-Control": "no-store",
};

async function* walkImagePaths(
	section: ConfigSection,
	folder: string[] = [],
): AsyncGenerator<string[]> {
	const entries = boundScanEntries(
		await readScanDirectory(section, folder),
		section,
		folder,
	);
	for (const entry of entries) {
		const nextPath = [...folder, entry.name];
		if (entry.isDirectory()) {
			yield* walkImagePaths(section, nextPath);
		} else if (
			entry.isFile() &&
			isSupportedMediaPath(nextPath) &&
			getMediaKind(nextPath) === "image" &&
			isSafePathSegments(nextPath)
		) {
			yield nextPath;
		}
	}
}

async function collectSectionCandidates(
	section: ConfigSection,
	sectionId: number,
): Promise<RandomCandidate[]> {
	if (!section.path) return [];
	const storedPaths = await listStoredMetaFilePaths(section, {
		includeLegacySearchRegistry: getMetadataVersion() === "1",
	}).catch(() => []);
	let paths = storedPaths.filter(
		(parts) =>
			parts.length > 0 &&
			getMediaKind(parts) === "image" &&
			isSafePathSegments(parts),
	);
	if (paths.length === 0) {
		const discovered: string[][] = [];
		try {
			for await (const candidatePath of walkImagePaths(section)) {
				discovered.push(candidatePath);
			}
		} catch {
			// Missing or unreadable collection paths simply contribute no candidates.
		}
		paths = discovered;
	}
	return paths.map((filePath) => ({
		section: { ...section, id: sectionId },
		filePath,
	}));
}

async function getCandidates(
	sections: Array<ConfigSection & { id: number }>,
	selectedSection: (ConfigSection & { id: number }) | null,
): Promise<RandomCandidate[]> {
	const cacheKey = selectedSection
		? `section:${selectedSection.id}:${selectedSection.name}`
		: `all:${sections.map((section) => `${section.id}:${section.name}`).join("|")}`;
	const now = Date.now();
	const cached = candidateCache.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.candidates;
	}
	const targetSections = selectedSection ? [selectedSection] : sections;
	const candidates = (
		await Promise.all(
			targetSections.map((section) =>
				collectSectionCandidates(section, section.id),
			),
		)
	).flat();
	candidateCache.set(cacheKey, {
		expiresAt: now + CANDIDATE_CACHE_TTL_MS,
		candidates,
	});
	return candidates;
}

export function selectRandomItem<T>(
	items: readonly T[],
	random: () => number = Math.random,
): T | null {
	if (items.length === 0) return null;
	const value = Number(random());
	const normalized = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999999) : 0;
	return items[Math.floor(normalized * items.length)] ?? null;
}

export function buildRandomImageLinks(
	request: Request,
	sectionName: string,
	filePath: string[],
) {
	const requestUrl = new URL(request.url);
	const forwardedProto = request.headers
		.get("x-forwarded-proto")
		?.split(",")[0]
		?.trim();
	const forwardedHost = request.headers
		.get("x-forwarded-host")
		?.split(",")[0]
		?.trim();
	const proto = forwardedProto || requestUrl.protocol.replace(/:$/, "");
	const host = forwardedHost || request.headers.get("host") || requestUrl.host;
	const origin = `${proto}://${host}`;
	const encodedPath = [sectionName, ...filePath]
		.map((segment) => encodeURIComponent(segment))
		.join("/");
	return {
		thumbnailUrl: `${origin}/api/thumb/${encodedPath}`,
		imageUrl: `${origin}/api/photo/${encodedPath}`,
		metaUrl: `${origin}/api/meta/${encodedPath}`,
	};
}

function buildResponsePayload({
	request,
	section,
	filePath,
	storedMeta,
	dimensions,
	sizeBytes,
	fullPath,
	modifiedAt,
}: {
	request: Request;
	section: ConfigSection & { id: number };
	filePath: string[];
	storedMeta: StoredDirectoryMetaEntry | null;
	dimensions: {
		width: number;
		height: number;
		mimeType: string | null;
		dominantColor: string | null;
	} | null;
	sizeBytes: number;
	fullPath: string;
	modifiedAt: Date | null;
}) {
	const relativePath = filePath.join("/");
	const links = buildRandomImageLinks(request, section.name, filePath);
	const fileNameFromPath = path.posix.basename(relativePath);
	const dateFromFile = getFileDate(fullPath, modifiedAt);
	const date =
		typeof storedMeta?.date === "string" && storedMeta.date.trim()
			? storedMeta.date.trim()
			: dateFromFile
				? formatDayKey(dateFromFile)
				: null;
	const width =
		typeof storedMeta?.COMPUTED?.Width === "number"
			? storedMeta.COMPUTED.Width
			: dimensions?.width ?? null;
	const height =
		typeof storedMeta?.COMPUTED?.Height === "number"
			? storedMeta.COMPUTED.Height
			: dimensions?.height ?? null;
	return {
		status: "ok" as const,
		sectionId: section.id,
		sectionName: section.name,
		filePath: relativePath,
		filePathSegments: filePath,
		fileName:
			typeof storedMeta?.FileName === "string" && storedMeta.FileName.trim()
				? storedMeta.FileName
				: fileNameFromPath,
		mimeType:
			dimensions?.mimeType ||
			mime.lookup(fileNameFromPath) ||
			"application/octet-stream",
		sizeBytes,
		width,
		height,
		date,
		dominantColor: dimensions?.dominantColor ?? null,
		description: normalizeStoredDescription(storedMeta?.description) ?? null,
		personNames: Array.isArray(storedMeta?.personNames)
			? storedMeta.personNames
			: [],
		faces: Array.isArray(storedMeta?.faces) ? storedMeta.faces : [],
		location: storedMeta?.location ?? null,
		gps: storedMeta?.GPS ?? null,
		phash: normalizeStoredPhash(storedMeta?.phash) ?? null,
		metadata: storedMeta ?? {},
		...links,
	};
}

export async function GET(request: Request) {
	try {
		const requestUrl = new URL(request.url);
		const sectionInput = requestUrl.searchParams.get("section")?.trim();
		const sections = getConfig().sections.map((section, index) => ({
			...section,
			id: index,
		}));
		let selectedSection: (ConfigSection & { id: number }) | null = null;
		if (sectionInput) {
			const matched = getSectionById(sections, sectionInput);
			if (!matched) {
				return NextResponse.json(
					{ status: "error", message: `Section not found: ${sectionInput}` },
					{ status: 404, headers: corsHeaders },
				);
			}
			selectedSection = sections[getSectionIndex(sections, matched)] ?? null;
		}
		const candidates = await getCandidates(sections, selectedSection);
		if (candidates.length === 0) {
			return NextResponse.json(
				{
					status: "error",
					message: selectedSection
						? `No images found in section: ${selectedSection.name}`
						: "No images found in configured sections",
				},
				{ status: 404, headers: corsHeaders },
			);
		}

		const attempted = new Set<string>();
		for (let attempt = 0; attempt < Math.min(candidates.length, MAX_CANDIDATE_ATTEMPTS); attempt += 1) {
			const candidate = selectRandomItem(candidates);
			if (!candidate) break;
			const identity = `${candidate.section.id}:${candidate.filePath.join("/")}`;
			if (attempted.has(identity)) continue;
			attempted.add(identity);
			if (!candidate.section.path) continue;

			const fullPath = joinContainedSectionPath(
				candidate.section.path,
				candidate.filePath,
			);
			const stat = await fs.stat(fullPath).catch(() => null);
			if (!stat?.isFile()) continue;
			const [storedMeta, dimensions] = await Promise.all([
				readStoredMetaForFile(candidate.section, candidate.filePath).catch(
					() => null,
				),
				getStoredDimensions(
					candidate.section.name,
					candidate.filePath,
					undefined,
				).catch(() => null),
			]);
			const payload = buildResponsePayload({
				request,
				section: candidate.section,
				filePath: candidate.filePath,
				storedMeta,
				dimensions,
				sizeBytes: stat.size,
				fullPath,
				modifiedAt: stat.mtime,
			});
			return NextResponse.json(payload, { headers: corsHeaders });
		}

		return NextResponse.json(
			{ status: "error", message: "Unable to find a readable random image" },
			{ status: 404, headers: corsHeaders },
		);
	} catch (error) {
		return NextResponse.json(
			jsonError(error),
			{ status: 500, headers: corsHeaders },
		);
	}
}

export function OPTIONS() {
	return new Response(null, { status: 204, headers: corsHeaders });
}
