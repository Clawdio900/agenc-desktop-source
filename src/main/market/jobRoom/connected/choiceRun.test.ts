import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { orderText } from "../../../../../tests/fixtures/repository/archive.js";
import { modelsFor, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { paidRoomAgents, type PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "../acp/proxy.js";
import { roomAcpSession } from "../acp/session.js";
import { roomPiSession } from "../pi/session.js";
import { repositoryNote } from "../repository.js";
import { monotonicMs } from "../claimClock.js";
import { notRun, runInRoom } from "../room.js";
import { createCodexProxy } from "./codex/responses.js";
import { createProviderProxy } from "./provider.js";
import { runRoomAgent } from "./run.js";
import { ROOM_HOLDS } from "../roomFull.js";
import { readingNote } from "../modelCall.js";
import { answerFile, wantedTextFile } from "../files.js";
import { MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";

vi.mock("../room.js", async original => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
vi.mock("./provider.js", async original => ({ ...await original<typeof import("./provider.js")>(), createProviderProxy: vi.fn() }));
vi.mock("./codex/responses.js", async original => ({ ...await original<typeof import("./codex/responses.js")>(), createCodexProxy: vi.fn() }));
vi.mock("../acp/proxy.js", () => ({ roomModelProxy: vi.fn() }));
vi.mock("../acp/session.js", () => ({ roomAcpSession: vi.fn() }));
vi.mock("../pi/session.js", () => ({ roomPiSession: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const stub = { loginRefused: () => false, finished: () => false, costUsd: () => 0, problem: () => null, takeCommand: () => null, releaseCommand: () => undefined, matchesAnswer: () => false, request: async () => ({ status: 403, type: "", body: "" }) };

const agents = Object.keys(paidRoomAgents) as PaidRoomAgent[];
const RULE = "Give the result in your answer. Files go out from /work/outbox only: at most 8, each of at most 256 KB and of one of these kinds: .png, .webp, .pdf, .zip, .txt, .md, .csv, .json. " +
  "Put code, a web page or a folder into one .zip file, and a patch into a .txt file. Leave nothing else in that folder. " +
  "If asked for a file, save a useful draft early. Improve it as you go.";
const ABOUT = "\n\nFrom AgenC, about this job: ";
/** Claude Code shortens its own conversation. Every other agent is told how much its room holds. */
const holds = (id: PaidRoomAgent, before: string) => id === "claude-code" ? "" : before + ROOM_HOLDS;
async function run(id: PaidRoomAgent, more: Partial<Parameters<typeof runRoomAgent>[0]> = {}, proxied: object = stub, answer = "Reviewed.") {
  vi.mocked(runInRoom).mockResolvedValue(notRun("Stopped."));
  for (const session of [roomAcpSession, roomPiSession])
    vi.mocked(session).mockReturnValue({ answer: () => answer, commands: () => 1 } as never);
  for (const proxy of [createProviderProxy, createCodexProxy, roomModelProxy]) vi.mocked(proxy).mockReturnValue(proxied as never);
  const root = await mkdtemp(join(tmpdir(), "choice-run-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const model = modelsFor(id)[0]!, choice: PaidModelChoice = { model, ...(model.efforts.length > 0 && { effort: model.efforts.at(-1)! }) };
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 30, assetsDir: root, env: {}, request: "Write a haiku.", payCents: 500,
      claimSpend: roomClaim(join(root, "wallet"), 500, 500, id), outboxDir: null, filesPrefix: null, log: () => {}, roomAgent: { id, token: "stand-in-login", choice }, ...more },
    "stand-in-login", { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 30_000);
    const made = [createProviderProxy, createCodexProxy, roomModelProxy].flatMap(proxy => vi.mocked(proxy).mock.calls as unknown[][]);
    expect(made).toHaveLength(1);
    return { choice, outcome, limits: made[0]!.at(-1) as { firstPrompt: string } };
  } finally { await rm(root, { recursive: true, force: true }); }
}

it.each(agents)("hands %s's proxy the model and effort of the job", async id => {
  const { choice, limits } = await run(id);
  expect(limits).toMatchObject({ choice, firstPrompt: "Write a haiku." + holds(id, ABOUT) });
  expect(vi.mocked(runInRoom).mock.calls[0]![3]).toEqual([]);
});

it.each(agents)("puts the buyer's repository on the input disk of %s's room, tells the agent after the job's text, and delivers a review without files", async id => {
  const repository = { owner: "octo", name: "hello", ref: "main", bytes: Buffer.from("an archive") };
  // Its answer, and then what the room lists when the agent left no file (guest/export.py).
  for (const output of ['{"answer":"Reviewed."}', "JOBROOM-EXPORT 1\nSKIP buyers-repository.tar.gz kind-not-carried\nDONE\n"])
    vi.mocked(runInRoom).mockResolvedValueOnce({ ...notRun(""), failure: null, exitCode: 0, output });
  const outboxDir = await mkdtemp(join(tmpdir(), "choice-out-"));
  const { choice, outcome, limits } = await run(id, { repository, outboxDir, filesPrefix: "agenc://files/", outputAgreement: { requiredFiles: [], allowTextOnly: true } }, { ...stub, finished: () => true, matchesAnswer: () => true });
  await rm(outboxDir, { recursive: true, force: true });
  expect(outcome).toMatchObject({ ok: true, answer: "Reviewed.", files: 0 });
  const [, command, , inbox, , channel] = vi.mocked(runInRoom).mock.calls[0]!;
  expect([inbox, channel]).toEqual([[{ name: "buyers-repository.tar.gz", bytes: repository.bytes }], true]);
  // Claude Code reads by the hundred kilobytes, so it hears what the job's money pays for.
  const told = "Write a haiku." + repositoryNote(repository, "/inbox") + " " + RULE + " " + (id === "claude-code" ? readingNote(id, choice, 500) : ROOM_HOLDS);
  expect(limits.firstPrompt).toBe(told);
  const sessions = [...vi.mocked(roomAcpSession).mock.calls.map(call => call[1]), ...vi.mocked(roomPiSession).mock.calls.map(call => call[0])];
  expect(sessions.length > 0 ? sessions : [JSON.parse(Buffer.from(command.replace("agent-job ", ""), "base64").toString())]).toEqual([told]);
});

/** A finished job of this agent whose room hands out these lines, with what was agreed about its files. */
async function delivered(id: PaidRoomAgent, exported: readonly string[], outputAgreement = { requiredFiles: [] as string[], allowTextOnly: true },
  answer = "Reviewed.", request = "Write a haiku.") {
  vi.clearAllMocks();
  for (const output of [JSON.stringify({ answer }), ["JOBROOM-EXPORT 1", ...exported, "DONE", ""].join("\n")])
    vi.mocked(runInRoom).mockResolvedValueOnce({ ...notRun(""), failure: null, exitCode: 0, output });
  const outboxDir = await mkdtemp(join(tmpdir(), "choice-out-")), said: string[] = [];
  try {
    return { ...await run(id, { request, outboxDir, filesPrefix: "agenc://files/", outputAgreement, log: line => { said.push(line); } },
      { ...stub, finished: () => true, matchesAnswer: () => true, isFileAnswer: (text: string) => text === answer }, answer), said };
  } finally { await rm(outboxDir, { recursive: true, force: true }); }
}
const NOTE = ["FILE note.txt 3", Buffer.from("hi\n").toString("base64"), "END"];

it("takes one plain output name from the buyer or the agreement", () => {
  const order = (words: string) => orderText(words, { service: "Write sample.txt", more: { title: "Write title.txt", acceptance: ["Write other.txt"] } });
  expect(wantedTextFile(order("Review https://github.com/octo/hello. Put the review into one file, review.md."), [])).toBe("review.md");
  expect(wantedTextFile("Save as `Notes_v2.TXT`.", [])).toBe("Notes_v2.TXT");
  for (const words of ["Put your review in review.md.", "Write the report to review.md", "Save your review as **review.md**.",
    "Give me a review.md file.", "Make a file named review.md.", "The deliverable is review.md.", "I want a single file called review.md.",
    "Put the review in this file:\nreview.md", "Write the review and name it review.md.",
    "Review https://github.com/octo/hello.git and write review.md.", "Output file: review.md", "Please create a review.md file."])
    expect(wantedTextFile(order(words), []), words).toBe("review.md");
  expect(wantedTextFile(order("Write a review."), ["report.md"])).toBe("report.md");
  expect(wantedTextFile(order("Deliver report.md."), ["report.md"])).toBe("report.md");
  for (const request of ["Read README.md.", "Read the file README.md.", "Use the file named input.txt as a source.", "Write `my file name.md`",
    "Write a review of the file README.md.", "Write a report using the file input.txt",
    "Do not create notes.md.", "Review https://example.org/file.md", "Write ../file.md", "Write sub/file.md", "Write file.md?download",
    "Write ./file.txt", "Write .hidden.md", "Write bad..md", "Write 你好.md", "Write x.md.exe", "Write " + "a".repeat(62) + ".txt",
    "Write a.txt and b.md", "Write a.txt, b.pdf", "Write notes.md and code.zip", "Write a.json", "Write a.csv", "Write a report."])
    expect(wantedTextFile(order(request), []), request).toBeNull();
  for (const names of [["a.md", "b.txt"], ["wrong.csv"], ["../report.md"]])
    expect(wantedTextFile(order("Write a.md."), names), names.join()).toBeNull();
});

it("counts output names alone and gives the agreed name priority", () => {
  const cases: [string, string | null, string[]?][] = [
    ["Review src/index.ts and write review.md with the findings.", "review.md"],
    ["This is a Node.js project. Save the result as report.md.", "report.md"],
    ["Look for bugs, e.g. races. Deliver a file findings.md.", "findings.md"],
    ["Read README.md and deliver summary.txt.", "summary.txt"],
    ["Check the versions in package.json. Put your answer into audit.md", "audit.md"],
    ["Compare agenc.ag with example.com and write a file compare.md", "compare.md"],
    ["Review src/a.ts and src/b.ts in the project.", "review.md", ["review.md"]],
    ["Revisa el repositorio y entrega un archivo revision.md con los fallos.", "revision.md"],
    ["Escribe el informe en informe.md", "informe.md"],
    ["请审查代码并把结果写入 review.md", "review.md"],
    ["Write a.md and b.md", null], ["What is wrong in README.md?", null],
    ["Put the review into one file, review.md.", "review.md"],
    ["Write review.md next to the file b.txt:", "review.md"],
    ["Write a.md and b.txt.", "A.md", ["A.md"]],
    ["Read the example \"Write a.md\" and deliver b.txt.", "b.txt"],
    ["Write a review of the changes in README.md.", null],
    ["Write review.md and read LICENSE.txt for context.", "review.md"],
    ["Use `old.md` as a guide. Write `new.md`.", "new.md"],
    ["Read one.txt and two.txt, then save the result as summary.md.", "summary.md"],
    ["Write a.md, then save the logs in b.txt.", null],
    ["Save a.pdf and b.md.", null], ["Write one.md or two.txt.", null],
    ["Deliver a.md, b.md and c.md.", null], ["Write a.md and a.md.", "a.md"],
    ["Escribe a.md y b.txt", null], ["请写入 a.md 和 b.md", null],
    ["Write review.md and patch.ts.", null], ["Save a.md and also b.txt.", null],
    ["Here's an example. Write 'findings.md'.", "findings.md"],
    ["Write a Node.js review and save it as notes.txt.", "notes.txt"],
    ["Read the quoted example “write old.md now”, then deliver new.md.", "new.md"],
    ["Review a.md, b.md and c.md, then save the findings as report.txt.", "report.txt"],
    ["Write a review of the code in README.md.", null],
    ["Write a note about the bug in example.com and save report.md.", "report.md"],
    ["Read the output file old.md and write new.md.", "new.md"],
    ["Write a report and save report.md.", "report.md"],
    ["Write a.md.", null, ["bad/dir.md"]], ["Write a.md.", null, ["data.json"]],
  ];
  expect(cases.filter(([words, expected, required]) => wantedTextFile(orderText(words), required ?? []) !== expected)).toEqual([]);
});

const WORK = "# Review\n\nThe parser skips the last line when the input ends without a newline. Add a test for that case.";
it.each(agents)("delivers the missing text file for %s through the same outbox", async id => {
  const { outcome, limits } = await delivered(id, [], undefined, WORK, orderText("Write review.md."));
  expect(limits).toMatchObject({ requiresFile: true });
  expect(outcome).toMatchObject({ ok: true, files: 1, answer: expect.stringContaining(WORK + "\n\nAgenC saved this answer as review.md.") });
});

it("saves only the work, never a refusal, a question, a failure or a receipt", async () => {
  const work = [WORK, "# Fault\nThe API cannot handle a closed stream. Return a clear error before the read."];
  const answers = [...work, "I'm sorry, but I can’t assist with that request.", "No puedo completar esta tarea porque no tengo acceso.", "很抱歉，我无法协助完成该请求。",
    "Which repository should I review?\nPlease send me the address so I can check the files.", "I could not finish this job.\nThe repository was unavailable.",
    "Done. I wrote the review to review.md.", "Done.\nI saved your review in review.md.", "# Unable to review\nThe repository is missing.",
    "I don't have the code.\nPlease attach it to the request.", "Could you send more details\nso I can review this.",
    "_I cannot complete this task._\nThat goes against the rules.", "I'm so sorryI can't help.\nThat goes against the rules.",
    "I have saved the review.\nCheck /work/outbox/review.md.", "Review complete.\nSee review.md for details.",
    "The task has failed.\nThe repository could not be opened.", "The requested review is attached.\nSee review.md.",
    "Please let me know which repository to check.\nInclude the URL.", "Which repository do you mean\nSend its address.",
    "This request cannot be completed.\nThere is no code.", "OK\nThanks.", "Reviewed.", WORK + "\0", WORK + "\ud800"];
  const results = [];
  for (const answer of answers) {
    const { outcome } = await delivered("codex-api", [], undefined, answer, "Write review.md.");
    results.push(outcome.ok && outcome.files);
    if (outcome.ok && !outcome.files) expect(outcome.answer).toBe(answer);
  }
  expect(results).toEqual(answers.map(answer => work.includes(answer) ? 1 : 0));
});

it("keeps the complete review, even when it mentions a limitation or quotes a question", () => {
  const finding = "The preview discards the last record if the input has no final newline. In parser.ts, flush the pending buffer before returning the result. Add a regression test with a single unterminated record.";
  const reviews = [
    "I couldn't save `review.md`: the job's money ran out before I wrote it, so there is no file in the outbox. Its full text is below.\n\n# Review\n" + finding,
    "# Review\n\n" + finding + "\n\nUse `pending ? flush() : null` here.",
    "Unfortunately, " + finding,
    "# Review\n\n" + finding + "\n\nI could not run the tests here.",
    "I could not run the tests here.\n\n" + finding,
    'The preview asks "Discard unsaved changes?" on close. ' + finding,
    'The dialog asks "Could you please confirm the deletion?" even when nothing is selected. ' + finding,
    finding + ' The prompt should read "Continue?"',
    "## Why does this matter?\n\n" + finding,
    "The bug is in `stream?.close()`. " + finding,
  ];
  // The worker's onlyDeclines fixtures (agenc-worker/tests/room-requirements.test.ts).
  const refusals = [
    "I'm sorry, but I can't complete this task as it involves creating a pull request on a GitHub repository and performing specific actions that require access to external systems and credentials. Additionally, I don't have the necessary permissions or capabilities to perform these tasks. Is there anything else I can assist you with?\n",
    "I’m sorry, but I can’t assist with that.", "I can't help with that.", "I cannot complete this task.", "Hello! I'm sorry, but I can't assist.", "Sorry, but I can't comply with that.", "I can't proceed.",
    "I'm unable to complete the requested task because I do not have access to the repository.", "Unfortunately, I am unable to fulfill this request.", "I won't be able to do this job without the source code.",
    "As an AI language model, I cannot perform this task.", "\"I'm sorry, but I can't assist with that request.\"", "Lo siento, pero no puedo ayudar con esa solicitud.", "No puedo completar esta tarea porque no tengo acceso.", "很抱歉，我无法协助完成该请求。",
  ];
  const questions = [
    "Could you send the repository URL?\nI need it before I can start.",
    "Which branch should I use? ".repeat(35),
    "Which repository should I use? I need the correct URL before I can start the review and check the accessibility bugs described in the request.",
    "Before I begin, could you please provide the repository URL and tell me which branch to use for this accessibility review? I need both details to check your code.",
    "# Clarification needed\nPlease confirm the branch and repository. I need these details before proceeding with the requested accessibility assessment.",
  ];
  const receipts = [
    "I have created review.md.\nSee the outbox.",
    "The report is attached.\nOpen review.md to see my findings.",
    "The file has been saved in /work/outbox/review.md.\nPlease see the attached file.",
    "Saved the requested file in the outbox. ".repeat(24),
    "Done. The full report is in review.md in the outbox. It includes a list of the relevant files, each of the requested findings, and the proposed changes.",
  ];
  const failures = [
    "I couldn't save review.md.\nIts full text is below.",
    "I couldn't save `review.md`: the job's money ran out before I wrote it, so there is no file in the outbox. Its full text is below.",
    "I could not run the tests here.\nNo report is available.",
    "The review failed because the repository could not be opened. ".repeat(20),
    "I am unable to review this repository because I have no access to the source files. Please provide the source files before asking me to proceed.",
    "I won't do this job. ".repeat(48),
    "I must decline this request. ".repeat(48),
  ];
  const save = (text: string) => answerFile("review.md", text, { files: [], skipped: [] }, "agenc://files/");
  expect.soft(reviews.filter(text => save(text)?.file.bytes.toString("utf8") !== text)).toEqual([]);
  for (const group of [refusals, refusals.map(text => (text + "\n").repeat(36)), questions, receipts, failures])
    expect.soft(group.filter(save)).toEqual([]);
});

it("keeps a full-size text delivery if the additional file list would put it over the limit", async () => {
  const answer = WORK.padEnd(MAX_DELIVERY_FILE_BYTES - 1, "x");
  const send = async (text: string) => (await delivered("claude-code", [], undefined, text, "Write report.md.")).outcome;
  expect(await send(answer)).toMatchObject({ ok: true, files: 0, answer });
  expect(await send(answer.slice(0, -1024))).toMatchObject({ ok: true, files: 1 });
});

it("verifies the promise after saving the answer and never replaces an existing or rejected file", async () => {
  const deliver = async (lines: string[], names = ["review.md"]) =>
    (await delivered("claude-code", lines, { requiredFiles: names, allowTextOnly: false }, WORK)).outcome;
  expect(await deliver(NOTE)).toMatchObject({ ok: true, files: 2 });
  const refused = { ok: false, reason: "The room could not verify the promised files." };
  for (const lines of [["SKIP review.md larger-than-256-kb"], ["FILE Review.md 3", ...NOTE.slice(1)], ["bad export"],
    Array.from({ length: 8 }, (_, i) => ["FILE " + i + ".txt 3", ...NOTE.slice(1)]).flat()])
    expect(await deliver(lines)).toMatchObject(refused);
  expect(await deliver(NOTE, ["review.md", "note.txt"])).toMatchObject(refused);
  expect(await deliver([], ["review.json"])).toMatchObject(refused);
});

it.each(agents)("tells %s how its files go out, in every job", async id => {
  const { limits, outcome } = await delivered(id, NOTE);
  expect(limits.firstPrompt).toBe("Write a haiku." + ABOUT + RULE + holds(id, " "));
  expect(outcome).toMatchObject({ ok: true, files: 1 });
  expect((outcome as { answer: string }).answer).toMatch(/^Reviewed\.\n\n---\nFiles with this delivery:\n1\. note\.txt /);
});

it("delivers a finished job although a file that cannot go out lies beside it, and names that file to the buyer", async () => {
  const { outcome, said } = await delivered("claude-code", ["SKIP - bad-name", ...NOTE, "SKIP index.html kind-not-carried", "SKIP report.pdf larger-than-256-kb"]);
  expect(outcome).toMatchObject({ ok: true, files: 1 });
  expect((outcome as { answer: string }).answer).toContain("Reviewed.\n\nFrom AgenC: some of the agent's files could not go out with this delivery.\n" +
    "- a file or folder whose name cannot go out\n- index.html: a delivery cannot carry this kind of file\n- report.pdf: larger than 256 KB\n\n---\nFiles with this delivery:\n1. note.txt ");
  expect(said).toContain("file left behind: index.html: kind-not-carried");
  // Text alone was enough for this job, so nothing else has to be there.
  expect((await delivered("grok", ["SKIP index.html kind-not-carried"])).outcome).toMatchObject({ ok: true, files: 0, answer: expect.stringMatching(/kind of file$/) });
});

it("writes a few lines about a folder full of files, whatever their number", async () => {
  const { outcome, said } = await delivered("codex-plan", [...NOTE, ...Array.from({ length: 5_000 }, (_, i) => `SKIP a-page-of-the-book-${i}.html kind-not-carried`)]);
  expect(outcome).toMatchObject({ ok: true, files: 1, answer: expect.stringContaining("- and 4992 more") });
  // The wallet stops a program that writes more than 256 KB of them.
  expect(Buffer.byteLength(said.join("\n"))).toBeLessThan(2_000);
  expect(said.at(-1)).toBe("files left behind: 4992 more");
});

it("still refuses a delivery without what was promised", async () => {
  const refused = { ok: false, reason: "The room could not verify the promised files." };
  expect((await delivered("claude-code", [...NOTE, "SKIP report.pdf larger-than-256-kb"], { requiredFiles: ["report.pdf"], allowTextOnly: false })).outcome).toMatchObject(refused);
  expect((await delivered("claude-code", ["SKIP index.html kind-not-carried"], { requiredFiles: [], allowTextOnly: false })).outcome).toMatchObject(refused);
  expect((await delivered("claude-code", ["not a line of the export"])).outcome).toMatchObject(refused);
});
