import type { ConfigSection } from "../config/config.ts";
import { normalizeStoredDescription, readStoredFaceDataForFile } from "./file-meta.ts";
import type { StoredDirectoryMetaEntry } from "./files-types.ts";
import { getMediaKind } from "./thumb-store.ts";
import { getVisualIndexStatus } from "../search/visual-indexing.ts";

export interface FileEnrichmentState {
	isImage: boolean;
	hasDescription: boolean;
	hasVisual: boolean;
	hasFace: boolean;
	visualReason?: string;
}

/**
 * Inspects whether each downstream enrichment already has completed output.
 * Callers should only request the checks for enabled queues.
 */
export async function inspectFileEnrichment({
	section,
	filePath,
	variant,
	meta,
	visualModelId,
	checkVisual = true,
	checkFace = true,
}: {
	section: ConfigSection;
	filePath: string[];
	variant?: string;
	meta: StoredDirectoryMetaEntry | null | undefined;
	visualModelId?: string;
	checkVisual?: boolean;
	checkFace?: boolean;
}): Promise<FileEnrichmentState> {
	const isImage = getMediaKind(filePath) === "image";
	const hasDescription = Boolean(normalizeStoredDescription(meta?.description));

	let hasVisual = true;
	let visualReason: string | undefined;
	if (checkVisual) {
		try {
			const visual = await getVisualIndexStatus({
				section,
				filePath,
				variant,
				meta,
				model: visualModelId,
			});
			hasVisual = visual.complete;
			visualReason = visual.reason;
		} catch {
			// If SigLIP/Kvrocks cannot be checked, enqueue the job so the worker
			// can retry rather than losing the update during a scan.
			hasVisual = false;
			visualReason = "visual-unavailable";
		}
	}

	let hasFace = true;
	if (isImage && checkFace) {
		try {
			hasFace = Boolean(await readStoredFaceDataForFile(section, filePath));
		} catch {
			hasFace = false;
		}
	}

	return { isImage, hasDescription, hasVisual, hasFace, visualReason };
}
