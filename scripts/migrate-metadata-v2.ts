import "../lib/system/load-env.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getConfig, type ConfigSection } from "../lib/config/config.ts";
import { getSectionById } from "../lib/api/api-route.ts";
import { listStoredMetaFilePaths } from "../lib/media/file-meta.ts";
import {
	listLegacyMetadataKeys,
	migrateLegacyMetadataDirectory,
} from "../lib/media/metadata-dao.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("migrate-metadata-v2");

async function findDirectories(
	section: ConfigSection,
	registryOnly: boolean,
): Promise<string[][]> {
	const directories = new Map<string, string[]>();
	directories.set("[]", []);
	for (const filePath of await listStoredMetaFilePaths(section)) {
		const folder = filePath.slice(0, -1);
		directories.set(JSON.stringify(folder), folder);
	}
	if (registryOnly) return [...directories.values()];
	if (!section.path)
		throw new Error(`Collection ${section.name} has no configured path`);
	const pending: string[][] = [[]];
	while (pending.length) {
		const folder = pending.pop()!;
		directories.set(JSON.stringify(folder), folder);
		const entries = await fs.readdir(path.join(section.path, ...folder), {
			withFileTypes: true,
		});
		for (const entry of entries) {
			if (entry.isDirectory()) pending.push([...folder, entry.name]);
		}
	}
	return [...directories.values()];
}

export async function migrateMetadataSections(
	sections: ConfigSection[],
	{
		apply,
		checkUnmapped,
		registryOnly = false,
	}: {
		apply: boolean;
		checkUnmapped: boolean;
		registryOnly?: boolean;
	},
) {
	const unmatched = new Set(await listLegacyMetadataKeys());
	let created = 0;
	let existing = 0;
	let files = 0;
	let failures = 0;
	for (const section of sections) {
		if (section.thumbPath) {
			logger.log(`${section.name}: disk metadata; skipped`);
			continue;
		}
		try {
			const folders = await findDirectories(section, registryOnly);
			for (const folder of folders) {
				const result = await migrateLegacyMetadataDirectory(
					section,
					[...folder, "meta.json"],
					apply,
				);
				for (const key of result.legacyKeys) unmatched.delete(key);
				files += result.files;
				created += result.created;
				existing += result.existing;
			}
			logger.log(`${section.name}: checked ${folders.length} directories`);
		} catch (error) {
			failures++;
			console.error(
				`${section.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	logger.log(
		`${apply ? "Migrated" : "Would migrate"}: ${created}; already v2: ${existing}; legacy entries examined: ${files}`,
	);
	if (checkUnmapped && unmatched.size) {
		const message = `${unmatched.size} legacy metadata keys could not be mapped to configured directories; v1 data was retained`;
		if (registryOnly) console.warn(`${message}; migration is incomplete`);
		else {
			failures++;
			console.error(message);
		}
	}
	return { files, created, existing, failures, unmapped: unmatched.size };
}

async function main() {
	const args = process.argv.slice(2);
	const apply = args.includes("--apply");
	const registryOnly = args.includes("--registry-only");
	const sectionIndex = args.indexOf("--section");
	const sectionInput = sectionIndex >= 0 ? args[sectionIndex + 1] : undefined;
	if (
		args.some(
			(arg, index) =>
				![
					"--apply",
					"--writers-stopped",
					"--dry-run",
					"--section",
					"--registry-only",
				].includes(arg) &&
				(sectionIndex < 0 || index !== sectionIndex + 1),
		)
	)
		throw new Error(
			"Usage: yarn migrate:metadata-v2 [--dry-run | --apply --writers-stopped] [--section name] [--registry-only]",
		);
	if (sectionIndex >= 0 && (!sectionInput || sectionInput.startsWith("--"))) {
		throw new Error("--section requires a collection name or index");
	}
	if (
		apply &&
		(args.includes("--dry-run") || !args.includes("--writers-stopped"))
	) {
		throw new Error(
			"--apply requires --writers-stopped and cannot be combined with --dry-run",
		);
	}
	const config = getConfig();
	const selected = sectionInput
		? getSectionById(config.sections, sectionInput)
		: undefined;
	if (sectionInput && !selected)
		throw new Error(`Collection not found: ${sectionInput}`);
	const result = await migrateMetadataSections(
		selected ? [selected] : config.sections,
		{
			apply,
			checkUnmapped: !selected,
			registryOnly,
		},
	);
	if (result.failures) process.exitCode = 1;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
	main()
		.catch((error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
		})
		.finally(closeThumbKvClient);
}
