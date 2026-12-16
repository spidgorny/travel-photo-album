import fs from "node:fs/promises";
import path from "node:path";
import type { Dirent } from "node:fs";
import type { ConfigSection } from "../config/config.ts";
import { isHiddenPathSegment, joinContainedSectionPath } from "./files.ts";

export async function readScanDirectory(
	section: ConfigSection,
	segments: string[],
) {
	if (!section.path) throw new Error("Collection path is not configured");
	const entries = await fs.readdir(joinContainedSectionPath(section.path, segments), {
		withFileTypes: true,
	});
	return entries
		.filter((entry) => !isHiddenPathSegment(entry.name))
		.sort((a, b) =>
			a.name.localeCompare(b.name, undefined, {
				numeric: true,
				sensitivity: "base",
			}),
		);
}

export function boundScanEntries(
	entries: Dirent[],
	section: ConfigSection,
	segments: string[],
) {
	if (segments.length) return entries;
	let result = entries;
	if (section.from) {
		const start = result.findIndex((entry) => entry.name === section.from);
		if (start >= 0) result = result.slice(start);
	}
	if (section.till) {
		const end = result.findIndex((entry) => entry.name === section.till);
		if (end >= 0) result = result.slice(0, end + 1);
	}
	return result;
}

export async function validateScanFolder(
	section: ConfigSection,
	folder: unknown,
): Promise<string[]> {
	if (
		!Array.isArray(folder) ||
		!folder.every(
			(part) =>
				typeof part === "string" &&
				part.length > 0 &&
				part !== "." &&
				part !== ".." &&
				!part.includes("/") &&
				!part.includes("\\") &&
				!part.includes("\0") &&
				!isHiddenPathSegment(part),
		)
	)
		throw new Error("Invalid folder path");
	if (!section.path) throw new Error("Collection path is not configured");
	const root = await fs.realpath(section.path);
	const rootEntries = boundScanEntries(
		await readScanDirectory(section, []),
		section,
		[],
	);
	if (
		folder.length &&
		!rootEntries.some(
			(entry) => entry.name === folder[0] && entry.isDirectory(),
		)
	) {
		throw new Error("Folder is outside the visible collection");
	}
	let current = root;
	for (const segment of folder) {
		current = path.join(current, segment);
		if (!(await fs.lstat(current)).isDirectory()) {
			throw new Error("Folder must be a directory without symlinks");
		}
	}
	const relative = path.relative(root, await fs.realpath(current));
	if (
		relative === ".." ||
		relative.startsWith(`..${path.sep}`) ||
		path.isAbsolute(relative)
	) {
		throw new Error("Folder is outside the collection");
	}
	return folder;
}
