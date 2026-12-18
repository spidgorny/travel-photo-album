import crypto from "node:crypto";
import sharp from "sharp";
import type { ConfigSection } from "../config/config.ts";
import { readStoredFaceDataForFile } from "../media/file-meta.ts";
import { joinContainedSectionPath } from "../media/files.ts";
import { getThumbKvClient, thumbKvPrefix } from "../media/thumb-store.ts";

function cropCacheKey(
	sectionName: string,
	filePath: string,
	faceId: string,
	size: number,
	box: { x: number; y: number; width: number; height: number },
) {
	const hash = crypto
		.createHash("sha1")
		.update(
			JSON.stringify({ sectionName, filePath, faceId, size, box }),
		)
		.digest("hex");
	return `${thumbKvPrefix}:face-crop:v1:${hash}`;
}

export async function getFaceCropBuffer({
	section,
	filePath,
	faceId,
	size = 192,
}: {
	section: ConfigSection;
	filePath: string[];
	faceId: string;
	size?: number;
}): Promise<Buffer | null> {
	if (!section.path) return null;
	const faceMeta = await readStoredFaceDataForFile(section, filePath);
	const face = faceMeta?.faces?.find((candidate) => candidate.faceId === faceId);
	if (!face) return null;

	const clampedSize = Math.max(64, Math.min(512, Math.round(size)));
	const cacheKey = cropCacheKey(
		section.name,
		filePath.join("/"),
		faceId,
		clampedSize,
		face.box,
	);
	const client = await getThumbKvClient();
	if (client) {
		const cached = await client.get(cacheKey).catch(() => null);
		if (typeof cached === "string" && cached.length > 0) {
			return Buffer.from(cached, "base64");
		}
	}

	const fullPath = joinContainedSectionPath(section.path, filePath);
	const metadata = await sharp(fullPath).metadata();
	const imageWidth = metadata.width ?? 0;
	const imageHeight = metadata.height ?? 0;
	if (!imageWidth || !imageHeight) return null;

	const pad = Math.max(face.box.width, face.box.height) * 0.25;
	const left = Math.max(0, Math.floor(face.box.x - pad));
	const top = Math.max(0, Math.floor(face.box.y - pad));
	const width = Math.max(
		1,
		Math.min(imageWidth - left, Math.ceil(face.box.width + pad * 2)),
	);
	const height = Math.max(
		1,
		Math.min(imageHeight - top, Math.ceil(face.box.height + pad * 2)),
	);

	const buffer = await sharp(fullPath)
		.extract({ left, top, width, height })
		.resize(clampedSize, clampedSize, { fit: "cover" })
		.jpeg({ quality: 82 })
		.toBuffer();

	if (client) {
		await client.set(cacheKey, buffer.toString("base64")).catch(() => {});
	}
	return buffer;
}
