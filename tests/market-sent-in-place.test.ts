// Once the network has a payment, the card says so where the person pressed. Its buttons are gone, the delivery stays, and the job below does not move up.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Moment { readonly buttons: string[]; readonly said: string; readonly below: number; readonly height: number; readonly delivery: boolean; readonly reading: boolean; readonly inner: number }
interface Result { readonly failed?: string; readonly before: Moment; readonly sent: Moment; readonly paid: Moment; readonly scrolled: number; readonly approved: number }

let result: Result;
beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const wait = async (f, ms = 6000) => { for (let i = 0; i < ms / 20; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout: " + document.body.innerText.slice(-400)); };
      const card = () => document.querySelectorAll(".market-job")[0];
      const button = text => [...card().querySelectorAll(".market-actions button")].find(b => b.textContent.trim().startsWith(text));
      const job = (id, status = "delivered") => ({ id, kind: "request", role: "buying", status, statusText: "Delivered. Approve it to pay $0.10.",
        title: "Write one line about the moon", agentId: "", task: "Task1111111111111111111111111111111", price: usd(10), request: "Write one line about the moon.",
        acceptance: [], rating: null, ratingCost: null, canApprove: status === "delivered", canRefund: status === "delivered", canAskChanges: status === "delivered", canRate: false, canDispute: false,
        approvalInMarket: true, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null, receiptUrl: null,
        // The wallet looks once more at what was paid for. Until then its row has no delivery.
        result: status === "paid" ? null : { text: "The moon keeps its own hours.", uri: null, hash: "cd".repeat(32), verified: true, files: [], textTruncated: false } });
      const listeners = new Set();
      let approved = 0, answer;
      window.agenc.onMarketEvent = listener => { listeners.add(listener); return () => listeners.delete(listener); };
      window.agenc.marketCall = async (method, params) => {
        if (method === "jobs.reviewRecord") return { ok: true, result: { quote: { id: "review_q", canPay: true, deliveryHash: "cd".repeat(32), submissionCount: 1, submissionBound: true,
          actions: ["change", "reject"], fee: usd(1), costs: [], total: usd(1) }, termsAvailable: true, entries: [], historyAvailable: true } };
        if (method === "jobs.get") return { ok: true, result: { job: job(params.jobId) } };
        if (method === "jobs.approve") { approved += 1; return new Promise(resolve => { answer = resolve; }); }
        return { ok: true, result: null };
      };
      document.getElementById("root").innerHTML = "<div></div>";
      const root = createRoot(document.getElementById("root").firstChild);
      const draw = first => flushSync(() => root.render(<MarketJobs data={{ overview: { capabilities: ["money-operations"], agents: [] },
        approvals: [], buying: [first, job("job_sun", "paid")], working: [], activity: [] }} role="buying" onRole={() => {}} focusJobId={null} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />));
      draw(job("job_moon"));
      const moment = () => ({ buttons: [...card().querySelectorAll(".market-actions button")].map(b => b.textContent.trim()), said: card().querySelector(".market-actions").innerText.trim(),
        below: Math.round(document.querySelectorAll(".market-job")[1].getBoundingClientRect().top), height: Math.round(card().getBoundingClientRect().height),
        delivery: card().innerText.includes("The moon keeps its own hours."), reading: card().innerText.includes("reading all of this job"), inner: card().scrollHeight - card().clientHeight });
      try {
        await wait(() => button("Approve and pay $0.10") && !button("Approve and pay $0.10").disabled && button("Ask for changes"));
        await new Promise(r => setTimeout(r, 900));
        const before = moment();
        button("Approve and pay $0.10").click();
        await wait(() => answer);
        listeners.forEach(listener => listener({ type: "job", jobId: "job_moon", submitted: { job: job("job_moon"), id: "review_q", action: "approve" } }));
        await wait(() => card().querySelector(".market-actions").innerText.includes("Sent."));
        await new Promise(r => setTimeout(r, 100));
        const sent = moment();
        answer({ ok: true, result: { job: job("job_moon", "paid") } });
        draw(job("job_moon", "paid"));
        await wait(() => card().innerText.includes("paid"));
        await new Promise(r => setTimeout(r, 100));
        const paid = moment();
        document.dispatchEvent(new Event("scroll"));
        await new Promise(r => setTimeout(r, 100));
        return { before, sent, paid, scrolled: moment().height, approved };
      } catch (error) {
        return { failed: String(error).slice(0, 700), approved };
      } finally { root.unmount(); }
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("says that it is sent in place of the buttons, before the network has confirmed it", () => {
  expect(result.failed).toBeUndefined();
  expect(result.approved).toBe(1);
  expect(result.before.buttons).toEqual([expect.stringContaining("Approve and pay $0.10"), "Ask for changes", "Turn it down"]);
  expect(result.sent.buttons).toEqual([]);
  expect(result.sent.said).toBe("Sent. Solana will confirm it in a moment.");
  expect(result.paid.said).not.toContain("Sent.");
});

it("keeps the delivery that was paid for on the card, and says nothing of a read that waits", () => {
  expect([result.sent.delivery, result.paid.delivery]).toEqual([true, true]);
  expect([result.sent.reading, result.paid.reading]).toEqual([false, false]);
});

it("never moves the job below up before the list is scrolled, and has no scrollbar of its own", () => {
  expect(result.sent.below).toBe(result.before.below);
  expect(result.paid.below).toBeGreaterThanOrEqual(result.before.below);
  expect([result.sent.inner, result.paid.inner]).toEqual([0, 0]);
  expect(result.scrolled).toBeLessThanOrEqual(result.paid.height);
});
