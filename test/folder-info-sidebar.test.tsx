import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { FolderInfoSidebar } from "../app/_components/folder-info-sidebar";

test("folder details defer their viewport portal until the client mounts", () => {
	for (const isOpen of [false, true]) {
		const html = renderToString(
			createElement(FolderInfoSidebar, {
				isOpen,
				onClose: () => {},
				sectionName: "photos",
			}),
		);
		assert.equal(html, "");
	}
});
