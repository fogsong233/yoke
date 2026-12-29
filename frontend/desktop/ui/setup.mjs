import jsQR from "jsqr";
import { decode, request, selectMode } from "./pairing.mjs";

const { invoke } = window.__TAURI__.core;
const byId = (id) => document.getElementById(id);
const form = byId("setup");
const video = byId("video");
const error = byId("error");
const labels = {
  setup: "设置这台设备",
  online: "服务在线",
  connecting: "正在连接中心",
  starting: "正在启动…",
  stopped: "已停止",
  failed: "服务启动失败",
  invalid: "请检查配置",
  unsafe: "已阻止不安全的监听地址",
};
let current;
let scanning = false;
let install = null;
let busy = false;
let choosing = false;

function display(status) {
  if (current && Object.keys(status).every((key) => current[key] === status[key])) return;
  current = status;
  byId("version").textContent = status.version;
  const storage = !status.bound || choosing;
  byId("storage").hidden = !storage;
  byId("cancel").hidden = !status.bound;
  byId("location").hidden = storage;
  byId("title").textContent = storage ? "选择数据目录" : labels[status.phase];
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
      online: status.execute
        ? "这台设备可执行任务，也可登录 Studio 进行控制。"
        : "仅运行本地中心。",
      connecting: "正在自动重连。请检查网络和中心的设备注册状态。",
      failed: "请检查是否有其他进程正在使用该目录，或检查随包运行环境后重新启动。",
      unsafe: "该配置允许外部访问且没有登录认证。请配置登录认证或改为仅监听本机。",
    }[status.phase] ?? "";
  byId("folder").textContent = "数据目录  " + status.folder;
  byId("paths").textContent = [
    "配置文件  " + status.config_path,
    status.install_dir && "安装目录  " + status.install_dir,
  ]
    .filter(Boolean)
    .join("\n");
  byId("toggle").textContent = status.running ? "停止服务" : "启动服务";
  byId("studio").disabled = !status.origin;
  byId("screen").hidden = !status.execute;
  byId("emergency").hidden = !status.execute;
  byId("desktop").checked = status.desktop;
  byId("login").hidden = typeof status.service !== "boolean";
  byId("service").checked = Boolean(status.service);
  error.textContent =
    status.phase === "invalid"
      ? !status.bound || status.configured
        ? "请检查配置路径、访问权限和文件内容。"
        : "请检查地址、设备 ID 和令牌，远程中心须使用 HTTPS。"
      : "";
}

async function refresh() {
  display(await invoke("status"));
}

async function action(command, args) {
  if (busy) return;
  busy = true;
  error.textContent = "";
  try {
    await invoke(command, args);
    await refresh();
  } catch (e) {
    await refresh().catch(() => {});
    error.textContent = String(e);
  } finally {
    busy = false;
  }
}

function fill(value) {
  const pairing = decode(value);
  for (const [key, text] of Object.entries(pairing)) form.elements[key].value = text;
  error.textContent = "";
  stopCamera();
}

function stopCamera() {
  scanning = false;
  video.srcObject?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  video.hidden = true;
  byId("camera").textContent = "扫码";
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
    error.textContent = "请粘贴完整的配对码。";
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
    error.textContent = "未识别到有效的配对二维码。";
  } finally {
    bitmap?.close();
    event.target.value = "";
  }
};
byId("camera").onclick = async () => {
  if (scanning) return stopCamera();
  scanning = true;
  byId("camera").textContent = "停止扫码";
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
    error.textContent = "扫码失败，请检查摄像头权限或选择二维码图片。";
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
    error.textContent = String(e);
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
  error.textContent = "";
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
    error.textContent = String(e);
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
  error.textContent = "";
  try {
    const receipt = await invoke("desktop", { enabled });
    checkbox.checked = current.desktop = receipt.enabled;
    if (receipt.outcome === "save_failed" && !enabled && !receipt.enabled)
      error.textContent = "已停止桌面共享，保存配置失败。重启前请检查配置文件。";
    else if (receipt.outcome !== "applied")
      error.textContent = "桌面权限更改失败，请检查配置和运行环境。";
  } catch (e) {
    await refresh().catch(() => {});
    error.textContent = String(e);
  } finally {
    busy = checkbox.disabled = false;
  }
};
byId("quit").onclick = () => action("quit");
byId("updates").onclick = async () => {
  const button = byId("updates");
  button.disabled = true;
  try {
    const result = await invoke("update", { install });
    install = result.version ?? null;
    byId("release").textContent = result.message;
    button.textContent =
      install === "managed"
        ? "一键升级并重启"
        : install
          ? "校验并安装 " + result.version
          : "检查更新";
  } catch (e) {
    error.textContent = String(e);
  } finally {
    button.disabled = false;
  }
};
async function poll() {
  try {
    if (!busy) await refresh();
  } catch (e) {
    error.textContent = String(e);
  }
  setTimeout(poll, 800);
}
void poll();
