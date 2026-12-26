import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { approvalPage } from "./auditor-dashboard-page.ts";

type Gate = {
  id: "sandbox" | "report";
  title: string;
  details: string;
};
type Decision = { approved: boolean; feedback?: string };

export async function startAuditorDashboard() {
  const origin = "http://127.0.0.1:4200";
  const prefix = "/audit/" + randomBytes(24).toString("hex") + "/";
  const nonce = randomBytes(16).toString("hex");
  let status = "Preparing local audit";
  let gate: (Gate & { decide: (decision: Decision) => void }) | undefined;
  let result: { title: string; text: string } | undefined;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'`);

    if (req.headers.host !== "127.0.0.1:4200" || !req.url?.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }

    const route = req.url.slice(prefix.length);
    if (req.method === "GET" && route === "") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(approvalPage.replaceAll("NONCE", nonce));
      return;
    }
    if (req.method === "GET" && route === "state") {
      res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status, gate, result }));
      return;
    }
    if (req.method !== "POST" || req.headers.origin !== origin) {
      res.writeHead(403).end();
      return;
    }

    if (result && route === "close") {
      res.writeHead(204, { Connection: "close" }).end(() => server.close());
      return;
    }
    if (gate && (route === `decision/${gate.id}/approve` || route === `decision/${gate.id}/reject`)) {
      const approved = route.endsWith("/approve");
      let feedback: string | undefined;
      const header = req.headers["x-approval-feedback"];
      if (!approved && typeof header === "string") {
        try {
          feedback = decodeURIComponent(header).trim().slice(0, 500);
        } catch {
          res.writeHead(400).end();
          return;
        }
      }
      gate.decide({ approved, feedback });
      res.writeHead(204).end();
      return;
    }
    res.writeHead(409).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(4200, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      throw new Error("Dashboard port 4200 is in use. Close the previous dashboard or use --terminal.");
    }
    throw error;
  });

  return {
    url: origin + prefix,
    status(text: string) { status = text; },
    approve(request: Gate) {
      return new Promise<Decision>((resolve) => {
        const timeout = setTimeout(() => gate?.decide({ approved: false }), 10 * 60_000);
        gate = {
          ...request,
          decide(decision) {
            clearTimeout(timeout);
            gate = undefined;
            status = decision.approved ? "Approval received" : "Approval declined";
            resolve(decision);
          },
        };
        status = "Waiting for your decision";
      });
    },
    finish(title: string, text: string) {
      result = { title, text };
      status = title;
      return new Promise<void>((resolve) => {
        const timeout = setTimeout(() => server.close(), 2 * 60_000);
        server.once("close", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    },
  };
}
