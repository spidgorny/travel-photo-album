import "../lib/system/load-env.ts";
import process from "node:process";
import {
	closeThumbKvClient,
	getThumbKvClient,
	thumbKvPrefix,
} from "../lib/media/thumb-store.ts";

async function main() {
	const client = await getThumbKvClient();
	if (!client) {
		throw new Error("THUMB_KV_URL is required to compact people records");
	}
	const kv = client as unknown as {
		sMembers(key: string): Promise<string[]>;
		mGet(keys: string[]): Promise<Array<string | null>>;
		set(key: string, value: string): Promise<unknown>;
		multi?: () => {
			set(key: string, value: string): unknown;
			exec(): Promise<unknown>;
		};
	};
	const indexKey = `${thumbKvPrefix}:people:v1:index`;
	const recordKey = (id: string) => `${thumbKvPrefix}:people:v1:record:${id}`;
	const ids = await kv.sMembers(indexKey);
	const batchSize = 200;
	let scanned = 0;
	let compacted = 0;
	let skipped = 0;
	for (let offset = 0; offset < ids.length; offset += batchSize) {
		const batch = ids.slice(offset, offset + batchSize);
		const rawValues = await kv.mGet(batch.map(recordKey));
		const updates: Array<[string, string]> = [];
		for (const [index, raw] of rawValues.entries()) {
			scanned += 1;
			if (typeof raw !== "string" || !raw) {
				skipped += 1;
				continue;
			}
			if (!raw.includes('"centroid"')) {
				skipped += 1;
				continue;
			}
			try {
				const parsed = JSON.parse(raw) as Record<string, unknown>;
				if (!("centroid" in parsed)) {
					skipped += 1;
					continue;
				}
				delete parsed.centroid;
				updates.push([recordKey(batch[index]), JSON.stringify(parsed)]);
				compacted += 1;
			} catch {
				skipped += 1;
			}
		}
		if (!updates.length) continue;
		const multi = kv.multi?.bind(kv);
		if (multi) {
			const tx = multi();
			for (const [key, value] of updates) tx.set(key, value);
			await tx.exec();
		} else {
			for (const [key, value] of updates) await kv.set(key, value);
		}
		console.log(
			`compacted ${compacted}/${ids.length} people records (scanned ${scanned}, skipped ${skipped})`,
		);
	}
	console.log(
		`done scanned=${scanned} compacted=${compacted} skipped=${skipped}`,
	);
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
} finally {
	await closeThumbKvClient();
}
