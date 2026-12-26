/**
 * Hire's first page is kept on this computer between starts of the app (`keptServices.ts`), so Hire opens at once on
 * a slow line and keeps a list while the marketplace is away. It says how old that list is once the new one is late,
 * and a list of an app whose services looked different, a very old one or practice money's is never shown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { MiniEvent } from "./helpers/mini-dom.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { mountCountedMarket, NETWORK, type CountedMarketOptions } from "./helpers/market-read-counter.js";
import type { DiscoveryPage } from "../src/vendor/agenc-wallet/discovery.js";

const HIRE = "#market-place-hire";
const LIST = `${HIRE} .market-services`;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type Row = { form: string; page: DiscoveryPage; at: number };
/** What is on the disk: it stays when the app's modules are loaded anew, as at a new start. */
let disk: Map<string, Row>;
let away = false;
let formReads = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
  disk = new Map();
  away = false;
  formReads = 0;
  const db = {
    createObjectStore() {}, close() {},
    transaction() {
      const tx = {
        oncomplete() {},
        objectStore: () => ({
          get: (key: string) => { queueMicrotask(() => tx.oncomplete()); return { result: structuredClone(disk.get(key)) }; },
          put: (row: Row, key: string) => { disk.set(key, structuredClone(row)); queueMicrotask(() => tx.oncomplete()); return { result: key }; },
        }),
      };
      return tx;
    },
  };
  // The saved forms have their own database.
  installDraftDB();
  const forms = indexedDB;
  vi.stubGlobal("indexedDB", {
    open(name: string) {
      if (name !== "agenc.market.lists") { formReads++; return forms.open(name); }
      const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
      queueMicrotask(() => { request.onupgradeneeded(); request.onsuccess(); });
      return request;
    },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A start of the app: its modules are loaded anew, it recalls the list, and the person opens Hire. */
async function start(find?: CountedMarketOptions["find"]) {
  vi.resetModules();
  const { recallServices } = await import("../src/renderer/src/components/market/useServices.js");
  await recallServices("mainnet");
  const market = await mountCountedMarket("answers", { mainnet: true, find: (params, answer) =>
    away ? Promise.resolve(NETWORK) : find ? find(params, answer) : answer() });
  await market.go("hire");
  return market;
}
const after = <T>(ms: number, value: () => Promise<T>) => new Promise((resolve) => setTimeout(resolve, ms)).then(value);

describe("while the wallet opens", () => {
  const status = (next: "ready" | "starting" | "error") => act(async () => {
    (window as unknown as { __mockMarketStatus(status: string): void }).__mockMarketStatus(next);
  });

  it("shows a kept list, searches in public and keeps the same field and selection when the wallet answers", async () => {
    const first = await start();
    await first.advance(1_000);
    await first.unmount();
    vi.resetModules();
    formReads = 0;
    const { recallServices } = await import("../src/renderer/src/components/market/useServices.js");
    await recallServices("mainnet");
    const market = await mountCountedMarket("answers", { mainnet: true, starting: true });
    const { document } = market.dom;
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(4);
    expect(market.textOf("#market-place-home")).toContain("opening market");
    await market.press("Notifications", ".market-nav");
    expect(market.textOf("#market-place-notifications")).toContain("opening market");
    await market.go("hire");
    expect(market.textOf(LIST)).toContain("Haiku Writer");
    const search = () => document.querySelector('input[aria-label="Search what is on offer"]')!;
    const box = search();
    const hire = () => document.querySelector(".market-service-side")!.querySelector("button")!;
    expect(hire().hasAttribute("disabled")).toBe(true);
    expect(document.querySelector(".market-hire-top")!.querySelector(".market-button-primary")!.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      box.focus();
      box.value = "Haiku";
      box.dispatchEvent(new MiniEvent("input"));
      box.selectionStart = 1;
      box.selectionEnd = 3;
    });
    await market.advance(500);
    expect(market.textOf(HIRE)).toContain("1 service matches");
    expect(Object.keys(market.calls())).toEqual(["market.find"]);
    expect(formReads).toBe(0);
    const reads = market.calls()["market.find"];
    await status("ready");
    await market.advance(1_000);
    expect(search() === box && document.activeElement === box).toBe(true);
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(["Haiku", 1, 3]);
    expect(market.calls()["market.find"]).toBe(reads);
    expect(hire().hasAttribute("disabled")).toBe(false);
    await market.press("Hire", LIST);
    expect(market.textOf(HIRE)).toContain("What do you want done?");
    await market.unmount();
  });

  it("keeps Jobs and follows a job link received before the first panel", async () => {
    const { keepMarketPlace } = await import("../src/renderer/src/components/market/openJobsMemory.js");
    keepMarketPlace({ place: "jobs", role: "working" });
    const market = await mountCountedMarket("answers", { starting: true });
    expect(market.textOf("#market-place-jobs")).toContain("opening market");
    await market.go("hire");
    await market.advance(500);
    expect(market.textOf(HIRE)).toContain("opening market");
    expect(market.total()).toBe(0);
    const { selectMarketJob } = await import("../src/renderer/src/market.js");
    await act(async () => selectMarketJob({ role: "buying", jobId: "job_storm" }));
    expect(market.dom.document.querySelector('[aria-selected="true"]')?.getAttribute("id")).toBe("market-tab-jobs");
    await status("ready");
    await market.advance(1_000);
    expect(market.textOf("#market-place-jobs")).toContain("Three short points.");
    expect(market.dom.document.activeElement.textContent).toContain("Plain English Summary");
    expect(market.dom.document.activeElement.getAttribute("aria-expanded")).toBe("true");
    await market.unmount();
  });

  it("keeps the tabs but drops the public list and its search when switching to practice", async () => {
    const market = await start();
    await market.advance(1_000);
    const bridge = market.dom.window.agenc as { marketSetNetwork(next: string): Promise<unknown> };
    const switchNetwork = bridge.marketSetNetwork;
    let release!: () => void;
    let wait = new Promise<void>(resolve => { release = resolve; });
    bridge.marketSetNetwork = async next => { await wait; return switchNetwork(next); };
    const search = () => market.dom.document.querySelector('input[aria-label="Search what is on offer"]');
    await act(async () => {
      search()!.value = "Haiku";
      search()!.dispatchEvent(new MiniEvent("input"));
    });
    await market.advance(500);
    market.reset();
    await market.press("Practice", ".market-mode");
    expect(market.textOf(HIRE)).toContain("switching to practice money");
    expect(market.textOf(LIST)).toBe("");
    expect(search()).toBeNull();
    expect(market.total()).toBe(0);
    await act(async () => release());
    await market.advance(1_000);
    expect(market.text()).toContain("practice money");
    expect(search()?.value).toBe("");

    wait = new Promise<void>(resolve => { release = resolve; });
    const back = market.dom.document.querySelector(".market-mode")!.querySelector("button")!;
    await act(async () => { back.focus(); back.dispatchEvent(new MiniEvent("click")); });
    expect(market.textOf(HIRE)).toContain("leaving practice");
    expect(market.textOf(LIST)).toBe("");
    await act(async () => release());
    await market.advance(500);
    expect(market.dom.document.activeElement === back).toBe(true);
    expect(search()?.value).toBe("");
    expect(market.textOf(LIST)).toContain("Haiku Writer");
    await market.unmount();
  });

  it("keeps a tab pressed in the moment in which Market learns its network", async () => {
    const market = await start();
    const tab = (id: string) => market.dom.document.querySelector(`[id="market-tab-${id}"]`)!;
    const modes = market.dom.document.querySelector(".market-mode")!.querySelectorAll("button");
    // Both changes land in one render, which builds the tabs anew for the other network.
    await act(async () => {
      tab("jobs").dispatchEvent(new MiniEvent("click"));
      modes[1]!.dispatchEvent(new MiniEvent("click"));
    });
    expect(tab("jobs").getAttribute("aria-selected")).toBe("true");
    await market.advance(1_000);
    expect(market.text()).toContain("practice money");
    expect(tab("jobs").getAttribute("aria-selected")).toBe("true");
    await market.unmount();
  });

  it("removes payment controls during restart, then shows recovery and retries", async () => {
    const market = await start();
    await market.advance(1_000);
    await market.press("Hire", LIST);
    expect(market.textOf(HIRE)).toContain("What do you want done?");
    await status("starting");
    expect(market.textOf(HIRE)).toContain("Haiku Writer");
    expect(market.textOf(HIRE)).not.toContain("What do you want done?");
    await status("error");
    expect(market.text()).toContain("Market could not start");
    await market.press("Try again");
    await market.advance(1_000);
    expect(market.textOf(HIRE)).toContain("Haiku Writer");
    await market.unmount();
  });
});

describe("Hire keeps its list between starts", () => {
  it("opens on the list of the last start while the new one is being read, and says how old it is only when that takes long", async () => {
    const first = await start();
    await first.advance(2_000);
    expect(first.textOf(LIST)).toContain("Haiku Writer");
    await first.unmount();
    vi.setSystemTime(Date.now() + 3 * 60 * MINUTE);

    const second = await start((_params, answer) => after(6_000, answer));
    // Mounting took a second of the fake clock already.
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    expect(second.textOf(HIRE)).not.toContain("Updated");
    await second.advance(3_000);
    expect(second.textOf(HIRE)).toMatch(/Updated 3 hours ago\. Refresh/u);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    await second.advance(4_000);
    expect(second.textOf(HIRE)).not.toContain("Updated");
    expect(second.textOf(LIST)).toContain("Haiku Writer");
  }, 60_000);

  it("shows no age when the new list comes in time", async () => {
    const first = await start();
    await first.advance(2_000);
    await first.unmount();
    vi.setSystemTime(Date.now() + DAY);
    const second = await start((_params, answer) => after(1_000, answer));
    for (let spent = 0; spent < 5_000; spent += 250) {
      expect(second.textOf(HIRE)).not.toContain("Updated");
      await second.advance(250);
    }
  }, 60_000);

  it("keeps the list, its age and Try again while the marketplace is away", async () => {
    const first = await start();
    await first.advance(2_000);
    await first.unmount();
    vi.setSystemTime(Date.now() + 2 * DAY);
    away = true;
    const second = await start();
    await second.advance(4_000);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
    expect(second.textOf(HIRE)).toMatch(/Updated 2 days ago/u);
    expect(second.textOf(HIRE)).toContain("Try again");
    away = false;
    await second.press("Try again", HIRE);
    await second.advance(1_000);
    expect(second.textOf(HIRE)).not.toMatch(/Updated|Try again/u);
    expect(second.textOf(LIST)).toContain("Haiku Writer");
  }, 60_000);

  it("offers nothing more below a kept list, whose search the wallet no longer knows", async () => {
    const first = await start(async (_params, answer) => {
      const found = await answer() as { ok: true; result: DiscoveryPage };
      return { ...found, result: { ...found.result, total: 640, cursor: "c1" } };
    });
    await first.advance(2_000);
    const kept = disk.get("mainnet")!;
    expect(kept.page.cursor).toBeUndefined();
    expect(kept.page.total).toBe(kept.page.services.length);
    expect(kept.page.services.length).toBeGreaterThan(0);
  }, 60_000);

  it("writes at most once a minute, though an open list is read every 20 s", async () => {
    const market = await start();
    await market.advance(1_000);
    const at = disk.get("mainnet")!.at;
    await market.advance(40_000);
    expect(disk.get("mainnet")!.at).toBe(at);
    await market.advance(40_000);
    expect(disk.get("mainnet")!.at).toBeGreaterThan(at);
  }, 60_000);
});

describe("a kept list that is not shown", () => {
  const page = { services: [{ listing: "Haiku", name: "Haiku Writer" }], total: 1 } as unknown as DiscoveryPage;
  const kept = async () => import("../src/renderer/src/components/market/keptServices.js");

  it("one of an app whose services looked different", async () => {
    const { keepServices, readKeptServices } = await kept();
    await keepServices("mainnet", { page, at: Date.now() });
    expect((await readKeptServices("mainnet"))?.page.services).toHaveLength(1);
    disk.get("mainnet")!.form = "another app";
    expect(await readKeptServices("mainnet")).toBeUndefined();
  });

  it("one older than two weeks, or from a clock that ran ahead", async () => {
    const { keepServices, readKeptServices } = await kept();
    const now = Date.now();
    await keepServices("mainnet", { page, at: now });
    expect(await readKeptServices("mainnet", now + 14 * DAY)).toBeDefined();
    expect(await readKeptServices("mainnet", now + 14 * DAY + 1)).toBeUndefined();
    expect(await readKeptServices("mainnet", now - 1)).toBeUndefined();
  });

  it("practice money's, or an empty one", async () => {
    const { keepServices } = await kept();
    await keepServices("sandbox", { page, at: Date.now() });
    await keepServices("mainnet", { page: { ...page, services: [], total: 0 }, at: Date.now() });
    expect(disk.size).toBe(0);
  });

  it("one that cannot be read or written, which stops nothing", async () => {
    const { keepServices, readKeptServices } = await kept();
    vi.stubGlobal("indexedDB", { open() { throw new Error("no storage here"); } });
    await keepServices("mainnet", { page, at: Date.now() });
    expect(await readKeptServices("mainnet")).toBeUndefined();
  });
});
