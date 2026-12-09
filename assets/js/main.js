const API_BASE_URL = "https://erc-trigger-api.onrender.com";

const TICKER_RE = /^[A-Za-z0-9.-]{1,15}$/;
const POLL_INTERVAL_MS = 6000;
const COLD_START_MS = 7000;

const form = document.getElementById("run-form");
const companyInput = document.getElementById("company-input");
const questionInput = document.getElementById("question-input");
const yearsInput = document.getElementById("years-input");
const peersInput = document.getElementById("peers-input");
const questionField = document.getElementById("question-field");
const yearsField = document.getElementById("years-field");
const peersField = document.getElementById("peers-field");
const runBtn = document.getElementById("run-btn");
const statusLine = document.getElementById("status-line");

const progressCard = document.getElementById("progress-card");
const progressMeta = document.getElementById("progress-meta");

const resultsSection = document.getElementById("results");
const resultTitle = document.getElementById("result-title");
const runLink = document.getElementById("run-link");
const mdSelectWrap = document.getElementById("md-select-wrap");
const mdSelect = document.getElementById("md-select");
const mdContent = document.getElementById("md-content");
const filesWrap = document.getElementById("files-wrap");
const fileList = document.getElementById("file-list");

const errorCard = document.getElementById("error-card");

let pollTimer = null;
let currentMarkdown = {};

function selectedMode() {
  return form.querySelector('input[name="mode"]:checked').value;
}

function syncModeFields() {
  const mode = selectedMode();
  questionField.hidden = mode === "model";
  yearsField.hidden = mode !== "multiyear";
  peersField.hidden = mode !== "peer";
}

form.querySelectorAll('input[name="mode"]').forEach((el) => {
  el.addEventListener("change", syncModeFields);
});
syncModeFields();

function setBusy(busy) {
  runBtn.disabled = busy;
  runBtn.classList.toggle("loading", busy);
}

function resetPanels() {
  progressCard.hidden = true;
  resultsSection.hidden = true;
  errorCard.hidden = true;
  errorCard.textContent = "";
  statusLine.textContent = "";
  statusLine.classList.remove("warn");
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function showError(message, htmlUrl) {
  progressCard.hidden = true;
  errorCard.hidden = false;
  errorCard.innerHTML = "";
  const p = document.createElement("p");
  p.style.margin = "0";
  p.textContent = message;
  errorCard.appendChild(p);
  if (htmlUrl) {
    const a = document.createElement("a");
    a.href = htmlUrl;
    a.target = "_blank";
    a.rel = "noopener";
    a.className = "run-link";
    a.textContent = "View the run's logs on GitHub →";
    errorCard.appendChild(a);
  }
}

function setStep(stepName) {
  const order = ["queued", "running", "done"];
  const idx = order.indexOf(stepName);
  progressCard.querySelectorAll(".progress-step").forEach((el) => {
    const stepIdx = order.indexOf(el.dataset.step);
    el.classList.remove("done", "active", "failed");
    if (stepIdx < idx) el.classList.add("done");
    else if (stepIdx === idx) el.classList.add("active");
  });
  progressCard.querySelectorAll(".progress-line").forEach((el, i) => {
    el.classList.toggle("done", i < idx);
  });
}

function setStepFailed() {
  progressCard.querySelectorAll(".progress-step").forEach((el) => {
    if (el.dataset.step === "running") el.classList.add("failed");
  });
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 15000);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const detail = Array.isArray(body.detail)
        ? body.detail.map((d) => d.msg).join("; ")
        : body.detail || `Request failed (${resp.status}).`;
      throw new Error(detail);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  resetPanels();

  const raw = companyInput.value.trim();
  if (!raw) return;

  const mode = selectedMode();
  const body = { mode };
  if (TICKER_RE.test(raw) && !raw.includes(" ")) {
    body.ticker = raw;
  } else {
    body.company = raw;
  }
  const question = questionInput.value.trim();
  if (question && mode !== "model") body.question = question;
  if (mode === "multiyear") body.years = parseInt(yearsInput.value, 10) || 2;
  if (mode === "peer") body.num_peers = parseInt(peersInput.value, 10) || 2;

  setBusy(true);
  progressCard.hidden = false;
  setStep("queued");
  progressMeta.textContent = "Starting the server — this can take a few seconds…";

  try {
    const { request_id } = await fetchJson(
      `${API_BASE_URL}/api/run`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      COLD_START_MS + 10000
    );
    pollStatus(request_id, Date.now());
  } catch (err) {
    setBusy(false);
    showError(
      err.name === "AbortError"
        ? "The server took too long to respond — it may be waking up from idle. Please try again in a moment."
        : `Couldn't start the analysis: ${err.message}`
    );
  }
});

async function pollStatus(requestId, startedAt) {
  try {
    const data = await fetchJson(`${API_BASE_URL}/api/status/${requestId}`);
    const elapsedMin = Math.floor((Date.now() - startedAt) / 60000);

    if (data.state === "pending" || data.state === "queued") {
      setStep("queued");
      progressMeta.textContent = "Waiting for a free GitHub Actions runner to pick this up…";
    } else if (data.state === "running") {
      setStep("running");
      progressMeta.textContent = `Analysis in progress — ${elapsedMin} minute${elapsedMin === 1 ? "" : "s"} so far.`;
      if (data.html_url) {
        runLink.href = data.html_url;
      }
    } else if (data.state === "success") {
      setStep("done");
      setBusy(false);
      await showResults(requestId, data.html_url);
      return;
    } else if (data.state === "failed") {
      setBusy(false);
      setStepFailed();
      showError(
        "The analysis run failed. This is usually a transient issue (report not found on screener.in, or a flaky model download) — check the logs or try again.",
        data.html_url
      );
      return;
    }
  } catch (err) {
    progressMeta.textContent = "Having trouble reaching the server — retrying…";
  }
  pollTimer = setTimeout(() => pollStatus(requestId, startedAt), POLL_INTERVAL_MS);
}

async function showResults(requestId, htmlUrl) {
  progressCard.hidden = true;
  try {
    const data = await fetchJson(`${API_BASE_URL}/api/result/${requestId}`, {}, 30000);
    resultsSection.hidden = false;
    resultTitle.textContent = "Results";
    runLink.href = data.html_url || htmlUrl || "#";

    currentMarkdown = data.markdown || {};
    const mdNames = Object.keys(currentMarkdown);
    if (mdNames.length > 1) {
      mdSelectWrap.hidden = false;
      mdSelect.innerHTML = "";
      mdNames.forEach((name) => {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        mdSelect.appendChild(opt);
      });
      mdSelect.onchange = () => renderMarkdown(mdSelect.value);
      renderMarkdown(mdNames[0]);
    } else if (mdNames.length === 1) {
      mdSelectWrap.hidden = true;
      renderMarkdown(mdNames[0]);
    } else {
      mdContent.innerHTML = "<p>This run produced no markdown report — check the downloads below.</p>";
    }

    const files = data.files || [];
    if (files.length) {
      filesWrap.hidden = false;
      fileList.innerHTML = "";
      files.forEach((name) => {
        const li = document.createElement("li");
        const left = document.createElement("div");
        const nameSpan = document.createElement("div");
        nameSpan.className = "file-name";
        nameSpan.textContent = name;
        left.appendChild(nameSpan);
        const a = document.createElement("a");
        a.className = "btn";
        a.href = `${API_BASE_URL}/api/result/${requestId}/download/${encodeURIComponent(name)}`;
        a.textContent = "Download";
        li.appendChild(left);
        li.appendChild(a);
        fileList.appendChild(li);
      });
    } else {
      filesWrap.hidden = true;
    }
  } catch (err) {
    showError(`The run finished but results couldn't be loaded: ${err.message}`, htmlUrl);
  }
}

function renderMarkdown(name) {
  const raw = currentMarkdown[name] || "";
  mdContent.innerHTML = window.marked ? window.marked.parse(raw) : `<pre>${raw}</pre>`;
}
