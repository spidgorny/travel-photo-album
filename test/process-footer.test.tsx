import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { ProcessFooter } from "../app/_components/process-footer";

test("renders a process footer while status is loading", () => {
	const html = renderToStaticMarkup(createElement(ProcessFooter));
	assert.match(html, /Processes/);
	assert.match(html, /loading/);
});

test("compact footer retains worker status, scan details, and job logs", () => {
	const html = renderToStaticMarkup(
		createElement(
			SWRConfig,
			{
				value: {
					fallback: {
						"/api/scans": {
							workers: 1,
							processes: [],
							scans: [
								{
									id: "scan",
									section: "photos",
									folder: ["trip"],
									state: "active",
									progress: {
										directories: 1,
										files: 2,
										enqueued: 1,
										skipped: 1,
										inaccessibleDirectories: 1,
									},
									logs: ["Skipped inaccessible folder"],
								},
							],
						},
						"/api/processes": {
							queues: [
								{
									label: "media",
									status: "running",
									workers: 1,
									active: 1,
									waiting: 2,
									jobs: [
										{
											id: "job",
											name: "thumbnail",
											file: "trip/photo.jpg",
											logs: ["Processing thumbnail"],
										},
									],
								},
								{
									label: "description",
									status: "unavailable",
									workers: 0,
									active: 0,
									waiting: 3,
									jobs: [],
								},
							],
						},
					},
				},
			},
			createElement(ProcessFooter),
		),
	).replace(/<!--.*?-->/g, "");

	assert.match(html, /media worker: running/i);
	assert.match(html, /1 connected · 1 active · 2 queued/);
	assert.match(html, /thumbnail: trip\/photo\.jpg/);
	assert.match(html, /Processing thumbnail/);
	assert.match(html, /description worker: unavailable/i);
	assert.match(html, /0 connected · 0 active · 3 queued · No active jobs/);
	assert.match(html, /1 inaccessible folder/);
	assert.match(html, /Skipped inaccessible folder/);
	assert.match(html, /Queue dashboard/);
});
