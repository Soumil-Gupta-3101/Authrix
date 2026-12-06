"use strict";
const $ = (id) => document.getElementById(id);
const mode = document.body.dataset.mode;
const csrf = document.querySelector('meta[name="csrf-token"]').content;
let current = null, polling = false, studentSignature = "", cameraUrl = null;
let previewRequest = null;
let statusError = null;
let subjectReport = null;
const text = (id, value) => { if ($(id).textContent !== String(value)) $(id).textContent = value; };
const tableVersions = new Map();
const pretty = (value) => String(value || "—").replaceAll("_", " ");
const deviceBusy = job => job.status === "running" || job.status === "stopping";
const timestamp = (value) => value ? new Date(value).toLocaleString("en-IN", { timeZone: current?.timezone || "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
const attendancePercent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 1 });
const jobLabels = { idle: "Ready", running: "In Progress", stopping: "Stopping", done: "Complete", error: "Error", cancelled: "Cancelled" };
const attemptLabels = {
  accepted: "Attendance Saved", duplicate: "Already Marked", identity_mismatch: "Identity Mismatch",
  missing_biometric: "Biometric Check Incomplete", not_enrolled: "Enrollment Required", wrong_class: "Wrong Class",
  session_changed: "Session Changed", timeout: "Scan Timed Out", cancelled: "Cancelled",
  device_error: "Device Error", fingerprint_unknown: "Fingerprint Not Recognized",
};
const lcdLabels = {
  pending: "The LCD will be checked during the next device operation.",
  connected: "LCD Connected",
  unavailable: "LCD Unavailable",
  disabled: "LCD Disabled",
};
function showError(message) { text("error", message); $("error").hidden = false; }
async function api(path, payload) {
  const options = { signal: AbortSignal.timeout(payload === undefined ? 5000 : 12000) };
  if (payload !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(path, options);
  if (response.status === 401) { location.href = "/login"; throw new Error("Sign in again"); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed");
  return result;
}
async function action(path, payload) {
  try { $("error").hidden = true; await api(path, payload); await refresh(); return true; }
  catch (error) {
    showError(error.name === "TimeoutError" ? "The station did not respond in time. Check the current status before trying again." : error.message);
    return false;
  }
}
function cell(value) { const node = document.createElement("td"); node.textContent = value; return node; }
function badge(value, good = false, bad = false) { const node = document.createElement("span"); node.className = `badge ${bad ? "bad" : good ? "" : "subtle"}`; node.textContent = value; return node; }
function table(id, rows, columns, emptyMessage, render) {
  const version = JSON.stringify(rows) + (id === "students-body" ? `${!!current.active_session}:${deviceBusy(current.job)}` : "");
  if (tableVersions.get(id) === version) return;
  tableVersions.set(id, version);
  const body = $(id); body.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement("tr"), td = cell(emptyMessage);
    td.colSpan = columns;
    td.className = "empty";
    tr.append(td);
    body.append(tr);
    return;
  }
  rows.forEach((row) => { const tr = document.createElement("tr"); render(tr, row); body.append(tr); });
}
function fillSelect(id, students, empty) {
  const select = $(id), previous = select.value;
  select.replaceChildren(new Option(empty, ""));
  students.forEach(s => select.add(new Option(`${s.roll} · ${s.name}`, s.id)));
  select.add(new Option("Unknown student", "999999999"));
  if ([...select.options].some(o => o.value === previous)) select.value = previous;
}
function setAttendanceFilter(id, values, emptyLabel) {
  const select = $(id);
  const options = values.length ? values : [""];
  const unchanged = select.options.length === options.length &&
    options.every((value, index) => select.options[index].value === value &&
      select.options[index].text === (value || emptyLabel));
  if (!unchanged) {
    const previous = select.value;
    select.replaceChildren(...options.map(value => new Option(value || emptyLabel, value)));
    if (values.includes(previous)) select.value = previous;
  }
  select.disabled = !values.length;
  return select.value;
}
async function refreshSubjectAttendance(state) {
  const classes = [...new Set(state.students.map(s => s.class_name))].sort();
  const className = setAttendanceFilter("summary-class", classes, "No classes registered");
  const classSessions = state.sessions.filter(s => s.class_name === className);
  const subjects = [...new Set(classSessions.map(s => s.subject))].sort();
  const subject = setAttendanceFilter("summary-subject", subjects, className ? "No subjects recorded" : "Select a class");
  const completed = classSessions.filter(s => s.subject === subject && !s.active).map(s => s.id);
  const studentCount = state.students.filter(s => s.class_name === className).length;
  const key = JSON.stringify([className, subject, completed, studentCount]);
  if (subjectReport?.key === key && Date.now() < subjectReport.retryAt) return;

  // Refresh when the selection, completed sessions or class roster changes.
  const request = { key, retryAt: Infinity };
  subjectReport = request;
  $("summary-table").hidden = true;
  if (!subject) {
    text("summary-status", className ? "No sessions recorded for this class." : "Register a student to see their class here.");
    return;
  }
  text("summary-status", "Loading subject attendance…");
  const query = new URLSearchParams({ class_name: className, subject });
  try {
    const report = await api(`/api/reports/subject-attendance?${query}`);
    if (subjectReport !== request) return;
    const count = report.completed_sessions;
    text("summary-status", `${count} completed ${count === 1 ? "session" : "sessions"} for this class and subject`);
    table("summary-body", report.students, 4, "No students registered for this class.", (tr, student) => {
      const sessions = student.total ? `${student.attended} / ${student.total}` : "No eligible sessions";
      const rateCell = cell("—");
      if (student.total) {
        const rate = student.attended / student.total;
        const meetsMinimum = rate >= 0.75;
        const percentage = attendancePercent.format(rate);
        rateCell.textContent = !meetsMinimum && percentage === "75%" ? "<75%" : percentage;
        rateCell.className = meetsMinimum ? "attendance-rate-met" : "attendance-rate-low";
      }
      tr.append(cell(student.roll), cell(student.name), cell(sessions), rateCell);
    });
    $("summary-table").hidden = false;
  } catch {
    if (subjectReport !== request) return;
    text("summary-status", "Could not load subject attendance. Retrying…");
    request.retryAt = Date.now() + 5000;
  }
}
function render(state) {
  current = state;
  const active = state.active_session, busy = deviceBusy(state.job);
  const stopping = state.job.status === "stopping";
  text("student-count", state.students.length);
  const faceCount = state.storage.available_faces;
  text("face-count", `${faceCount} face ${faceCount === 1 ? "enrollment" : "enrollments"} available`);
  text("storage-database", state.storage.database);
  text("storage-faces", state.storage.faces_directory);
  const faceBackends = { sface: "SFace", lbph: "LBPH", simulated: "simulated results" };
  text("storage-matcher", faceBackends[state.storage.face_backend] || pretty(state.storage.face_backend));
  text("present-count", state.report.filter(r => r.status === "Present").length);
  text("session-count", active ? `of ${state.report.length} students in ${active.class_name}` : "No active session");
  $("active-session").hidden = !active; $("session-form").hidden = !!active;
  text("session-badge", active ? "Active" : "No Active Session");
  $("session-badge").classList.toggle("subtle", !active);
  if (active) { text("session-title", active.subject); text("session-detail", `${active.class_name} · Started ${timestamp(active.started_at)}`); }
  text("job-badge", jobLabels[state.job.status] || pretty(state.job.status));
  $("job-badge").classList.toggle("bad", state.job.status === "error");
  text("job-message", state.job.status === "idle" ? "" : state.job.message);
  text("job-warning", state.job.warning || "");
  text("lcd-line1", state.feedback.lines[0]); text("lcd-line2", state.feedback.lines[1]);
  text("lcd-status", state.feedback.warning ? "" : lcdLabels[state.feedback.lcd_status] || "");
  text("lcd-warning", state.feedback.warning || "");
  $("scan-once").disabled = !active || busy; $("scan-loop").disabled = !active || busy;
  $("stop-job").disabled = !busy || stopping; $("device-test").disabled = busy;
  $("student-form").querySelectorAll("input,button").forEach(e => e.disabled = !!active || busy);
  $("session-form").querySelector("button").disabled = busy || !state.students.length;
  text("camera-title", busy ? jobLabels[state.job.status] : active ? "Ready to scan" : "Waiting for a session");
  text("camera-description", busy || active ? "" : "Start a session to scan students.");
  const signature = JSON.stringify(state.students);
  if (signature !== studentSignature) {
    studentSignature = signature;
    fillSelect("sim-face", state.students, "Face check failed");
    fillSelect("sim-finger", state.students, "Fingerprint check failed");
    const select = $("class-name"), old = select.value; select.replaceChildren();
    const classes = [...new Set(state.students.map(s => s.class_name))];
    if (!classes.length) select.add(new Option("Register a student first", ""));
    classes.forEach(c => select.add(new Option(c, c)));
    if (classes.includes(old)) select.value = old;
  }
  table("register-body", state.report, 5, "Start a session to view its register.", (tr, r) => {
    tr.append(cell(r.name), cell(r.roll)); const status = cell(""); status.append(badge(r.status, r.status === "Present"));
    tr.append(status, cell(timestamp(r.recorded_at)), cell(r.method || "—"));
  });
  table("students-body", state.students, 6, "No students registered yet.", (tr, s) => {
    const face = cell(""), finger = cell("");
    const available = s.face_status === "ready" || s.face_status === "simulated";
    face.append(badge(available ? (s.face_status === "simulated" ? "Simulated" : "Saved") : s.face_status === "unavailable" ? "Unavailable" : "Required", available, s.face_status === "unavailable"));
    if (s.face_samples) { const samples = document.createElement("div"); samples.className = "roll-sub"; samples.textContent = `${s.face_samples} samples`; face.append(samples); }
    if (s.face_error) { const detail = document.createElement("div"); detail.className = "small error"; detail.textContent = s.face_error; face.append(detail); }
    finger.append(badge(s.fingerprint_id !== null ? "Enrolled" : "Required", s.fingerprint_id !== null));
    const actions = cell(""), wrapper = document.createElement("div"); wrapper.className = "row-actions";
    ["face", "fingerprint"].forEach(kind => { const button = document.createElement("button"); button.className = "secondary small-button";
      button.textContent = kind === "face" ? (s.face_ready ? "Recapture Face" : "Enroll Face") : (s.fingerprint_id !== null ? "Re-enroll Fingerprint" : "Enroll Fingerprint");
      button.disabled = busy || !!active;
      button.addEventListener("click", () => action("/api/jobs", {kind, student_id:s.id})); wrapper.append(button); });
    actions.append(wrapper); tr.append(cell(s.roll), cell(s.name), cell(s.class_name), face, finger, actions);
  });
  table("reports-body", state.sessions, 5, "No sessions recorded yet.", (tr, s) => {
    const status = cell(""); status.append(badge(s.active ? "Open" : "Closed", !!s.active));
    const downloads = cell(""), links = document.createElement("div"); links.className = "download-links";
    ["xlsx", "csv"].forEach(format => { const link = document.createElement("a"); link.href = `/api/reports/${s.id}.${format}`; link.textContent = format === "xlsx" ? "Excel" : "CSV"; links.append(link); });
    downloads.append(links); tr.append(cell(s.subject), cell(s.class_name), cell(timestamp(s.started_at)), status, downloads);
  });
  const identity = id => state.students.find(s => s.id === id)?.roll || (id ? `Unknown (${id})` : "—");
  table("activity-body", state.attempts, 5, "No verification attempts yet.", (tr, r) => {
    const outcome = cell(""); outcome.append(badge(attemptLabels[r.outcome] || pretty(r.outcome), r.outcome === "accepted", r.outcome !== "accepted"));
    tr.append(cell(timestamp(r.created_at)), cell(r.session_id || "—"), cell(identity(r.face_id)), cell(identity(r.fingerprint_id)), outcome);
  });
  refreshSubjectAttendance(state);
}
async function refresh() {
  if (polling) return;
  polling = true;
  try {
    render(await api("/api/state"));
    if (statusError && $("error").textContent === statusError) $("error").hidden = true;
    statusError = null;
    refreshPreview();
  } catch (error) {
    statusError = error.name === "TimeoutError" ? "Station status timed out. Retrying…" : error.message;
    showError(statusError);
  } finally { polling = false; }
}
function hidePreview() {
  if (cameraUrl) {
    URL.revokeObjectURL(cameraUrl);
    cameraUrl = null;
    $("preview").removeAttribute("src");
  }
  $("preview").hidden = true;
  $("camera-placeholder").hidden = false;
}
async function refreshPreview() {
  if (mode === "simulation" || current.job.status !== "running") {
    previewRequest = null;
    hidePreview();
    return;
  }
  if (previewRequest) return;
  const request = fetch("/api/camera.jpg", { signal: AbortSignal.timeout(2000) });
  previewRequest = request;
  try {
    const response = await request;
    const blob = response.status === 200 ? await response.blob() : null;
    if (previewRequest !== request) return;
    if (!blob) {
      hidePreview();
      return;
    }
    if (cameraUrl) URL.revokeObjectURL(cameraUrl);
    cameraUrl = URL.createObjectURL(blob);
    $("preview").src = cameraUrl;
    $("preview").hidden = false;
    $("camera-placeholder").hidden = true;
  } catch {
    if (previewRequest === request) hidePreview();
  } finally {
    if (previewRequest === request) previewRequest = null;
  }
}
function scan(continuous) {
  const payload = { kind: "attendance", continuous };
  if (mode === "simulation") payload.sim_face = Number($("sim-face").value) || null;
  if (mode !== "raspberry_pi") payload.sim_fingerprint = Number($("sim-finger").value) || null;
  action("/api/jobs", payload);
}
const navigationLinks = [...$("dashboard-nav").querySelectorAll("a")];
function updateNavigation() {
  const currentLink = navigationLinks.find(link => link.hash === location.hash) || navigationLinks[0];
  for (const link of navigationLinks) {
    if (link === currentLink) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", updateNavigation);
updateNavigation();
$("session-form").addEventListener("submit", async event => { event.preventDefault(); await action("/api/sessions", Object.fromEntries(new FormData(event.target))); });
$("student-form").addEventListener("submit", async event => { event.preventDefault(); if (await action("/api/students", Object.fromEntries(new FormData(event.target)))) event.target.reset(); });
$("summary-class").addEventListener("change", () => refreshSubjectAttendance(current));
$("summary-subject").addEventListener("change", () => refreshSubjectAttendance(current));
$("close-session").addEventListener("click", () => action("/api/sessions/close", {}));
$("scan-once").addEventListener("click", () => scan(false)); $("scan-loop").addEventListener("click", () => scan(true));
$("stop-job").addEventListener("click", () => action("/api/jobs/cancel", {}));
$("device-test").addEventListener("click", () => action("/api/jobs", {kind:"diagnostics"}));
$("sim-inputs").hidden = mode === "raspberry_pi"; $("sim-face-field").hidden = mode !== "simulation";
text("camera-label", mode === "simulation" ? "Simulated Capture" : mode === "laptop" ? "Laptop Webcam" : "Pi Camera");
if (mode === "simulation") text("enrollment-note", "Enrollment creates simulated faces and fingerprints in this profile.");
if (mode === "laptop") text("enrollment-note", "Use the laptop webcam to enroll faces. Fingerprint enrollment uses simulated results.");
refresh(); setInterval(refresh, 700);
