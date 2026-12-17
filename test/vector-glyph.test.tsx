import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	VectorGlyph,
	buildVectorPolygonPoints,
	summarizeVectorToRadialBuckets,
} from "../app/_components/vector-glyph";
import { GET as getVisual, POST as postVisual } from "../app/api/visual/[...path]/route";
import { POST as postDescribe } from "../app/api/describe/[...path]/route";
import { resolveVisualSection } from "../lib/media/visual-worker";

test("summarizeVectorToRadialBuckets normalizes arbitrary embedding dimensions", () => {
	const vector = Array.from({ length: 768 }, (_, idx) => Math.sin(idx * 0.1));
	const buckets = summarizeVectorToRadialBuckets(vector, 24);
	assert.equal(buckets.length, 24);
	for (const bucket of buckets) {
		assert(bucket >= 0.25 && bucket <= 1, `bucket out of range: ${bucket}`);
	}
	assert.equal(summarizeVectorToRadialBuckets([], 24).length, 0);
	const flat = summarizeVectorToRadialBuckets([0.5, 0.5, 0.5, 0.5], 4);
	assert.deepEqual(flat, [0.6, 0.6, 0.6, 0.6]);
});

test("VectorGlyph renders an SVG polygon shape for a saved embedding vector", () => {
	const vector = Array.from({ length: 768 }, (_, idx) => Math.cos(idx * 0.05));
	const points = buildVectorPolygonPoints(summarizeVectorToRadialBuckets(vector, 24), 28);
	assert.equal(points.split(" ").length, 24);

	const html = renderToStaticMarkup(
		<VectorGlyph vector={vector} model="siglip2-base-patch16-224:abc123" />,
	);
	assert.match(html, /role="img"/);
	assert.match(html, /aria-label="SigLIP 2 vector saved \(768d\)"/);
	assert.match(html, /<polygon /);

	assert.equal(renderToStaticMarkup(<VectorGlyph vector={null} />), "");
});

test("visual and describe API routes reject traversal and empty paths", async () => {
	for (const handler of [getVisual, postVisual, postDescribe]) {
		const traversal = await handler(new Request("http://localhost/api/test"), {
			params: Promise.resolve({ path: ["volumes-photo-new", "..", "etc", "passwd"] }),
		});
		assert.equal(traversal.status, 400);

		const emptyPath = await handler(new Request("http://localhost/api/test"), {
			params: Promise.resolve({ path: ["volumes-photo-new"] }),
		});
		assert.equal(emptyPath.status, 400);
	}
});

test("resolveVisualSection prefers section name over numeric index", () => {
	const resolved = resolveVisualSection(0, {
		name: "volumes-photo-new",
		path: "/custom/path",
	});
	assert.equal(resolved?.name, "volumes-photo-new");
});
