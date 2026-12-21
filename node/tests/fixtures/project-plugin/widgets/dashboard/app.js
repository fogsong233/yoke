const counter = document.getElementById("count");
const status = document.getElementById("status");
window.yoke.onPatch(({ data }) => {
  if (data?.count !== undefined) counter.textContent = data.count;
  if (data?.summary) status.textContent = data.summary;
});
document.getElementById("increment").addEventListener("click", () => {
  window.yoke.call("set-count", { step: 2 }).catch((error) => {
    status.textContent = error.message;
  });
});
document.getElementById("chat").addEventListener("click", () => {
  window.yoke.sendChat("Dashboard count: " + counter.textContent).catch((error) => {
    status.textContent = error.message;
  });
});
