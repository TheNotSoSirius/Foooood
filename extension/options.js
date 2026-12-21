const $ = (id) => document.getElementById(id);
async function show() {
  const { adminToken, logLines = [] } = await chrome.storage.local.get(["adminToken", "logLines"]);
  $("token").placeholder = adminToken ? "token saved ✓ (paste a new one to replace it)" : "paste once; stored only in this browser";
  $("log").textContent = logLines.length ? logLines.join("\n") : "(nothing yet)";
}
$("save").onclick = async () => {
  const v = $("token").value.trim();
  if (!/^[A-Za-z0-9_\-.]{16,}$/.test(v)) { $("msg").textContent = "that doesn't look like the token"; return; }
  await chrome.storage.local.set({ adminToken: v });
  $("token").value = "";
  $("msg").textContent = "saved";
  show();
};
$("check").onclick = async () => {
  $("msg").textContent = "checking…";
  await chrome.runtime.sendMessage({ type: "check-now" });
  $("msg").textContent = "done";
  show();
};
chrome.storage.onChanged.addListener(show);
show();
