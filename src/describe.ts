/** Fabric arguments and audit results as native tool body nodes. */
import type { UiNode } from "@oh-my-pi/pi-tui";
import { node } from "./node.js";
import { grepTree, pathTree } from "./tree.js";

/** A styled run; structurally TspSpan, declared here so no pi-wire import is needed. */
type Span = { t: string; s?: string; href?: string };

export type FabricExecArgs = {
	code?: string | string[];
	payloads?: Record<string, string>;
	resultFormat?: string;
	tokenBudget?: number;
	agentBudget?: number;
	timeoutMs?: number;
	display?: unknown;
};

export type FabricAudit = {
	ref: string;
	tool?: string;
	provider?: string;
	success?: boolean;
	error?: string;
	args?: Record<string, unknown>;
	result?: unknown;
	resultTruncated?: boolean;
	fromTrace?: boolean;
	startedAt?: number;
	endedAt?: number;
};

export type FabricDetails = {
	success?: boolean;
	error?: string;
	progress?: string;
	phases?: string[];
	audits?: FabricAudit[];
	/** Trace operations the byte cap dropped before rendering; 0 when none. */
	droppedOperations?: number;
};

export type DescribeOptions = {
	expanded?: boolean;
	isPartial?: boolean;
	argsComplete?: boolean;
	executionStarted?: boolean;
	media?: boolean;
	elapsedMs?: number;
};

const AUDITS_COLLAPSED = 8;
const AUDITS_EXPANDED = 30;
const DETAIL_CHARS = 72;
const HOVER_CHARS = 1200;

const span = (t: string, s?: string): Span => (s === undefined ? { t } : { t, s });
const text = (spans: Span[]): UiNode => node("text", { spans });
const muted = (t: string): UiNode => text([span(t, "muted")]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const cut = (value: string, max: number): string => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);

const firstLine = (value: string): string => {
	for (const line of value.split("\n")) {
		if (line.trim() !== "") return line.trim();
	}
	return "";
};

const countLabel = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The program text as the model sent it; an array of lines is joined. */
export function programText(args: FabricExecArgs | undefined): string {
	const code = args?.code;
	const value = Array.isArray(code) ? code.join("\n") : typeof code === "string" ? code : "";
	return value
		.replace(/\r\n?/g, "\n")
		.replace(/[\t ]+$/gm, "")
		.replace(/\n+$/, "");
}

export function codeLineCount(args: FabricExecArgs | undefined): number {
	const program = programText(args);
	return program === "" ? 0 : program.split("\n").length;
}

/** Mirrors omp's normalizeRunDisplay: an object with name/description, or the string shorthand. */
function runDisplay(value: unknown): { name?: string; description?: string } {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (isRecord(parsed)) return runDisplay(parsed);
			} catch {
				// Not JSON after all: fall through to the raw string.
			}
		}
		return trimmed === "" ? {} : { name: trimmed };
	}
	if (!isRecord(value)) return {};
	const name = typeof value.name === "string" && value.name.trim() !== "" ? value.name.trim() : undefined;
	const description =
		typeof value.description === "string" && value.description.trim() !== "" ? value.description.trim() : undefined;
	return { name, description };
}

/** `1.2s` / `850ms` / `30s`, as omp's tool-call timing reads. */
function formatDuration(ms: number | undefined): string | undefined {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
	if (ms < 1000) return `${Math.round(ms)}ms`;
	const seconds = (ms / 1000).toFixed(1);
	return `${seconds.endsWith(".0") ? seconds.slice(0, -2) : seconds}s`;
}

const pathText = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? cut(value.trim(), DETAIL_CHARS) : undefined;

const patternText = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? cut(`/${value.trim()}/`, DETAIL_CHARS) : undefined;

const pair = (left: string | undefined, right: string | undefined, join: string): string | undefined =>
	left === undefined ? right : right === undefined ? left : `${left}${join}${right}`;

const commandText = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const line = firstLine(value);
	return line === "" ? undefined : cut(`$ ${line}`, DETAIL_CHARS);
};

/** The titles omp's own card gives core tools (coreToolTitle, without the highlighting). */
const CORE_DETAILS: Record<string, (args: Record<string, unknown>) => string | undefined> = {
	grep: (args) => pair(patternText(args.pattern), pathText(args.path), " in "),
	find: (args) => pair(patternText(args.pattern ?? args.query), pathText(args.path), " in "),
	ls: (args) => pathText(args.path) ?? commandText(args.command),
	read: (args) => pathText(args.path),
	write: (args) => pathText(args.path),
	edit: (args) => pathText(args.path),
	bash: (args) => commandText(args.command),
};

const nonEmpty = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
};

/** One line, capped: a provider row names a call, it does not paste it. */
const oneLine = (value: string, max: number): string => {
	const single = value.replace(/\s+/g, " ").trim();
	return single.length <= max ? single : `${single.slice(0, max - 1)}…`;
};

/** How many entries a provider answered with, when it answered with a list. */
const countOf = (result: unknown): string | undefined => (Array.isArray(result) ? String(result.length) : undefined);

const shortId = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value.slice(0, 8) : undefined;

/** The questions a judgment call asked, and the backend that answered them. */
function judgmentDetail(args: Record<string, unknown>, result: unknown): string | undefined {
	const questions = isRecord(args.questions) ? args.questions : undefined;
	let asked: string | undefined;
	if (questions !== undefined) {
		const keys = Object.keys(questions);
		const only = keys.length === 1 ? questions[keys[0]!] : undefined;
		const instructions = isRecord(only) ? nonEmpty(only.instructions) : undefined;
		if (keys.length === 1) asked = instructions === undefined ? "1 question" : oneLine(instructions, 44);
		else if (keys.length > 1) asked = countLabel(keys.length, "question");
	}
	let backend: string | undefined;
	if (isRecord(result)) {
		backend =
			typeof result.backend === "string"
				? (result.backend.split("/").pop() ?? result.backend)
				: result.ok === false
					? nonEmpty(result.reason)
					: undefined;
	}
	return pair(asked, backend, " · ");
}

/** What a provider call's row says after its label (fabric's own `providerCallDetail`). */
type ProviderDetail = (tool: string, args: Record<string, unknown>, result: unknown) => string | undefined;

const PROVIDER_DETAILS: Record<string, ProviderDetail> = {
	judgment: (tool, args, result) => (tool === "ask" ? judgmentDetail(args, result) : undefined),
	agents: (tool, args, result) => {
		const name = nonEmpty(args.name);
		const id = shortId(args.id);
		const message = nonEmpty(args.message);
		switch (tool) {
			case "create":
				return name;
			case "remove":
			case "stop":
			case "cleanup":
			case "wait":
			case "status":
			case "actorStatus":
			case "messages":
				return name ?? id;
			case "ask":
			case "tell":
				return pair(name ?? id, message === undefined ? undefined : oneLine(message, 48), " ");
			case "actors":
			case "list":
			case "models":
			case "peers":
				return countOf(result);
			default:
				return name ?? id;
		}
	},
	mesh: (tool, args, result) => {
		switch (tool) {
			case "publish":
				return nonEmpty(args.topic);
			case "read":
				return pair(nonEmpty(args.topic), countOf(result), " · ");
			case "get":
			case "put":
			case "delete":
				return nonEmpty(args.key);
			case "list":
				return pair(nonEmpty(args.prefix), countOf(result), " · ");
			case "members":
				return countOf(result);
			default:
				return undefined;
		}
	},
	mcp: (tool, args, result) => {
		switch (tool) {
			case "$call":
				return pair(nonEmpty(args.server), nonEmpty(args.tool), ".");
			case "$register":
				return nonEmpty(args.name);
			case "$servers":
				return countOf(result);
			default:
				return undefined;
		}
	},
	fabric: (tool, args, result) => {
		switch (tool) {
			case "discovery.providers":
			case "discovery.models":
			case "discovery.search":
				return countOf(result);
			case "discovery.list": {
				const detail = [nonEmpty(args.provider), nonEmpty(args.namespace), countOf(result)].filter(Boolean).join(" · ");
				return detail === "" ? undefined : detail;
			}
			case "discovery.describe":
				return nonEmpty(args.ref);
			case "workflow.parallel":
			case "workflow.pipeline": {
				const items = typeof args.itemCount === "number" ? countLabel(args.itemCount, "item") : undefined;
				const stages = typeof args.stageCount === "number" ? countLabel(args.stageCount, "stage") : undefined;
				return pair(items, stages, " · ");
			}
			default:
				return undefined;
		}
	},
};

/** The core tools whose argument is one file: their row's path is a link to it. */
const PATH_TOOLS = new Set(["read", "write", "edit"]);

/** The core tool a call names: `grep`, from `grep` or omp's namespaced `omp.grep`. */
function coreToolName(audit: FabricAudit): string | undefined {
	const provider = audit.provider?.toLowerCase();
	if (provider !== undefined && provider !== "omp") return undefined;
	const raw = (audit.tool ?? audit.ref ?? "").toLowerCase();
	if (raw === "") return undefined;
	if (CORE_DETAILS[raw] !== undefined) return raw;
	const leaf = raw.split(".").pop();
	return leaf !== undefined && CORE_DETAILS[leaf] !== undefined ? leaf : undefined;
}

/** The one argument that names the call: a core tool's own title, else its provider's row. */
function callDetail(audit: FabricAudit): string | undefined {
	const args = audit.args ?? {};
	const name = coreToolName(audit);
	const named = name === undefined ? undefined : CORE_DETAILS[name]?.(args);
	if (named !== undefined) return named;
	const provider = audit.provider?.toLowerCase();
	const tool = audit.tool ?? (audit.ref ?? "").split(".")[1];
	const fromProvider =
		provider === undefined || tool === undefined ? undefined : PROVIDER_DETAILS[provider]?.(tool, args, audit.result);
	if (fromProvider !== undefined) return fromProvider;
	for (const key of [
		"task",
		"path",
		"query",
		"message",
		"search",
		"pattern",
		"command",
		"text",
		"prompt",
		"question",
		"input",
		"content",
		"expression",
		"url",
		"topic",
		"key",
		"filter",
		"name",
		"q",
		"ref",
		"op",
	]) {
		const value = args[key];
		if (key === "command") {
			const command = commandText(value);
			if (command !== undefined) return command;
			continue;
		}
		if (typeof value === "string" && value.trim() !== "") return cut(value.trim(), DETAIL_CHARS);
	}
	for (const value of Object.values(args)) {
		if (typeof value === "string" && value.trim() !== "") return cut(value.trim(), DETAIL_CHARS);
		if (typeof value === "number" || typeof value === "boolean") return String(value);
	}
	return undefined;
}

function jsonSafe(value: unknown): string | undefined {
	try {
		return JSON.stringify(value, null, 2) ?? undefined;
	} catch {
		return undefined;
	}
}

/**
 * What a call handed back, as terminal text: its string as-is, the `output` field
 * when it answers with an envelope (`{ ok, output, details }`), else its JSON.
 * Never syntax-highlighted: what a tool returns is terminal output, so `ansi`
 * draws it the way it was written, colors and all.
 */
function resultText(result: unknown): string | undefined {
	if (typeof result === "string") return result;
	if (isRecord(result)) {
		const output = result.output;
		if (typeof output === "string") return output;
		if (output !== undefined && output !== null) return jsonSafe(output);
	}
	return jsonSafe(result);
}

/**
 * A call's result split for drawing: a string as text, a record or array as a
 * JSON tree, an envelope's `output` in place of the envelope.
 */
function resultValue(result: unknown): { text?: string; value?: unknown } {
	if (typeof result === "string") return { text: result };
	if (isRecord(result)) {
		const output = result.output;
		if (typeof output === "string") return { text: output };
		if (output !== undefined && output !== null) return { value: output };
		return { value: result };
	}
	if (Array.isArray(result)) return { value: result };
	return { text: jsonSafe(result) };
}

/** How many roots a JSON tree shows: an array's items, a record's keys. */
function jsonCount(value: unknown): number {
	if (Array.isArray(value)) return value.length;
	if (isRecord(value)) return Object.keys(value).length;
	return 1;
}

/** How tall a JSON tree is, for choosing a fold that previews it. */
function jsonHeight(value: unknown): number {
	const text = jsonSafe(value);
	return text === undefined ? jsonCount(value) : text.split("\n").length;
}

function callDuration(audit: FabricAudit): number | undefined {
	return audit.startedAt !== undefined && audit.endedAt !== undefined ? audit.endedAt - audit.startedAt : undefined;
}

/** One hunk as Tern's `diff` kind takes it: the two start numbers and the marked lines. */
type DiffHunk = { oldStart: number; newStart: number; lines: string[] };

/** A numbered diff row: side marker, optional line number and `|`, then text. */
const DIFF_ROW = /^([+\- ])(\s*\d+)\|(.*)$/s;
const DIFF_ROW_LEGACY = /^([+\- ])(?:(\s*\d+)\s)?(.*)$/s;

/**
 * omp's edit diff as hunks, mirroring its own `parseCompactDiff`: removed rows
 * carry old numbers, added rows new ones, context rows old ones, and the other
 * side follows from the running offset. A gap in a side's numbering starts a new
 * hunk, which is how a multi-edit diff stays correct; a blank or `…` row ends
 * one. Runs without a change (far anchor lines) are dropped.
 */
function parseOmpDiff(raw: string): DiffHunk[] | undefined {
	const hunks: DiffHunk[] = [];
	let lines: string[] = [];
	let changed = false;
	let oldStart = 1;
	let newStart = 1;
	let nextOld = 1;
	let nextNew = 1;
	const close = (): void => {
		if (changed) hunks.push({ oldStart, newStart, lines });
		lines = [];
		changed = false;
	};
	for (const row of raw.replace(/\r\n?/g, "\n").split("\n")) {
		const match = DIFF_ROW.exec(row) ?? DIFF_ROW_LEGACY.exec(row);
		if (match === null) {
			const trimmed = row.trim();
			if (trimmed === "" || trimmed === "..." || trimmed === "…") close();
			continue;
		}
		const mark = match[1] ?? " ";
		const number = Number.parseInt(match[2] ?? "", 10);
		const text = match[3] ?? "";
		const expected = mark === "+" ? nextNew : nextOld;
		if (Number.isFinite(number) && number !== expected) {
			close();
			nextOld += number - expected;
			nextNew += number - expected;
		}
		if (lines.length === 0) {
			oldStart = nextOld;
			newStart = nextNew;
		}
		lines.push(mark + text);
		if (mark !== "+") nextOld += 1;
		if (mark !== "-") nextNew += 1;
		changed ||= mark !== " ";
	}
	close();
	return hunks.length === 0 ? undefined : hunks;
}

/** Three lines of context on each side, as every diff reader expects. */
const DIFF_CONTEXT = 3;

/**
 * A diff built from the two texts when the envelope's own diff did not survive
 * (a preview or a cap can drop the field): the common head and tail are found,
 * the middle is one removal run and one addition run.
 */
function diffFromTexts(oldText: string, newText: string): DiffHunk[] | undefined {
	const oldLines = oldText.replace(/\n+$/, "").split("\n");
	const newLines = newText.replace(/\n+$/, "").split("\n");
	let head = 0;
	while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head]) head += 1;
	let tail = 0;
	while (
		tail < oldLines.length - head &&
		tail < newLines.length - head &&
		oldLines[oldLines.length - 1 - tail] === newLines[newLines.length - 1 - tail]
	) {
		tail += 1;
	}
	const removed = oldLines.slice(head, oldLines.length - tail);
	const added = newLines.slice(head, newLines.length - tail);
	if (removed.length === 0 && added.length === 0) return undefined;
	const contextBefore = Math.max(0, head - DIFF_CONTEXT);
	const lines = [
		...oldLines.slice(contextBefore, head).map((line) => " " + line),
		...removed.map((line) => "-" + line),
		...added.map((line) => "+" + line),
		...oldLines
			.slice(oldLines.length - tail, Math.min(oldLines.length, oldLines.length - tail + DIFF_CONTEXT))
			.map((line) => " " + line),
	];
	return [{ oldStart: contextBefore + 1, newStart: contextBefore + 1, lines }];
}

/** The `details` object fabric replaced with its own cut JSON text, when it capped it. */
function cappedDetails(result: unknown): boolean {
	return isRecord(result) && isRecord(result.details) && result.details.fabricTruncated === true;
}

/**
 * A path as the link Tern opens it with: its routing hands a `file://` URL to the
 * file itself. A relative one resolves against the directory omp runs in, which is
 * the session's workspace -- the audit carries no cwd of its own.
 */
function fileHref(path: string): string | undefined {
	const trimmed = path.replace(/[\\/]+$/, "");
	if (trimmed === "") return undefined;
	const absolute = /^([A-Za-z]:[\\/]|[\\/]{2}|[\\/])/.test(trimmed) ? trimmed : `${process.cwd()}/${trimmed}`;
	const slashed = absolute.replace(/\\/g, "/");
	// A UNC path's two leading slashes are the URL authority, not a long root.
	if (slashed.startsWith("//")) return "file:" + slashed;
	return "file:///" + slashed.replace(/^\/+/, "");
}

/**
 * The diff an edit answered with: `details.diff` (omp's `<marker><line>|text`
 * rows) when it survived, else one built from `details.oldText`/`newText`.
 */
function editDiff(result: unknown): { hunks: DiffHunk[]; path?: string } | undefined {
	if (!isRecord(result)) return undefined;
	const details = isRecord(result.details) ? result.details : result;
	const raw = typeof details.diff === "string" ? details.diff : undefined;
	const hunks = raw === undefined ? undefined : parseOmpDiff(raw);
	const oldText = typeof details.oldText === "string" ? details.oldText : undefined;
	const newText = typeof details.newText === "string" ? details.newText : undefined;
	const resolved =
		hunks ?? (oldText !== undefined && newText !== undefined ? diffFromTexts(oldText, newText) : undefined);
	if (resolved === undefined) return undefined;
	const path = typeof details.path === "string" ? details.path : undefined;
	return path === undefined ? { hunks: resolved } : { hunks: resolved, path };
}

/** What the call ran, as the head names it: `grep` for a core tool, else its ref (`mesh.read`). */
function callLabel(audit: FabricAudit): string {
	const ref = firstLine(audit.ref ?? audit.tool ?? "call");
	const label = coreToolName(audit) ?? ref;
	return label === "" ? "call" : label;
}

/** The call's own line: the tool, its one argument, how long it took. */
function callHead(audit: FabricAudit): Span[] {
	const label = callLabel(audit);
	const head: Span[] = [span(label, "strong")];
	// A bash command and a spawned agent's brief are bodies of their own, not labels.
	const detail = label === "bash" ? undefined : (spawnLabel(audit) ?? callDetail(audit));
	if (detail !== undefined) {
		// A call that names one file opens it: read/write/edit name a path, and an
		// edit whose change fabric capped has no diff, so the file is how the reader
		// sees the change. The whole line links, so a click anywhere opens it.
		const path = PATH_TOOLS.has(label) ? audit.args?.path : undefined;
		const href = typeof path === "string" ? fileHref(path) : undefined;
		if (href !== undefined) head[0] = { ...head[0]!, href };
		head.push(span(" "), href === undefined ? span(detail, "accent") : { t: detail, s: "accent", href });
	}
	const took = formatDuration(callDuration(audit));
	if (took !== undefined) head.push(span(` · ${took}`, "muted"));
	if (audit.success === false) head.push(span(" · failed", "error"));
	return head;
}

/** A judgment's verdict and the bullets under it, as the answer itself reads. */
type JudgmentAnswer = { verdict: string; bullets: string[]; tone: "success" | "error" };

function judgmentAnswer(result: unknown): JudgmentAnswer | undefined {
	if (!isRecord(result)) return undefined;
	if (result.ok === false) {
		const reason = nonEmpty(result.reason) ?? "failed";
		const detail = nonEmpty(result.detail);
		return { verdict: reason, bullets: detail === undefined ? [] : [detail], tone: "error" };
	}
	if (result.ok !== true || !isRecord(result.answers)) return undefined;
	const answers = Object.entries(result.answers);
	const bullets: string[] = [];
	let verdict: string | undefined;
	for (const [id, value] of answers) {
		if (!isRecord(value)) continue;
		if (value.type === "bool" && typeof value.bool === "number") {
			const yes = value.bool >= 0.5;
			const percent = Math.round((yes ? value.bool : 1 - value.bool) * 100);
			bullets.push(id + ": " + (yes ? "yes" : "no") + " · " + percent + "%");
			if (answers.length === 1) verdict = (yes ? "yes" : "no") + " · " + percent + "%";
		} else if (value.type === "choice" && typeof value.choice === "string") {
			const confidence = typeof value.confidence === "number" ? " · " + Math.round(value.confidence * 100) + "%" : "";
			bullets.push(id + ": " + value.choice + confidence);
			if (answers.length === 1) verdict = value.choice + confidence;
		} else if (value.type === "score" && typeof value.score === "number") {
			bullets.push(id + ": " + value.score);
			if (answers.length === 1) verdict = String(value.score);
		}
	}
	if (verdict === undefined && bullets.length === 0) return undefined;
	return { verdict: verdict ?? countLabel(bullets.length, "answer"), bullets, tone: "success" };
}

/**
 * A judgment answers with a verdict and its bullets, not with a JSON dump: the
 * verdict is the badge, every question it answered is one line under it.
 */
function judgmentOutput(audit: FabricAudit, index: number): UiNode | undefined {
	const answer = judgmentAnswer(audit.result);
	if (answer === undefined) return undefined;
	const raw = isRecord(audit.result) ? nonEmpty(audit.result.backend) : undefined;
	const backend = raw === undefined ? undefined : (raw.split("/").pop() ?? raw);
	const head: Span[] = [span("judgment", "muted")];
	if (backend !== undefined) head.push(span(" · " + backend, "muted"));
	if (answer.bullets.length > 0) head.push(span(" · " + countLabel(answer.bullets.length, "answer"), "muted"));
	return disclosure(
		`output:${index}:judgment`,
		head,
		"omp-fabric.judgment",
		[
			node("badge", {
				propKey: `output:${index}:verdict`,
				text: answer.verdict,
				tone: answer.tone,
				role: "omp-fabric.verdict",
			}),
			...answer.bullets.map((bullet, at) =>
				node("text", {
					propKey: `output:${index}:answer:${at}`,
					spans: [span("• ", "muted"), span(bullet)],
					role: "omp-fabric.answer",
				}),
			),
		],
		answer.bullets.length + 1,
	);
}

/** A result whose lines are structured — a grep's file groups, a find's paths — drawn as a tree. */
function treeOf(audit: FabricAudit, text: string, index: number): UiNode | undefined {
	const label = callLabel(audit).toLowerCase();
	// A path in the output is a file the reader can open, so every row that names
	// one carries the link Tern opens it with.
	const link = (path: string) => fileHref(path);
	if (label === "grep") return grepTree(text, `output:${index}:grep`, link);
	if (label === "find" || label === "ls") return pathTree(text, `output:${index}:paths`, link);
	return undefined;
}

/** A fold's body clamp while collapsed: Tern's `auto` preview is 10 lines. */
const PREVIEW_LINES = 10;

/**
 * A fold of one block. A long body gets a bare card with a 10-line preview, so
 * a collapsed fold still shows its head; a short one stays a plain section,
 * where the preview would repeat the whole body.
 */
function disclosure(
	propKey: string,
	head: Span[],
	role: string,
	children: UiNode[],
	lines: number,
	hovercard?: { k: string; p: Record<string, unknown> },
): UiNode {
	const long = lines > PREVIEW_LINES;
	return node(long ? ("card" as const) : ("section" as const), {
		propKey,
		head,
		role,
		collapsible: true,
		collapsed: true,
		...(long ? { preview: "auto" as const, variant: "bare" as const } : {}),
		...(hovercard === undefined ? {} : { hovercard }),
	}, children);
}

/**
 * One call's output in its own fold: the head names it and how many lines it
 * holds, and opening that fold shows it whole. A block inside a tool body cannot
 * clamp and unfold independently -- its preview button opens the enclosing
 * disclosure -- so each block is a disclosure of its own.
 */
function outputNode(audit: FabricAudit, index: number, fold: boolean): UiNode | undefined {
	const result = audit.result;
	if (result === undefined || result === null) {
		return audit.fromTrace === true ? muted("result not retained after reload") : undefined;
	}
	// fabric caps what it keeps per audit; when the cap hit, say so instead of
	// pasting a slice of JSON into the fold.
	if (isRecord(result) && result.fabricTruncated === true) {
		const size =
			typeof result.originalChars === "number"
				? result.originalChars + " chars"
				: typeof result.originalBytes === "number"
					? result.originalBytes + " bytes"
					: "too large";
		return muted("result truncated by fabric (" + size + ")");
	}
	// A judgment answers with a verdict, not with the JSON envelope it arrived in.
	const judgment = audit.provider?.toLowerCase() === "judgment" ? judgmentOutput(audit, index) : undefined;
	if (judgment !== undefined) return judgment;
	// An edit answers with a diff: Tern draws that as a diff, not as a block of text.
	// When fabric capped that answer only a prefix survives, and a prefix reads as the
	// whole change; the call line names the file and the block stays away.
	const diff = editDiff(result);
	if (diff === undefined && cappedDetails(result)) return undefined;
	const value = resultValue(result);
	const text = diff === undefined ? value.text : undefined;
	const json = diff === undefined ? value.value : undefined;
	if (diff === undefined && text === undefined && json === undefined) return muted("result not shown");
	const flat = text?.trim();
	// "(no output)" is the tool saying it printed nothing: not a block worth folding.
	if (flat === "" || flat === NO_OUTPUT) return undefined;
	// A tool whose result a person never reads (a file's text) says so on its line.
	if (!fold) return undefined;
	const lines =
		diff !== undefined
			? diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
			: json !== undefined
				? jsonCount(json)
				: (text ?? "").split("\n").length;
	const height = json !== undefined ? jsonHeight(json) : lines;
	// A grep's matches and a find's paths have a shape the text already carries:
	// the tree is that shape, and the reader stops parsing lines by eye.
	const tree = diff === undefined && json === undefined && text !== undefined ? treeOf(audit, text, index) : undefined;
	const child =
		tree ??
		(json !== undefined
			? node("json", { propKey: `output:${index}:json`, value: json, open: 1, role: "omp-fabric.output-json" })
			: diff !== undefined
				? node("diff", {
						propKey: `output:${index}:diff`,
						hunks: diff.hunks,
						path: diff.path,
						mode: "auto",
						role: "omp-fabric.output-diff",
					})
				: node("ansi", { propKey: `output:${index}:text`, text: text ?? "", role: "omp-fabric.output-text" }));
	return disclosure(
		`output:${index}`,
		[
			// Named for its call: a column of bare "output" rows says nothing about
			// which call each one belongs to.
			span(callLabel(audit) + " output", "muted"),
			span(" · " + countLabel(lines, json === undefined ? "line" : "item"), "muted"),
		],
		"omp-fabric.output",
		[child],
		height,
		text === undefined ? undefined : { k: "ansi", p: { text: cut(text, HOVER_CHARS) } },
	);
}

/** What a tool prints when it changed nothing: a fold would only hold that line. */
const NO_OUTPUT = "(no output)";

/**
 * How one tool's result is shown. `fold: false` means the output is data a person
 * does not read back in a transcript (a file's own text), so the call line carries
 * the fact instead and no fold is drawn.
 */
type ToolDisplay = {
	fold: boolean;
	/** A short fact for the call line, from the result as text. */
	fact?: (text: string) => string | undefined;
};

const countTextLines = (text: string): string => countLabel(text.trim().split("\n").length, "line");

/** omp core tools, whose results differ enough to deserve their own line. */
const TOOL_DISPLAY: Record<string, ToolDisplay> = {
	read: { fold: false, fact: countTextLines },
	write: {
		fold: false,
		fact: (text) => {
			const bytes = /(\d+)\s+bytes/.exec(text);
			return bytes === null ? undefined : bytes[1] + " bytes";
		},
	},
};

/** A bash call's whole command, for the code block that replaces the one-line label. */
function bashCommand(audit: FabricAudit): string | undefined {
	if (callLabel(audit) !== "bash") return undefined;
	const command = audit.args?.command;
	return typeof command === "string" && command.trim() !== "" ? command : undefined;
}

/**
 * The command as a fenced block, so Tern draws what a fence always gets: the
 * language head with its Copy button, the highlighter, the code background. The
 * fence outruns any backtick run inside the command, so nothing closes it early.
 */
function fencedCommand(command: string): string {
	const runs = command.match(/`+/g) ?? [];
	const longest = runs.reduce((most, run) => Math.max(most, run.length), 0);
	const fence = "`".repeat(Math.max(3, longest + 1));
	return fence + "bash\n" + command.replace(/\n+$/, "") + "\n" + fence;
}

/** The child agent a spawn-like call started, as fabric reports it back. */
type SpawnedAgent = {
	name: string;
	agent?: string;
	model?: string;
	thinking?: string;
	brief: string;
	status: "pending" | "running" | "done" | "failed" | "aborted";
};

/** Tern's model dot takes theme tokens, not Fabric's effort levels. */
function thinkingTone(value: unknown): string | undefined {
	const level = nonEmpty(value);
	return level !== undefined && /^(off|minimal|low|medium|high|xhigh|max)$/.test(level)
		? `thinking${level[0]!.toUpperCase()}${level.slice(1)}`
		: undefined;
}

/** The prefix omp's own agent row strips before it summarizes a brief. */
const ASSIGNMENT_PREFIX = /^\s*Complete assignment thoroughly:\s*/i;

/** The agents provider's calls that start a child: they take a `task`, nothing else does. */
const SPAWN_TOOLS = new Set(["spawn", "run", "handoff"]);

/** Fabric's own run states, in the words an agent row shows. */
const AGENT_STATUS: Record<string, SpawnedAgent["status"]> = {
	queued: "pending",
	in_flight: "running",
	running: "running",
	completed: "done",
	failed: "failed",
	stopped: "aborted",
	cancelled: "aborted",
	timed_out: "aborted",
};

/**
 * The child an `agents.spawn`/`run`/`handoff` call started. The call takes one
 * `task`, so there is one agent, and the result is its handle: that names it,
 * says which runner and model it went to, and carries its run state. The brief
 * is fabric's own preview of the task -- the first 2000 characters.
 */
function spawnedAgent(audit: FabricAudit): SpawnedAgent | undefined {
	if (audit.provider?.toLowerCase() !== "agents") return undefined;
	const tool = toolLeaf(audit);
	if (!SPAWN_TOOLS.has(tool)) return undefined;
	const args = audit.args ?? {};
	const handle = isRecord(audit.result) ? audit.result : undefined;
	const brief = typeof args.task === "string" ? args.task.replace(/\r\n?/g, "\n").replace(/\n+$/, "") : "";
	const name =
		nonEmpty(args.name) ?? nonEmpty(handle?.name) ?? cut(firstLine(brief.replace(ASSIGNMENT_PREFIX, "")), 48);
	if (name === undefined && brief === "") return undefined;
	const agent = nonEmpty(handle?.runner) ?? nonEmpty(args.runner);
	const model = nonEmpty(handle?.model) ?? nonEmpty(args.model);
	const reported = AGENT_STATUS[String(handle?.status ?? "").toLowerCase()];
	return {
		name: name ?? "agent",
		...(agent === undefined ? {} : { agent }),
		...(model === undefined ? {} : { model }),
		thinking: thinkingTone(handle?.thinking ?? args.thinking),
		brief,
		status: reported ?? (audit.success === false ? "failed" : tool === "spawn" ? "pending" : "done"),
	};
}

/** What the call spawned, as its line names it: the one agent. */
function spawnLabel(audit: FabricAudit): string | undefined {
	return spawnedAgent(audit)?.name;
}

/** The agents calls whose answer is one agent, and the ones that answer with a list. */
const AGENT_ONE_TOOLS = new Set([
	"status",
	"actorStatus",
	"wait",
	"ask",
	"tell",
	"create",
	"remove",
	"stop",
	"cleanup",
]);
const AGENT_LIST_TOOLS = new Set(["actors", "list", "models", "peers"]);

/** The provider tool a call names, without the provider prefix: `status` from `agents.status`. */
function toolLeaf(audit: FabricAudit): string {
	return callLabel(audit).split(".").pop()?.toLowerCase() ?? "";
}

/** The agent an agents call reports on: a status handle, not a spawn. */
function reportedAgent(audit: FabricAudit): SpawnedAgent | undefined {
	if (audit.provider?.toLowerCase() !== "agents" || !AGENT_ONE_TOOLS.has(toolLeaf(audit))) return undefined;
	const handle = audit.result;
	if (!isRecord(handle)) return undefined;
	const name = nonEmpty(handle.name) ?? nonEmpty(handle.actorName) ?? shortId(handle.id);
	if (name === undefined) return undefined;
	const agent = nonEmpty(handle.runner);
	const model = nonEmpty(handle.model);
	const reported = AGENT_STATUS[String(handle.status ?? "").toLowerCase()];
	const text = typeof handle.text === "string" && handle.text.trim() !== "" ? handle.text : "";
	const brief = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
	return {
		name,
		...(agent === undefined ? {} : { agent }),
		...(model === undefined ? {} : { model }),
		thinking: thinkingTone(handle.thinking),
		brief,
		status: reported ?? (audit.success === false ? "failed" : "done"),
	};
}

/** The agents an agents call listed: one row each, named the way its own handle names it. */
function agentListNode(audit: FabricAudit, index: number): UiNode | undefined {
	if (audit.provider?.toLowerCase() !== "agents" || !AGENT_LIST_TOOLS.has(toolLeaf(audit))) return undefined;
	if (!Array.isArray(audit.result)) return undefined;
	const rows = audit.result.filter(isRecord);
	if (rows.length === 0) return undefined;
	return node(
		"list",
		{ propKey: `call:${index}:agents`, role: "omp-fabric.agents" },
		rows.map((row, at) => {
			const status = AGENT_STATUS[String(row.status ?? "").toLowerCase()] ?? "done";
			const model = nonEmpty(row.model);
			return node("item", {
				propKey: `call:${index}:agents:${at}`,
				label: nonEmpty(row.name) ?? shortId(row.id) ?? "agent",
				detail: model === undefined ? status : status + " · " + model,
			});
		}),
	);
}

/** The mesh calls that answer with a list of members. */
const MESH_LIST_TOOLS = new Set(["members"]);

/**
 * The members a `mesh.members` call listed: one row each, named by the label omp
 * gives the session (TOF-49) or by its own name. A member is a session on the mesh
 * -- a root or an agent -- so its kind, run state and model are the facts that say
 * what it is. The raw record is a lump of JSON nobody reads.
 */
function meshMembersNode(audit: FabricAudit, index: number): UiNode | undefined {
	if (audit.provider?.toLowerCase() !== "mesh" || !MESH_LIST_TOOLS.has(toolLeaf(audit))) return undefined;
	if (!Array.isArray(audit.result)) return undefined;
	const rows = audit.result.filter(isRecord);
	if (rows.length === 0) return undefined;
	return node(
		"list",
		{ propKey: `call:${index}:mesh-members`, role: "omp-fabric.mesh-members" },
		rows.map((row, at) => {
			const detail = [
				nonEmpty(row.kind),
				nonEmpty(row.status),
				nonEmpty(row.model),
				row.stale === true ? "stale" : undefined,
			]
				.filter(Boolean)
				.join(" · ");
			return node("item", {
				propKey: `call:${index}:mesh-members:${at}`,
				label: nonEmpty(row.label) ?? nonEmpty(row.name) ?? shortId(row.id) ?? "member",
				...(detail === "" ? {} : { detail }),
			});
		}),
	);
}

/**
 * The spawned agent: the row names it and says which runner and model it went
 * to, and the fold under it holds the whole brief as the model wrote it, drawn
 * as markdown the way omp's own agent card draws an assignment. A brief is long,
 * so the row starts folded.
 */
function agentNode(spawn: SpawnedAgent, call: number): UiNode {
	const summary = firstLine(spawn.brief.replace(ASSIGNMENT_PREFIX, ""));
	const children: UiNode[] =
		spawn.brief === ""
			? []
			: [node("md", { propKey: `call:${call}:agent:brief`, text: spawn.brief, role: "omp-fabric.assignment" })];
	return node(
		"agent",
		{
			propKey: `call:${call}:agent`,
			name: spawn.name,
			...(spawn.agent === undefined ? {} : { agent: spawn.agent }),
			...(spawn.model === undefined ? {} : { model: spawn.model }),
			thinking: spawn.thinking,
			...(summary === "" ? {} : { task: cut(summary, DETAIL_CHARS) }),
			status: spawn.status,
			collapsible: children.length > 0,
			collapsed: true,
			role: "omp-fabric.agent",
		},
		children,
	);
}

/** fabric caps a write's previewed content at this many characters. */
const WRITE_PREVIEW_CHARS = 16_000;

/**
 * The content a write call is about to write, while the call still runs: fabric
 * previews it from the arguments, so the card shows the change before it lands.
 * The preview is a prefix of the file, and says so when fabric cut it.
 */
function writePreview(audit: FabricAudit, index: number): UiNode | undefined {
	if (coreToolName(audit) !== "write" || audit.result !== undefined) return undefined;
	const content = audit.args?.content;
	if (typeof content !== "string" || content === "") return undefined;
	const path = typeof audit.args?.path === "string" ? audit.args.path : undefined;
	const head: Span[] = [
		span("preview", "muted"),
		span(" · " + countLabel(content.split("\n").length, "line"), "muted"),
	];
	if (content.length >= WRITE_PREVIEW_CHARS) {
		head.push(span(" · first " + WRITE_PREVIEW_CHARS + " chars", "warning"));
	}
	return node(
		"section",
		{
			propKey: `call:${index}:preview`,
			head,
			role: "omp-fabric.preview",
			collapsible: true,
			collapsed: true,
		},
		[
			node("code", {
				propKey: `call:${index}:preview-code`,
				text: content.replace(/\n+$/, ""),
				...(path === undefined ? {} : { path }),
			}),
		],
	);
}

/** The fact a call's own rule puts on its line, for a result that has one. */
function headFact(display: ToolDisplay, result: unknown): string | undefined {
	const factOf = display.fact;
	if (factOf === undefined) return undefined;
	const text = resultText(result)?.trim();
	if (text === undefined || text === "" || text === NO_OUTPUT) return undefined;
	return factOf(text);
}

/**
 * One call: its line, then its output in a fold of its own. Every call that
 * returned something gets that fold — it is one row while folded, so there is
 * nothing to spare by hiding it, and a gap in the column only makes the reader
 * wonder what went missing. A call that printed nothing says so on its line
 * instead, where the eye already is.
 */
function callBlock(audit: FabricAudit, index: number): UiNode[] {
	const display = TOOL_DISPLAY[callLabel(audit).toLowerCase()] ?? { fold: true };
	// A call a structured block already represents (a spawn, an agents handle or
	// list, mesh members) is not also drawn as a fold of its JSON.
	const spawn = spawnedAgent(audit);
	const reported = reportedAgent(audit);
	const listed = agentListNode(audit, index);
	const members = meshMembersNode(audit, index);
	const structured = spawn !== undefined || reported !== undefined || listed !== undefined || members !== undefined;
	const body = structured ? undefined : outputNode(audit, index, display.fold);
	// A write still running shows what it is about to write, from the arguments.
	const preview = writePreview(audit, index);
	const head = callHead(audit);
	// A capped details was not "no output": it was output nobody can vouch for, and
	// a structured block or a running write is shown by its own node, not by that
	// marker.
	if (body === undefined && preview === undefined && !structured && !cappedDetails(audit.result)) {
		const fact = headFact(display, audit.result);
		head.push(span(" ", "muted"), span(fact ?? NO_OUTPUT, fact === undefined ? "warning strong" : "muted"));
	}
	const command = bashCommand(audit);
	const nodes = [
		node("text", {
			propKey: `call:${index}:${audit.ref}`,
			spans: head,
			role: "omp-fabric.call",
			hovercard:
				command === undefined
					? undefined
					: { k: "code", p: { text: cut(command, HOVER_CHARS), lang: "bash", wrap: true } },
		}),
	];
	// The command itself, whole and highlighted: a shell line cut into a tool
	// label is unreadable the moment it has a pipe or a redirect in it.
	if (command !== undefined) {
		nodes.push(
			node("row", { propKey: `call:${index}:command` }, [
				// Two cells in, so the block sits under the label instead of running
				// out past it to the left edge.
				node("text", { propKey: `call:${index}:indent`, spans: [span("  ")], min: { w: "2ch" }, shrink: 0 }),
				// A fence, not a bare code node: Tern gives a fence the language head,
				// its Copy button and the code background; the sheet below rings it and
				// wraps its lines.
				node("md", {
					propKey: `call:${index}:command-text`,
					text: fencedCommand(command),
					role: "omp-fabric.command",
					grow: 1,
					basis: 0,
				}),
			]),
		);
	}
	if (preview !== undefined) nodes.push(preview);
	// What the model asked the agent for: one row, whose own fold holds the brief.
	if (spawn !== undefined) nodes.push(agentNode(spawn, index));
	// An agents call that did not start a child still reports on one, or lists them.
	if (reported !== undefined) nodes.push(agentNode(reported, index));
	if (listed !== undefined) nodes.push(listed);
	if (members !== undefined) nodes.push(members);
	if (body !== undefined) nodes.push(body);
	if (audit.resultTruncated === true) nodes.push(muted("truncated"));
	if (audit.success === false && audit.error) {
		nodes.push(text([span(cut(firstLine(audit.error) || audit.error, 300), "error")]));
	}
	return nodes;
}

/** Before anything has returned: the deadline it runs under, or nothing. */
function pendingFacts(args: FabricExecArgs | undefined): Span[][] {
	const timeout = formatDuration(args?.timeoutMs);
	return timeout === undefined ? [] : [[span("timeout " + timeout, "muted")]];
}

/** The call outcome, or its timeout while it runs. */
function statusFacts(failed: boolean, options: DescribeOptions, args: FabricExecArgs | undefined): Span[][] {
	if (options.isPartial === true) return pendingFacts(args);
	const spans = [failed ? span("✗ Failed", "error") : span("✓ Done", "success")];
	const elapsed = formatDuration(options.elapsedMs);
	if (elapsed !== undefined) spans.push(span(" · " + elapsed, "muted"));
	return [spans];
}

/** A click on the code copies it (Tern's own copy action); a phone long-press offers the same. */
const COPY_ACTION = { click: "copy", menu: ["copy"], hold: ["copy"] } as const;

/**
 * The program in its own fold: the head counts its lines, opening it shows the
 * whole program, and a click on the code copies it.
 */
function programBlock(program: string): UiNode {
	const lines = program.split("\n").length;
	return disclosure(
		"program",
		[span("program", "muted"), span(" · " + countLabel(lines, "line"), "muted")],
		"omp-fabric.program",
		[
			node("code", {
				propKey: "program-code",
				text: program,
				lang: "typescript",
				overview: lines > 20 ? true : undefined,
				actions: COPY_ACTION,
				title: "Click the code to copy the program",
			}),
		],
		lines,
		{ k: "code", p: { text: cut(program, HOVER_CHARS), lang: "typescript", wrap: true } },
	);
}

/** The phases, then one block per audited call. */
function callBlocks(audits: FabricAudit[], phases: string[], options: DescribeOptions): UiNode[] {
	const nodes: UiNode[] = phases.length > 0 ? [phaseRow(phases)] : [];
	const limit = options.expanded === true ? AUDITS_EXPANDED : AUDITS_COLLAPSED;
	const shown = audits.slice(0, limit);
	for (let index = 0; index < shown.length; index += 1) {
		const audit = shown[index];
		if (audit !== undefined) nodes.push(...callBlock(audit, index));
	}
	if (audits.length > shown.length) {
		nodes.push(muted("… " + countLabel(audits.length - shown.length, "call") + " more"));
	}
	return nodes;
}

function phaseRow(phases: string[]): UiNode {
	return node(
		"row",
		{ propKey: "phases", gap: "xs", role: "omp-fabric.phase" },
		phases.map((phase) => node("badge", { text: phase })),
	);
}

/** The host owns the header. Keep Fabric's facts on one body row. */
function summaryRow(program: string, name: string | undefined, facts: Span[][]): UiNode | undefined {
	const spans: Span[] = [];
	if (name !== undefined) spans.push(span(name, "strong"));
	if (program !== "") {
		if (spans.length > 0) spans.push(span(" · ", "muted"));
		spans.push(span("TypeScript · " + countLabel(program.split("\n").length, "line"), "muted"));
	}
	for (const fact of facts) {
		if (spans.length > 0) spans.push(span(" · ", "muted"));
		spans.push(...fact);
	}
	return spans.length === 0 ? undefined : node("text", { propKey: "summary", spans, role: "omp-fabric.summary" });
}

/** The call, before any result exists. */
export function describeFabricCall(args: FabricExecArgs | undefined, options: DescribeOptions): UiNode[] {
	const program = programText(args);
	const display = runDisplay(args?.display);
	const summary = summaryRow(program, display.name, pendingFacts(args));
	const body: UiNode[] = summary === undefined ? [] : [summary];
	if (display.description !== undefined) body.push(text([span(display.description, "muted")]));
	if (program !== "") {
		body.push(programBlock(program));
	} else if (options.argsComplete === false) {
		body.push(muted("composing…"));
	}
	return body;
}

function readAudit(value: unknown): FabricAudit | undefined {
	if (!isRecord(value) || typeof value.ref !== "string") return undefined;
	return {
		ref: value.ref,
		...(typeof value.tool === "string" ? { tool: value.tool } : {}),
		...(typeof value.provider === "string" ? { provider: value.provider } : {}),
		...(typeof value.success === "boolean" ? { success: value.success } : {}),
		...(typeof value.error === "string" ? { error: value.error } : {}),
		...(isRecord(value.args) ? { args: value.args } : {}),
		...(value.result !== undefined ? { result: value.result } : {}),
		...(typeof value.resultTruncated === "boolean" ? { resultTruncated: value.resultTruncated } : {}),
		...(value.fromTrace === true ? { fromTrace: true } : {}),
		...(typeof value.startedAt === "number" ? { startedAt: value.startedAt } : {}),
		...(typeof value.endedAt === "number" ? { endedAt: value.endedAt } : {}),
	};
}

/** A durable-trace operation, when the details carry no rich audits. */
function readTraceOperation(value: unknown): FabricAudit | undefined {
	if (!isRecord(value) || typeof value.ref !== "string") return undefined;
	const traceArgs = isRecord(value.args) && Object.keys(value.args).length > 0 ? { args: value.args } : {};
	return {
		ref: value.ref,
		fromTrace: true,
		...(typeof value.action === "string" ? { tool: value.action } : {}),
		...(typeof value.provider === "string" ? { provider: value.provider } : {}),
		success: value.outcome === "succeeded",
		...(typeof value.error === "string" ? { error: value.error } : {}),
		...traceArgs,
		...(value.result !== undefined ? { result: value.result } : {}),
		...(value.resultTruncated === true ? { resultTruncated: true } : {}),
	};
}

/** `readFabricExecutionRenderDetails`: rich audits win, the durable trace is the fallback. */
function readDetails(value: unknown): FabricDetails {
	if (!isRecord(value)) return { audits: [], phases: [] };
	const trace = isRecord(value.trace) ? value.trace : undefined;
	const strings = (input: unknown): string[] | undefined =>
		Array.isArray(input) ? input.filter((entry): entry is string => typeof entry === "string") : undefined;
	const audits = Array.isArray(value.audits)
		? value.audits.map(readAudit).filter((audit): audit is FabricAudit => audit !== undefined)
		: undefined;
	const operations = Array.isArray(trace?.operations)
		? trace.operations.map(readTraceOperation).filter((audit): audit is FabricAudit => audit !== undefined)
		: undefined;
	const outcome = typeof trace?.outcome === "string" ? trace.outcome : undefined;
	const error =
		typeof value.error === "string" ? value.error : typeof trace?.error === "string" ? trace.error : undefined;
	const success =
		typeof value.success === "boolean" ? value.success : outcome === undefined ? undefined : outcome === "succeeded";
	const counts = isRecord(trace?.counts) ? trace.counts : undefined;
	const droppedOperations = typeof counts?.droppedOperations === "number" ? counts.droppedOperations : undefined;
	return {
		...(success !== undefined ? { success } : {}),
		...(error !== undefined ? { error } : {}),
		...(typeof value.progress === "string" ? { progress: value.progress } : {}),
		phases: strings(value.phases) ?? strings(trace?.phases) ?? [],
		audits: audits ?? operations ?? [],
		...(droppedOperations !== undefined ? { droppedOperations } : {}),
	};
}

/** The program's own return text: `content` as a string, or its text parts joined. */
function contentText(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts = content
		.map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
		.filter((part) => part !== "");
	return parts.length === 0 ? undefined : parts.join("\n");
}

/** Lines up to the last non-blank one: how omp counts what a program returned. */
function trimmedLineCount(value: string): number {
	const lines = value.split("\n");
	let end = lines.length;
	while (end > 0 && (lines[end - 1] ?? "").trim() === "") end -= 1;
	return end;
}

/**
 * A nested read hands the program a whole file, but the program decides what the
 * model sees: when it returns fewer lines than it read, the card says how many.
 */
function modelReadHint(content: string | undefined, audits: FabricAudit[]): string | undefined {
	if (content === undefined) return undefined;
	const modelLines = trimmedLineCount(content);
	let readLines = 0;
	let sawRead = false;
	for (const audit of audits) {
		if (coreToolName(audit) !== "read") continue;
		const body = resultText(audit.result);
		if (typeof body !== "string") continue;
		sawRead = true;
		readLines += trimmedLineCount(body);
	}
	return sawRead && modelLines < readLines ? `→ ${modelLines} of ${readLines} lines to model` : undefined;
}

/** The settled (or streaming) result: the program, phases and audited calls. */
export function describeFabricResult(
	result: { content?: unknown; details?: unknown; isError?: boolean },
	options: DescribeOptions,
	args?: FabricExecArgs,
): UiNode[] {
	const details = readDetails(result?.details);
	const program = programText(args);
	const display = runDisplay(args?.display);
	const audits = details.audits ?? [];
	const phases = details.phases ?? [];
	const failed = result?.isError === true || details.success === false;
	const failedCalls = audits.filter((audit) => audit.success === false).length;

	const facts: Span[][] = [];
	if (audits.length > 0) facts.push([span(countLabel(audits.length, "call"), "strong")]);
	if (failedCalls > 0) facts.push([span(failedCalls + " failed", "error")]);
	if (phases.length > 0) facts.push([span(countLabel(phases.length, "phase"), "muted")]);
	facts.push(...statusFacts(failed, options, args));

	const summary = summaryRow(program, display.name, facts);
	const body: UiNode[] = summary === undefined ? [] : [summary];
	if (program !== "") body.push(programBlock(program));
	body.push(...callBlocks(audits, phases, options));
	if (details.droppedOperations !== undefined && details.droppedOperations > 0) {
		body.push(muted(`… ${countLabel(details.droppedOperations, "call")} dropped by fabric`));
	}
	const hint = modelReadHint(contentText(result?.content), audits);
	if (hint !== undefined) body.push(text([span(hint, "warning")]));
	if (details.error !== undefined) {
		body.push(text([span(cut(firstLine(details.error) || details.error, 300), "error")]));
	} else if (audits.length === 0 && details.progress !== undefined) {
		body.push(muted(details.progress));
	}

	return body;
}
