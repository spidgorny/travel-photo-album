import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import Link from "next/link";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "README",
	description: "Project documentation for Travel Photo Album.",
};

export default async function ReadmePage() {
	const readme = await readFile(path.join(process.cwd(), "README.md"), "utf8");

	return (
		<main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
			<Link
				href="/"
				className="inline-flex rounded-full border border-sky-400/20 bg-sky-400/10 px-4 py-2 text-sm font-medium text-sky-200 transition hover:bg-sky-400/20"
			>
				← Back to album
			</Link>
			<article className="mt-6 overflow-x-auto rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-5 leading-7 text-slate-300 shadow-xl sm:p-8 [&_a]:text-sky-300 [&_a]:underline [&_a]:underline-offset-4 [&_blockquote]:border-l-4 [&_blockquote]:border-slate-600 [&_blockquote]:pl-4 [&_code]:rounded [&_code]:bg-slate-800 [&_code]:px-1 [&_code]:text-sm [&_h1]:mb-6 [&_h1]:text-3xl [&_h1]:font-bold [&_h1]:text-white [&_h2]:mb-4 [&_h2]:mt-10 [&_h2]:border-b [&_h2]:border-white/10 [&_h2]:pb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:text-white [&_h3]:mb-3 [&_h3]:mt-7 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:text-white [&_li]:my-1 [&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-4 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-slate-900 [&_pre]:p-4 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-4 [&_table]:w-full [&_table]:min-w-[36rem] [&_table]:border-collapse [&_td]:border [&_td]:border-white/10 [&_td]:p-3 [&_th]:border [&_th]:border-white/10 [&_th]:bg-white/5 [&_th]:p-3 [&_th]:text-left [&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-6">
				<ReactMarkdown
					remarkPlugins={[remarkGfm]}
					rehypePlugins={[rehypeSlug]}
					urlTransform={(url, key) =>
						key === "src" && url === "docs/data-flow.svg"
							? "/readme/data-flow.svg"
							: defaultUrlTransform(url)
					}
				>
					{readme}
				</ReactMarkdown>
			</article>
		</main>
	);
}
