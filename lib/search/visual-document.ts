import { createHash } from "node:crypto";

export const hashVisualValue = (value: string) =>
	createHash("sha256").update(value).digest("hex");

export const visualDocumentId = (section: string, filePath: string) =>
	hashVisualValue(JSON.stringify([section, filePath]));

export const visualSectionKey = (name: string) => hashVisualValue(name);
