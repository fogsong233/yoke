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
};
let current;
let scanning = false;
let install = null;
let busy = false;

function display(status) {
  if (current && Object.keys(status).every((key) => current[key] === status[key])) return;
  current = status;
  byId("version").textContent = status.version;
  byId("title").textContent = labels[status.phase];
  byId("title").dataset.phase = status.phase;
  form.hidden = !["setup", "invalid"].includes(status.phase) || status.configured;
  byId("status").hidden = !form.hidden || (!status.configured && status.phase !== "failed");
  byId("reset").hidden = !status.configured;
  if (form.hidden && status.phase !== "starting") {
    stopCamera();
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
      failed: "请检查随包运行环境和本机数据目录，再重新启动。",
    }[status.phase] ?? "";
  byId("folder").textContent = status.folder;
  byId("toggle").textContent = status.running ? "停止服务" : "启动服务";
  byId("studio").disabled = !status.origin;
  byId("screen").hidden = !status.execute;
  byId("desktop").checked = status.desktop;
  byId("login").hidden = typeof status.service !== "boolean";
  byId("service").checked = Boolean(status.service);
  error.textContent = status.fault
    ? "无法更新桌面授权，请检查配置文件。"
    : status.phase === "invalid"
      ? "请检查地址、设备 ID 和令牌，远程中心须使用 HTTPS。"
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
byId("reset").onclick = () => {
  byId("confirm").returnValue = "cancel";
  byId("confirm").showModal();
};
byId("confirm").onclose = (event) => {
  if (event.target.returnValue === "archive") void action("archive");
};
byId("service").onchange = (event) => {
  const enabled = event.target.checked;
  event.target.checked = current.service;
  void action("service", { enabled });
};
byId("desktop").onchange = (event) => {
  const enabled = event.target.checked;
  event.target.checked = current.desktop;
  void action("desktop", { enabled });
};
byId("quit").onclick = () => action("quit");
byId("updates").onclick = async () => {
  const button = byId("updates");
  button.disabled = true;
  try {
    const result = await invoke("update", { install });
    install = result.version ?? null;
    byId("release").textContent = result.message;
    button.textContent = install ? "校验并安装 " + result.version : "检查更新";
  } catch (e) {
    error.textContent = String(e);
  } finally {
    button.disabled = false;
  }
};
async function poll() {
  try {
    await refresh();
  } catch (e) {
    error.textContent = String(e);
  }
  setTimeout(poll, 800);
}
void poll();
