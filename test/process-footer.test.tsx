import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProcessFooter } from "../app/_components/process-footer";

test("renders a process footer while status is loading", () => {
	const html = renderToStaticMarkup(createElement(ProcessFooter));
	assert.match(html, /Processes/);
	assert.match(html, /loading/);
});
