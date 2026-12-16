import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScanButton } from "../app/_components/nav/section-folders";

test("scan control identifies the selected nested folder", () => {
	const html = renderToStaticMarkup(
		createElement(ScanButton, {
			section: { id: 0, name: "photos" },
			folderPath: "trip/day",
			label: "Scan / rescan folder",
		}),
	);
	assert.match(html, /Scan \/ rescan folder/);
	assert.match(html, /Scan trip\/day recursively/);
});
