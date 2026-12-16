import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchRebuildControl } from "../app/queues/search-rebuild-control";

test("the dashboard exposes the rebuild control and warns about incomplete results", () => {
	const html = renderToStaticMarkup(createElement(SearchRebuildControl));
	assert.match(html, /Rebuild search index/);
	assert.match(html, /Search results may be incomplete/);
});
