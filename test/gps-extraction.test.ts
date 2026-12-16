import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { buildImageMetaData } from "../lib/media/file-meta.ts";

test("extracts GPS from image EXIF in Node", async () => {
	const image = await sharp({
		create: { width: 8, height: 8, channels: 3, background: "blue" },
	})
		.jpeg()
		.withExif({
			IFD3: {
				GPSLatitudeRef: "N",
				GPSLatitude: "51/1 30/1 0/1",
				GPSLongitudeRef: "W",
				GPSLongitude: "0/1 7/1 0/1",
			},
		})
		.toBuffer();
	const metadata = await buildImageMetaData(
		{ name: "test", path: "/nonexistent" },
		["20240101.jpg"],
		{ sourceBuffer: image, existingMeta: { COMPUTED: {} } },
	);
	assert.equal(metadata.GPS?.latitude, 51.5);
	assert.ok(Math.abs((metadata.GPS?.longitude ?? 0) + 7 / 60) < 0.00001);
});
