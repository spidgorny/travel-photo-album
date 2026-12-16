import assert from "node:assert/strict";
import { test } from "node:test";
import { GET as dates } from "../app/api/dates/[...slug]/route.ts";
import { GET as files } from "../app/api/files/[...slug]/route.ts";
import { GET as filesByDate } from "../app/api/filesByDate/[...slug]/route.ts";
import { GET as folderInfo } from "../app/api/folder-info/[...slug]/route.ts";
import { GET as meta, PATCH as patchMeta } from "../app/api/meta/[...path]/route.ts";
import { GET as photo } from "../app/api/photo/[...path]/route.ts";
import { GET as thumb } from "../app/api/thumb/[...path]/route.ts";

test("media routes reject invalid decoded segments before accessing caches", async () => {
	for (const segment of ["..", ".hidden", "/etc", "a/b", "a\\b"]) {
		const request = new Request("http://localhost/api/test");
		const slugContext = { params: Promise.resolve({ slug: ["section", segment] }) };
		const pathContext = { params: Promise.resolve({ path: ["section", segment] }) };
		for (const handler of [dates, files, filesByDate, folderInfo]) {
			assert.equal((await handler(request, slugContext)).status, 400);
		}
		for (const handler of [meta, patchMeta, photo, thumb]) {
			assert.equal((await handler(request, pathContext)).status, 400);
		}
	}
});
