import assert from "node:assert/strict";
import { test } from "node:test";
import { previousDocsAreStaleSectionRemap } from "../lib/search/search-index.ts";

test("previous docs from another section name are treated as stale ID remaps", () => {
	assert.equal(
		previousDocsAreStaleSectionRemap([{ sectionName: "dji-drone" }], "p-photos"),
		true,
	);
	assert.equal(
		previousDocsAreStaleSectionRemap(
			[{ sectionName: "old-a" }, { sectionName: "old-b" }],
			"new",
		),
		true,
	);
	// Same-name docs indicate real metadata loss for this section.
	assert.equal(
		previousDocsAreStaleSectionRemap([{ sectionName: "p-photos" }], "p-photos"),
		false,
	);
	assert.equal(
		previousDocsAreStaleSectionRemap(
			[{ sectionName: "old" }, { sectionName: "p-photos" }],
			"p-photos",
		),
		false,
	);
	assert.equal(previousDocsAreStaleSectionRemap([], "p-photos"), false);
	assert.equal(previousDocsAreStaleSectionRemap([{ sectionName: "" }], "p-photos"), false);
});
