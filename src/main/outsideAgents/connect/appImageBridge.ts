import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { BridgeCommand } from "../harnesses.js";

// The bundled Node alone can be over 140 MiB. Yield between slices when
// hashing it or comparing it with a copy installed by an earlier release.
const SLICE = 2 * 1024 * 1024;

async function matches(path: string, expected: Buffer): Promise<boolean> {
  const saved = await readFile(path);
  if (saved.length !== expected.length) return false;
  for (let at = 0; at < saved.length; at += SLICE) {
    if (at) await setImmediate();
    if (!saved.subarray(at, at + SLICE).equals(expected.subarray(at, at + SLICE))) return false;
  }
  return true;
}

/** Paths inside an AppImage mount disappear on exit. The paired client's stdio
 * runtime stays in the owner's profile so the same config can reconnect. The
 * libraries Core ships beside its Node (libatomic) go with it: a computer may
 * not have them, and nothing else tells the client where they are. */
export async function appImageBridge(
  userData: string,
  node: string,
  bridge: string,
  /** The folder of those libraries (`nodeLibraryPath` of the Core runtime). */
  libraries?: string,
): Promise<BridgeCommand> {
  const names = [
    "market-bridge.mjs",
    "paired-client.mjs",
    "purchase-intent.mjs",
    "market-tools.json",
  ];
  const contents = [{ name: "node", bytes: await readFile(node) }];
  if (libraries !== undefined) {
    for (const name of (await readdir(libraries)).sort()) {
      const file = join(libraries, name);
      if ((await stat(file)).isFile()) contents.push({ name: join("lib", name), bytes: await readFile(file) });
    }
  }
  const hasLibraries = contents.length > 1;
  for (const name of names) contents.push({ name, bytes: await readFile(join(dirname(bridge), name)) });
  const digest = createHash("sha256");
  for (const { name, bytes } of contents) {
    const hash = createHash("sha256");
    for (let at = 0; at < bytes.length; at += SLICE) {
      if (at) await setImmediate();
      hash.update(bytes.subarray(at, at + SLICE));
    }
    digest.update(name).update(hash.digest());
  }
  const root = join(userData, "market-client-runtime");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const destination = join(root, digest.digest("hex"));
  const temp = join(root, ".install-" + randomUUID());
  await mkdir(temp, { mode: 0o700 });
  try {
    if (hasLibraries) await mkdir(join(temp, "lib"), { mode: 0o700 });
    for (const { name, bytes } of contents)
      await writeFile(join(temp, name), bytes, {
        flag: "wx",
        mode: name === "node" ? 0o700 : 0o600,
      });
    try {
      await rename(temp, destination);
    } catch (error) {
      if (
        !["ENOTEMPTY", "EEXIST"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      for (const { name, bytes } of contents)
        if (!await matches(join(destination, name), bytes))
          throw new Error(
            "Pairing stopped because the saved client runtime changed.",
          );
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return {
    command: join(destination, "node"),
    args: [join(destination, "market-bridge.mjs")],
    env: hasLibraries ? { LD_LIBRARY_PATH: join(destination, "lib") } : {},
  };
}
