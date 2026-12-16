import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ReadmePage from "../app/readme/page";
import { GET as getDataFlow } from "../app/readme/data-flow.svg/route";

test("renders the README with working contents anchors and GFM tables", async () => {
	const html = renderToStaticMarkup(await ReadmePage());

	assert.match(html, /<h1[^>]*>Travel Photo Album<\/h1>/);
	assert.match(html, /href="#architecture-at-a-glance"/);
	assert.match(html, /id="architecture-at-a-glance"/);
	assert.match(html, /<table>/);
	assert.match(html, /href="\/">[\s\S]*Back to album/);
	assert.match(html, /src="\/readme\/data-flow.svg"/);
	assert.match(html, /alt="Media processing and search workflow"/);
});

test("serves the workflow image as SVG", async () => {
	const response = await getDataFlow();

	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type") ?? "", /^image\/svg\+xml/);
	assert.match(await response.text(), /<svg[\s\S]*Photo album data flow/);
});
