import { NextResponse } from "next/server";
import invariant from "tiny-invariant";
import { getConfig } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	isSafePathSegments,
	jsonError,
} from "../../../../lib/api/api-route";
import {
	buildImageMetaData,
	getStoredMetaDate,
	normalizeStoredDescription,
	readStoredMetaForFile,
	updateStoredMetaForFile,
} from "../../../../lib/media/file-meta";
import type { StoredDirectoryMetaEntry } from "../../../../lib/media/files-types";
import { joinContainedSectionPath } from "../../../../lib/media/files";
import {
	generateImageDescription,
	isAutoDescriptionEnabled,
} from "../../../../lib/media/image-description";
import {
	ensureSectionThumb,
	getMediaKind,
	isVideoPath,
	readStoredSectionThumb,
} from "../../../../lib/media/thumb-store";
import { upsertSearchEntryFromStoredMeta } from "../../../../lib/search/search-index";

interface RouteContext {
	params: Promise<{
		path?: string[];
	}>;
}

export async function POST(_request: Request, { params }: RouteContext) {
	const { path: pathSegments = [] } = await params;
	const [sectionInput, ...filePath] = pathSegments;
	if (!filePath.length || !isSafePathSegments(filePath)) {
		return NextResponse.json({ status: "error", message: "Invalid media path" }, { status: 400 });
	}

	try {
		const sections = getConfig().sections;
		const section = getSectionById(sections, sectionInput);
		invariant(section, "section not found");
		const sectionId = getSectionIndex(sections, section);

		if (getMediaKind(filePath) !== "image" || isVideoPath(filePath)) {
			return NextResponse.json(
				{ status: "error", message: "Caption generation is only supported for images" },
				{ status: 400 },
			);
		}
		if (!isAutoDescriptionEnabled()) {
			return NextResponse.json(
				{
					status: "error",
					message: "Ollama captioning requires OLLAMA_BASE_URL and OLLAMA_MODEL",
				},
				{ status: 503 },
			);
		}

		const storedThumb = await readStoredSectionThumb(section, filePath, undefined, undefined);
		const rawThumb =
			storedThumb ?? (await ensureSectionThumb(section, filePath, undefined, undefined));
		const thumb =
			"buffer" in rawThumb && rawThumb.buffer
				? {
						kind: "buffer" as const,
						buffer: rawThumb.buffer,
						mimeType: String(rawThumb.mimeType || "image/jpeg"),
					}
				: {
						kind: "file" as const,
						path: "path" in rawThumb ? rawThumb.path : undefined,
						mimeType: String(rawThumb.mimeType || "image/jpeg"),
					};
		const { description: generatedDescription, model } = await generateImageDescription({ thumb });
		if (!generatedDescription) {
			throw new Error("Ollama returned an empty description");
		}

		const existingMeta = await readStoredMetaForFile(section, filePath);
		const baseMeta: StoredDirectoryMetaEntry = existingMeta ??
			(section.path ? await buildImageMetaData(section, filePath) : { COMPUTED: {} });
		const { entry: nextMeta } = await updateStoredMetaForFile(section, filePath, (current) => {
			const merged: StoredDirectoryMetaEntry = {
				...baseMeta,
				...(current ?? {}),
				COMPUTED: current?.COMPUTED ?? baseMeta.COMPUTED ?? {},
			};
			const resolvedDate = section.path
				? getStoredMetaDate(joinContainedSectionPath(section.path, filePath), merged)
				: merged.date;
			return {
				...merged,
				...(resolvedDate ? { date: resolvedDate } : {}),
				description: generatedDescription,
			};
		});

		try {
			await upsertSearchEntryFromStoredMeta(
				{ ...section, id: sectionId },
				filePath,
				nextMeta,
			);
		} catch (searchError) {
			console.warn("describe_route.search_update", {
				result: "failed",
				filePath: filePath.join("/"),
				error: searchError instanceof Error ? searchError.message : String(searchError),
			});
		}

		return NextResponse.json(
			{
				ok: true,
				model,
				description: normalizeStoredDescription(nextMeta.description) ?? generatedDescription,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
