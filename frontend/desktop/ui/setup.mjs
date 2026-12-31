import jsQR from "jsqr";
import { chooseLanguage, errorText, locale, preference, t, translatePage } from "./i18n";
import { decode, request, selectMode } from "./pairing.mjs";

const { invoke } = window.__TAURI__.core;
const byId = (id) => document.getElementById(id);
const form = byId("setup");
const video = byId("video");
const error = byId("error");
let current;
let scanning = false;
let updateStatus;
let install = null;
let errorCode;
let busy = false;
let choosing = false;

function display(status, force = false) {
  if (!force && current && Object.keys(status).every((key) => current[key] === status[key])) return;
  current = status;
  byId("version").textContent = status.version;
  const storage = !status.bound || choosing;
  byId("storage").hidden = !storage;
  byId("cancel").hidden = !status.bound;
  byId("location").hidden = storage;
  byId("title").textContent = t(storage ? "chooseDirectory" : status.phase);
  byId("title").dataset.phase = status.phase;
  form.hidden =
    storage || !["setup", "invalid", "stopped"].includes(status.phase) || status.configured;
  byId("status").hidden =
    storage || !form.hidden || (!status.configured && status.phase !== "failed");
  if (form.hidden) stopCamera();
  if (!storage && status.configured) {
    form.reset();
    selectMode(form);
  }
  byId("summary").textContent = [status.origin, status.id].filter(Boolean).join(" · ");
  byId("detail").textContent =
    {
      online: status.execute ? t("hostOnline") : t("centerOnline"),
      connecting: t("reconnecting"),
      failed: t("failedDetail"),
      unsafe: t("unsafeDetail"),
    }[status.phase] ?? "";
  byId("folder").textContent = t("dataPath", { path: status.folder });
  byId("paths").textContent = [
    t("configPath", { path: status.config_path }),
    status.install_dir && t("installPath", { path: status.install_dir }),
  ]
    .filter(Boolean)
    .join("\n");
  byId("toggle").textContent = t(status.running ? "stopService" : "startService");
  byId("studio").disabled = !status.origin;
  byId("screen").hidden = !status.execute;
  byId("emergency").hidden = !status.execute;
  byId("desktop").checked = status.desktop;
  byId("login").hidden = typeof status.service !== "boolean";
  byId("service").checked = Boolean(status.service);
  showError(
    status.phase === "invalid"
      ? !status.bound || status.configured
        ? "invalidConfig"
        : "invalidPairing"
      : undefined,
  );
}

async function refresh() {
  display(await invoke("status"));
}

async function action(command, args) {
  if (busy) return;
  busy = true;
  showError();
  try {
    await invoke(command, args);
    await refresh();
  } catch (e) {
    await refresh().catch(() => {});
    showError(e);
  } finally {
    busy = false;
  }
}

function fill(value) {
  const pairing = decode(value);
  for (const [key, text] of Object.entries(pairing)) form.elements[key].value = text;
  showError();
  stopCamera();
}

function stopCamera() {
  scanning = false;
  video.srcObject?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  video.hidden = true;
  byId("camera").textContent = t("scan");
}

function read(source, width, height) {
  const scale = Math.min(1, 1200 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data.data, data.width, data.height)?.data;
}

byId("paste").oninput = (event) => {
  if (!event.target.value.trim()) return;
  try {
    fill(event.target.value);
  } catch {
    showError("fullPairing");
  } finally {
    event.target.value = "";
  }
};
byId("image").onclick = () => byId("file").click();
byId("file").onchange = async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    fill(read(bitmap, bitmap.width, bitmap.height));
  } catch {
    showError("invalidQr");
  } finally {
    bitmap?.close();
    event.target.value = "";
  }
};
byId("camera").onclick = async () => {
  if (scanning) return stopCamera();
  scanning = true;
  byId("camera").textContent = t("stopScan");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    if (!scanning) return stream.getTracks().forEach((track) => track.stop());
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    while (scanning && video.srcObject === stream) {
      const value = read(video, video.videoWidth, video.videoHeight);
      if (value) fill(value);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  } catch {
    stopCamera();
    showError("cameraFailed");
  }
};
document.onvisibilitychange = () => {
  if (document.hidden) stopCamera();
};
window.onblur = stopCamera;
form.onchange = (event) => {
  if (["mode", "execute"].includes(event.target.name)) {
    stopCamera();
    selectMode(form);
  }
};
form.onsubmit = (event) => {
  event.preventDefault();
  stopCamera();
  void action("start", { setup: request(form) });
};
byId("studio").onclick = () => action("studio");
byId("toggle").onclick = () => action(current.running ? "stop" : "start");
byId("restart").onclick = () => action("restart");
const directory = byId("directory");
async function choose(file) {
  try {
    const path = await invoke("browse", { file });
    if (path) directory.value = path;
  } catch (e) {
    showError(e);
  }
}
byId("browse").onclick = () => choose(false);
byId("config").onclick = () => choose(true);
byId("change").onclick = () => {
  choosing = true;
  directory.value = current.folder;
  current = null;
  void refresh();
};
byId("cancel").onclick = () => {
  choosing = false;
  current = null;
  void refresh();
};
byId("storage").onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  showError();
  try {
    await invoke("bind", {
      folder: directory.value.trim(),
      existing: event.submitter?.id !== "create",
    });
    form.reset();
    selectMode(form);
    choosing = false;
    current = null;
    await refresh();
  } catch (e) {
    choosing = false;
    current = null;
    await refresh().catch(() => {});
    showError(e);
  } finally {
    busy = false;
  }
};
byId("service").onchange = (event) => {
  const enabled = event.target.checked;
  event.target.checked = current.service;
  void action("service", { enabled });
};
byId("desktop").onchange = async (event) => {
  const checkbox = event.target;
  const enabled = checkbox.checked;
  checkbox.checked = current.desktop;
  if (busy) return;
  busy = checkbox.disabled = true;
  showError();
  try {
    const receipt = await invoke("desktop", { enabled });
    checkbox.checked = current.desktop = receipt.enabled;
    if (receipt.outcome === "save_failed" && !enabled && !receipt.enabled)
      showError("desktopSaveFailed");
    else if (receipt.outcome !== "applied") showError("desktopFailed");
  } catch (e) {
    await refresh().catch(() => {});
    showError(e);
  } finally {
    busy = checkbox.disabled = false;
  }
};
byId("quit").onclick = () => action("quit");
byId("updates").onclick = async () => {
  const button = byId("updates");
  button.disabled = true;
  showError();
  try {
    const result = await invoke("update", { install });
    updateStatus = result.kind;
    install = result.version ?? null;
    showUpdate();
  } catch (e) {
    showError(e);
  } finally {
    button.disabled = false;
  }
};
async function poll() {
  try {
    if (!busy) await refresh();
  } catch (e) {
    showError(e);
  }
  setTimeout(poll, 800);
}
function showError(code) {
  errorCode = code;
  error.textContent = code === undefined ? "" : errorText(code);
}

function showUpdate() {
  byId("release").textContent = updateStatus ? t(updateStatus) : "";
  byId("updates").textContent =
    updateStatus === "managedUpdate" && install
      ? t("upgradeRestart", { version: install })
      : install
        ? t("installVersion", { version: install })
        : t("checkUpdates");
}

function applyLanguage() {
  translatePage(document);
  byId("language").value = preference();
  const previousError = errorCode;
  if (current) display(current, true);
  else byId("title").textContent = t("starting");
  if (previousError !== undefined) showError(previousError);
  byId("camera").textContent = t(scanning ? "stopScan" : "scan");
  showUpdate();
  void Promise.resolve(invoke("set_language", { locale: locale() })).catch(showError);
}

byId("language").onchange = (event) => {
  chooseLanguage(event.target.value);
  applyLanguage();
};
window.addEventListener("languagechange", applyLanguage);
applyLanguage();
void poll();
