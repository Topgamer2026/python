// "Send to Watch" email delivery.
//
// The site is also published as a static GitHub Pages build, so there is no
// server process that could send mail. This module sends the workout straight
// from the browser through FormSubmit's keyless AJAX endpoint (no API key and
// no account). A hidden multipart form is used as a fallback: it is the path
// FormSubmit documents for file attachments, and unlike fetch() it is not
// subject to CORS. If neither path works, the caller gets a mailto: link so
// the workout is never lost.

import { getSport } from "./sports.js";
import { sessionToFileInput, encodeWorkoutFile, workoutFilename } from "./workoutFile.js";

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

function goalText(block) {
  const reps = String(block?.reps ?? "");
  if (/^\s*\d+(-\d+)?\s*[x×]/i.test(reps)) return reps;
  return `${block?.sets ?? 1} × ${reps}`;
}

export function watchMailSubject(workout, { completed = false } = {}) {
  const label = getSport(workout?.sport).label;
  return completed
    ? `SwimPlan done: ${label} plan${workout?.title ? ` — ${workout.title}` : ""}`
    : `SwimPlan ${label} plan for your Watch`;
}

export function watchMailBody(workout, share = null, { completed = false, dayIndex = null } = {}) {
  const label = getSport(workout?.sport).label;
  const lines = [
    completed
      ? `Workout finished — Day ${Number(dayIndex) + 1}. Nice work! Your plan is attached again for your records.`
      : `Your ${label.toLowerCase()} workout plan is ready. The .workout files are attached.`,
    "",
  ];
  if (share?.url) lines.push(`Watch link: ${share.url}`, "");
  if (share?.code) lines.push(`Watch code: ${share.code}`, "");
  for (const session of workout?.sessions || []) {
    lines.push(`Day ${session.day}: ${session.title} (${session.estimatedMin} min)`);
    lines.push(`Warm-up: ${session.warmup}`);
    for (const block of session.blocks || []) {
      lines.push(`- ${block.name}: ${goalText(block)}; rest ${block.restSec}s`);
    }
    lines.push(`Cool-down: ${session.cooldown}`, "");
  }
  lines.push(
    "On iPhone: open an attached .workout file in Mail, then Fitness → Add Workout → your Apple Watch.",
    "On the Watch (WiFi/cellular on): open the watch link or type the code at /watch, then enter the intervals in Workout → " + label + " → Custom.",
    "",
    "Tip: open the watch link and tap “Done — email this workout” when you finish, and SwimPlan will email the plan to this address again.",
  );
  return lines.join("\n");
}

// Encode one .workout file per session, using the same browser encoder as the
// download buttons so the emailed bytes are byte-for-byte the same plan.
export function workoutAttachments(workout = {}) {
  return (workout.sessions || []).map((session) => {
    const input = sessionToFileInput(session, {
      name: `${getSport(session.sport).label} — ${session.title}`,
    });
    const { bytes } = encodeWorkoutFile(input);
    return {
      filename: workoutFilename(input.name, session.sport || input.activity),
      bytes: new Uint8Array(bytes),
    };
  });
}

export function mailFormData({ email, workout, share, completed = false, dayIndex = null }) {
  const form = new FormData();
  form.append("email", normalizeEmail(email));
  form.append("_subject", watchMailSubject(workout, { completed }));
  form.append("message", watchMailBody(workout, share, { completed, dayIndex }));
  for (const file of workoutAttachments(workout)) {
    form.append("attachment", new Blob([file.bytes], { type: "application/octet-stream" }), file.filename);
  }
  return form;
}

// Cross-origin form POSTs don't need CORS and can carry multipart files.
// The response lands in a hidden iframe so the page stays put.
function postFormViaIframe(email, form) {
  return new Promise((resolve, reject) => {
    const name = `swimplan-mail-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const iframe = document.createElement("iframe");
    iframe.name = name;
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.display = "none";
    document.body.appendChild(iframe);

    const node = document.createElement("form");
    node.method = "POST";
    node.enctype = "multipart/form-data";
    node.action = `https://formsubmit.co/${encodeURIComponent(email)}`;
    node.target = name;
    for (const [key, value] of form.entries()) {
      const field = document.createElement("input");
      field.type = "hidden";
      field.name = key;
      if (typeof value === "string") {
        field.value = value;
        node.appendChild(field);
      } else if (typeof value?.name === "string") {
        // File part: recreate it on a real file input (hidden inputs can't
        // carry files) using DataTransfer, which all target browsers support.
        const fileField = document.createElement("input");
        fileField.type = "file";
        fileField.name = key;
        const transfer = new DataTransfer();
        transfer.items.add(value);
        fileField.files = transfer.files;
        node.appendChild(fileField);
      }
    }

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      node.remove();
      iframe.remove();
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("The email service did not respond in time.")),
      15000,
    );
    iframe.addEventListener("load", () => finish(resolve, { mode: "form" }), { once: true });
    iframe.addEventListener("error", () => finish(reject, new Error("The email service could not be reached.")), { once: true });
    document.body.appendChild(node);
    try {
      node.submit();
    } catch (err) {
      finish(reject, err);
    }
  });
}

export async function sendWorkoutMail({ email, workout, share, completed = false, dayIndex = null }) {
  const clean = normalizeEmail(email);
  if (!EMAIL_RE.test(clean)) throw new Error("Enter a valid email address.");

  const form = mailFormData({ email: clean, workout, share, completed, dayIndex });
  let relayError = null;
  try {
    const res = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(clean)}`, {
      method: "POST",
      body: form,
      headers: { Accept: "application/json" },
    });
    if (res.ok) return { ok: true, mode: "relay", email: clean };
    relayError = new Error(`Email service returned HTTP ${res.status}`);
  } catch (err) {
    relayError = err;
  }

  try {
    await postFormViaIframe(clean, form);
    return { ok: true, mode: "form", email: clean };
  } catch (err) {
    throw new Error(
      `The workout could not be sent (${relayError?.message || err.message}). Use the mail-app fallback below.`,
    );
  }
}

export function mailtoFallback({ email, workout, share, completed = false, dayIndex = null }) {
  return `mailto:${encodeURIComponent(normalizeEmail(email))}?subject=${encodeURIComponent(watchMailSubject(workout, { completed }))}&body=${encodeURIComponent(watchMailBody(workout, share, { completed, dayIndex }))}`;
}
