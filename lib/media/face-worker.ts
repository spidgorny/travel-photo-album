import fs from "node:fs/promises";
import invariant from "tiny-invariant";
import { getConfig, type ConfigSection } from "../config/config.ts";
import { readStoredFaceDataForFile } from "./file-meta.ts";
import { indexFaceMetadataForPeople } from "../faces/people-store.ts";
import { hasHiddenPathSegment, joinContainedSectionPath } from "./files.ts";
import {
	getEnsureSectionThumbVariant,
	normalizeFilePath,
	resolveSection,
} from "./media-worker.ts";
import {
	getMediaKind,
	isSupportedMediaPath,
	readStoredSectionThumb,
} from "./thumb-store.ts";
import {
	faceJobActions,
	getFaceSourceMode,
	type FaceJobData,
} from "./face-jobs.ts";
import type { FaceAnalyzer } from "./face-analyzer.ts";
import {
	syncSearchEntryFromStoredFile,
	type SearchSection,
} from "../search/search-index.ts";
import { Logger } from "../system/logger.ts";

const logger = new Logger("face-worker");
const defaultFaceWorkerLockDurationMs = 5 * 60 * 1000;

export const faceWorkerJobNames = {
	analyzeFaces: faceJobActions.analyzeFaces,
} as const;

export function getFaceWorkerLockDurationMs() {
	const parsedLockDuration = Number(
		process.env.FACE_WORKER_LOCK_DURATION_MS ??
			process.env.BULLMQ_WORKER_LOCK_DURATION_MS ??
			defaultFaceWorkerLockDurationMs,
	);
	return Number.isInteger(parsedLockDuration) && parsedLockDuration >= 30_000
		? parsedLockDuration
		: defaultFaceWorkerLockDurationMs;
}

export function resolveFaceJobName(
	jobName: string,
	payload?: Partial<FaceJobData>,
) {
	return payload?.action || jobName;
}

export function resolveFaceSection(
	sectionId: number,
	payloadSection?: ConfigSection,
): ConfigSection | undefined {
	const configuredSections = getConfig().sections ?? [];
	if (payloadSection?.name) {
		const byName = configuredSections.find(
			(item) => item.name === payloadSection.name,
		);
		if (byName) {
			return byName;
		}
		return payloadSection;
	}
	const resolved = resolveSection(sectionId, payloadSection) as
		ConfigSection | undefined;
	return resolved ?? configuredSections[sectionId];
}

export interface ProcessFaceJobDeps {
	analyzer?: FaceAnalyzer;
	syncSearch?: (section: SearchSection, filePath: string[]) => Promise<string>;
}

export async function processFaceJob(
	jobName: string,
	payload: FaceJobData,
	deps: ProcessFaceJobDeps = {},
) {
	const resolvedJobName = resolveFaceJobName(jobName, payload);
	switch (resolvedJobName) {
		case faceWorkerJobNames.analyzeFaces:
			return analyzeFaceJob(payload, deps);
		default:
			invariant(false, `no handler for ${resolvedJobName}`);
	}
}

async function analyzeFaceJob(payload: FaceJobData, deps: ProcessFaceJobDeps) {
	const sectionId = Number(payload?.sectionId);
	const section = resolveFaceSection(sectionId, payload?.section);
	const filePath = normalizeFilePath(payload?.filePath);
	invariant(
		Number.isInteger(sectionId),
		"sectionId is required for analyze-faces",
	);
	invariant(section, "section not found");

	if (hasHiddenPathSegment(filePath)) {
		return {
			action: faceWorkerJobNames.analyzeFaces,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "hidden-path",
		};
	}
	if (!isSupportedMediaPath(filePath) || getMediaKind(filePath) !== "image") {
		return {
			action: faceWorkerJobNames.analyzeFaces,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "unsupported-media",
		};
	}

	const relative = filePath.join("/");
	const searchSection: SearchSection = {
		...section,
		id: sectionId,
		name: section.name,
	};
	const syncSearch = deps.syncSearch ?? syncSearchEntryFromStoredFile;
	const searchStatus = async () => {
		try {
			return await syncSearch(searchSection, filePath);
		} catch (error) {
			logger.log("face_worker.search_update", {
				"face_worker.result": "failed",
				"media.file_path": relative,
				"error.message": error instanceof Error ? error.message : String(error),
			});
			throw error;
		}
	};

	const existing = await readStoredFaceDataForFile(section, filePath);
	if (!(payload?.force ?? false) && existing) {
		const search = await searchStatus();
		return {
			action: faceWorkerJobNames.analyzeFaces,
			filePath: relative,
			skipped: true,
			reason: "already-analyzed",
			faces: existing.faces?.length ?? 0,
			personNames: existing.personNames ?? [],
			search,
		};
	}

	const analyzer = deps.analyzer;
	if (!analyzer) {
		throw new Error("Face analyzer is not configured");
	}

	const sourceMode = getFaceSourceMode();
	let imagePath: string | undefined;
	let imageBase64: string | undefined;
	if (sourceMode === "thumbnail") {
		const variant = getEnsureSectionThumbVariant(payload);
		const thumb = await readStoredSectionThumb(
			section,
			filePath,
			variant,
			undefined,
		);
		if (!thumb?.buffer?.length) {
			return {
				action: faceWorkerJobNames.analyzeFaces,
				filePath: relative,
				skipped: true,
				reason: "missing-thumbnail",
			};
		}
		imageBase64 = Buffer.from(thumb.buffer).toString("base64");
	} else {
		invariant(section.path, "section.path");
		const resolvedPath = joinContainedSectionPath(section.path, filePath);
		const stat = await fs.stat(resolvedPath).catch(() => null);
		if (!stat?.isFile()) {
			return {
				action: faceWorkerJobNames.analyzeFaces,
				filePath: relative,
				skipped: true,
				reason: "missing-source",
			};
		}
		imagePath = resolvedPath;
	}

	const analyzed = await analyzer.analyze({
		imagePath,
		imageBase64,
		relativeParts: filePath,
	});
	const indexed = await indexFaceMetadataForPeople({
		section,
		filePath,
		faceMetadata: analyzed,
	});
	const faceCount = indexed.faces?.length ?? 0;
	const personNames = indexed.personNames ?? [];
	const search = await searchStatus();

	logger.log("face_worker.analyzed", {
		"face_worker.result": "succeeded",
		"media.file_path": relative,
		"face.count": faceCount,
		"face.known_people": personNames.length,
		"face.source_mode": sourceMode,
		"face.model": analyzerModel(indexed.model),
		"search.status": search,
	});

	return {
		action: faceWorkerJobNames.analyzeFaces,
		filePath: relative,
		skipped: false,
		faces: faceCount,
		personNames,
		model: indexed.model,
		search,
	};
}

function analyzerModel(model: unknown) {
	return typeof model === "string" ? model : "unknown";
}
