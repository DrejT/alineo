export const approvalPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PR Security Auditor · Alineo Local</title>
<style nonce="NONCE">
* { box-sizing: border-box; }
body { margin: 0; background: #fafafa; color: #211a20; font: 1rem/1.55 system-ui, sans-serif; }
main { width: min(44rem, calc(100% - 2rem)); margin: 4rem auto; }
small { color: #75133f; font-weight: 700; }
h1 { margin: .35rem 0 1.25rem; font-size: clamp(1.85rem, 5vw, 2.6rem); line-height: 1.15; }
h2 { margin: 0 0 .75rem; font-size: 1.2rem; }
section { border: 1px solid #e5dce2; background: white; border-radius: .75rem; padding: 1.4rem; margin-bottom: 1rem; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: .5rem 0 1.25rem; font: .875rem/1.65 ui-monospace, monospace; }
button { background: white; color: #75133f; border: 1px solid #b791a5; border-radius: .45rem; padding: .5rem .85rem; font: inherit; cursor: pointer; margin-right: .4rem; }
button:disabled { opacity: .55; cursor: wait; }
#approve { background: #75133f; border-color: #75133f; color: white; }
button:focus-visible { outline: 2px solid #75133f; outline-offset: 3px; }
label { display: block; margin-bottom: .8rem; }
textarea { display: block; width: 100%; border: 1px solid #b791a5; border-radius: .45rem; padding: .5rem; font: inherit; }
#status, #error { color: #635561; }
</style>
</head>
<body>
<main>
<small>Alineo Local</small>
<h1>PR Security Auditor</h1>
<p id="status" role="status">Connecting to the local run…</p>
<section id="gate" hidden aria-labelledby="gate-title">
<h2 id="gate-title"></h2>
<pre id="details"></pre>
<label>Rejection feedback (optional)<textarea id="feedback" maxlength="500" rows="2"></textarea></label>
<button id="approve" type="button">Approve</button>
<button id="reject" type="button">Reject</button>
</section>
<section id="result" hidden aria-labelledby="result-title">
<h2 id="result-title"></h2>
<pre id="report"></pre>
<button id="close" type="button">Close dashboard session</button>
</section>
<p id="error" role="alert"></p>
</main>
<script nonce="NONCE">
const byId = (id) => document.getElementById(id);
let gateId;
let submitted = false;
let stopped = false;
let finalResult = false;
const status = byId("status");
const error = byId("error");
const approve = byId("approve");
const reject = byId("reject");

async function update() {
  if (stopped) return;
  try {
    const response = await fetch("./state", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const state = await response.json();
    error.textContent = "";
    status.textContent = state.status;
    if (gateId !== state.gate?.id) {
      gateId = state.gate?.id;
      byId("gate").hidden = !gateId;
      if (state.gate) {
        byId("gate-title").textContent = state.gate.title;
        byId("details").textContent = state.gate.details;
        byId("feedback").value = "";
      }
    }
    approve.disabled = reject.disabled = submitted;
    if (state.result) {
      finalResult = true;
      byId("result").hidden = false;
      byId("result-title").textContent = state.result.title;
      byId("report").textContent = state.result.text;
      return;
    }
  } catch {
    error.textContent = "Waiting to reconnect to the local run.";
  }
  setTimeout(update, 500);
}

async function decide(decision) {
  if (!gateId || submitted) return;
  submitted = true;
  approve.disabled = reject.disabled = true;
  const id = gateId;
  try {
    const headers = decision === "reject"
      ? { "X-Approval-Feedback": encodeURIComponent(byId("feedback").value.trim()) }
      : {};
    const response = await fetch("./decision/" + id + "/" + decision, { method: "POST", headers });
    if (!response.ok) throw new Error();
  } catch {
    error.textContent = "Decision not confirmed. Check the current approval before trying again.";
  } finally {
    submitted = false;
  }
}
approve.addEventListener("click", () => decide("approve"));
reject.addEventListener("click", () => decide("reject"));
byId("close").addEventListener("click", async () => {
  if (!finalResult || stopped) return;
  try {
    const response = await fetch("./close", { method: "POST" });
    if (!response.ok) throw new Error();
    stopped = true;
    byId("close").disabled = true;
    status.textContent = "Dashboard session closed.";
  } catch {
    error.textContent = "The dashboard session could not be closed.";
  }
});
update();
</script>
</body>
</html>`;
