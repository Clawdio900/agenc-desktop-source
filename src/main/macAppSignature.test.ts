import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = [
  "_CodeSignature/CodeResources", "Info.plist", "MacOS/AgenC",
  "Resources/agenc-core/node_modules/.agenc-node/bin/node", "Resources/agenc-whisper/bin/whisper-cli",
];
let root: string, resources: string;
beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), "signature-")), "AgenC.app");
  resources = join(root, "Contents/Resources");
  for (const file of files) {
    const path = join(root, "Contents", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "old");
  }
});
afterEach(() => rmSync(dirname(root), { recursive: true, force: true }));

async function fixture(platform: NodeJS.Platform = "darwin") {
  const run = vi.fn(async () => ({ status: 0 as number | null, stderr: "" }));
  const sync = vi.fn(() => ({ status: 0, stderr: "" }));
  const { createAppSignature } = await import("./macAppSignature.js");
  const check = createAppSignature(run, sync, platform);
  return { run, sync, check };
}

describe("the running app's signature", () => {
  it("shares the early check with concurrent, later and blocking callers", async () => {
    const { run, sync, check } = await fixture();
    const callers = Array.from({ length: 10 }, () => check.wait(resources));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("/usr/bin/codesign", ["--verify", "--deep", "--strict", root],
      expect.objectContaining({ shell: false, timeout: 30_000 }));
    await Promise.all(callers);
    await check.wait(resources);
    check.verifySync(root);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sync).not.toHaveBeenCalled();
    check.verifySync(join(dirname(root), "Other.app"));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("checks synchronously if it cannot wait for the child", async () => {
    const { run, sync, check } = await fixture();
    const pending = check.wait(resources);
    sync.mockReturnValueOnce({ status: 1, stderr: "bad seal" });
    expect(() => check.verifySync(root)).toThrow("Packaged AgenC app signature is invalid: bad seal");
    check.verifySync(root);
    check.verifySync(root);
    expect(sync).toHaveBeenCalledTimes(2);
    await pending;
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 1, stderr: "bad seal" },
    { status: null, stderr: "", error: new Error("ETIMEDOUT") },
  ])("shares a failed check and retries it ($status)", async result => {
    const { run, sync, check } = await fixture();
    run.mockResolvedValueOnce(result);
    const failed = [check.wait(resources), check.wait(resources)];
    await Promise.all(failed.map(p => expect(p).rejects.toThrow(
      "Packaged AgenC app signature is invalid: " + (result.stderr || result.error))));
    await check.wait(resources);
    check.verifySync(root);
    expect(run).toHaveBeenCalledTimes(2);
    expect(sync).not.toHaveBeenCalled();
  });

  it.each(files)("rechecks a replaced %s before waiting or launching", async file => {
    const { run, sync, check } = await fixture();
    await check.wait(resources);
    const path = join(root, "Contents", file);
    writeFileSync(path + ".next", "new");
    renameSync(path + ".next", path);
    run.mockResolvedValueOnce({ status: 1, stderr: "bad replacement" });
    await expect(check.wait(resources)).rejects.toThrow("bad replacement");
    await check.wait(resources);
    check.verifySync(root);
    expect(run).toHaveBeenCalledTimes(3);
    expect(sync).not.toHaveBeenCalled();
    writeFileSync(path, "changed");
    sync.mockReturnValueOnce({ status: 1, stderr: "bad edit" });
    expect(() => check.verifySync(root)).toThrow("bad edit");
  });

  it("covers both bundled launches and rechecks a different executable named by Core", async () => {
    const { run, sync, check } = await fixture();
    await check.wait(resources);
    check.verifySync(root, join(resources, "agenc-core/node_modules/.agenc-node/bin/node"));
    check.verifySync(root, join(resources, "agenc-whisper/bin/whisper-cli"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(sync).not.toHaveBeenCalled();
    const program = join(resources, "agenc-core/other");
    writeFileSync(program, "other program");
    sync.mockReturnValueOnce({ status: 1, stderr: "wrong program" });
    expect(() => check.verifySync(root, program)).toThrow("wrong program");
  });

  it("never keeps a check with an unreadable seal", async () => {
    const { run, sync, check } = await fixture();
    await check.wait(resources);
    unlinkSync(join(root, "Contents/Info.plist"));
    await check.wait(resources);
    await check.wait(resources);
    check.verifySync(root);
    expect(run).toHaveBeenCalledTimes(3);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("does not apply an in-flight result to a changed program", async () => {
    const { run, check } = await fixture();
    const first = check.wait(resources);
    writeFileSync(join(root, "Contents/MacOS/AgenC"), "replacement");
    await expect(first).rejects.toThrow("Packaged AgenC app signature is invalid");
    await check.wait(resources);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run codesign on Linux", async () => {
    const { run, sync, check } = await fixture("linux");
    await check.wait("/opt/AgenC/resources");
    expect(run).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });
});
