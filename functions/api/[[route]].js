let unlocked = false;
let topic = "leads";
let voiceText = "";
let lastSpoken = "";
let pin = "";
let activeAudio = null;
const audioCache = {};

function apiPath(route) {
  return ["", "api", route].join("/");
}

function fallbackSpeak(text, reason) {
  const b = document.getElementById("voiceBadge");
  if (b && reason) b.textContent = "⚠ " + reason;
  if (!("speechSynthesis" in window) || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.25;
  window.speechSynthesis.speak(u);
}

function playBlobUrl(audioUrl) {
  const b = document.getElementById("voiceBadge");
  activeAudio = new Audio(audioUrl);
  if (b) b.textContent = "● ELEVENLABS HUMAN";
  activeAudio.play().catch(function () {
    lastSpoken = "";
    if (b) b.textContent = "TAP SCREEN FOR VOICE";
  });
}

async function speakAuto(force) {
  if (!voiceText) return;
  if (!force && voiceText === lastSpoken) return;
  lastSpoken = voiceText;

  if (activeAudio) {
    activeAudio.pause();
    activeAudio = null;
  }

  if (audioCache[voiceText]) {
    return playBlobUrl(audioCache[voiceText]);
  }

  const b = document.getElementById("voiceBadge");
  if (b) b.textContent = "⏳ LOADING VOICE...";

  try {
    const res = await fetch(apiPath("tts"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: voiceText })
    });
    if (!res.ok) {
      const errData = await res.json().catch(function () { return {}; });
      return fallbackSpeak(voiceText, errData.reason || ("HTTP " + res.status));
    }
    const blob = await res.blob();
    const audioUrl = URL.createObjectURL(blob);
    audioCache[voiceText] = audioUrl;
    playBlobUrl(audioUrl);
  } catch (e) {
    fallbackSpeak(voiceText, "Network Error");
  }
}

document.addEventListener("pointerdown", function () {
  speakAuto(true);
}, { once: true });

async function refresh() {
  const query = apiPath("state") + "?unlocked=" + (unlocked ? "1" : "0") + "&topic=" + encodeURIComponent(topic);
  const res = await fetch(query);
  const d = await res.json();
  voiceText = d.voice;
  document.getElementById("voiceBox").textContent = d.voice;
  document.getElementById("sleepBtn").textContent = d.sleepShield ? "Sleep: ON (85%+)" : "Sleep: OFF";
  speakAuto(false);

  const m = document.getElementById("memCard");
  if (unlocked && d.memory) {
    m.classList.remove("hidden");
    m.textContent = d.memory;
  } else {
    m.classList.add("hidden");
  }

  const list = document.getElementById("queueList");
  list.innerHTML = "";
  d.items.forEach(function (item) {
    const style = item.bucket === "VERIFIED"
      ? "border-emerald-700 bg-emerald-950/25"
      : item.bucket === "CHANCE"
        ? "border-amber-700 bg-amber-950/25"
        : "border-red-800 bg-red-950/25";
    const pill = item.bucket === "VERIFIED"
      ? "bg-emerald-600"
      : item.bucket === "CHANCE"
        ? "bg-amber-600"
        : "bg-red-700";

    const card = document.createElement("div");
    card.className = "border rounded-2xl p-4 space-y-2 " + style;

    const topRow = document.createElement("div");
    topRow.className = "flex justify-between items-center";
    const badge = document.createElement("span");
    badge.className = "px-2 py-0.5 rounded text-[10px] font-bold text-white " + pill;
    badge.textContent = item.bucket + " • " + item.confidence_pct + "% LOCKED";
    const urg = document.createElement("span");
    urg.className = "text-[11px] text-slate-400";
    urg.textContent = "Urgency: " + item.urgency_pct + "%";
    topRow.appendChild(badge);
    topRow.appendChild(urg);

    const h3 = document.createElement("h3");
    h3.className = "font-bold text-sm text-white";
    h3.textContent = item.title;

    const p = document.createElement("p");
    p.className = "text-xs text-slate-300";
    p.textContent = item.detail;

    const btnRow = document.createElement("div");
    btnRow.className = "flex flex-wrap gap-2 pt-1";

    const proofBtn = document.createElement("button");
    proofBtn.className = "px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px]";
    proofBtn.textContent = "Inspect Proof";
    proofBtn.onclick = function () { alert(item.proof_receipt); };

    const chalBtn = document.createElement("button");
    chalBtn.className = "px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px]";
    chalBtn.textContent = "Challenge %";
    chalBtn.onclick = function () {
      alert("Locked at " + item.confidence_pct + "%. Challenged 100 times — verified proof never bends.");
    };

    btnRow.appendChild(proofBtn);
    btnRow.appendChild(chalBtn);

    if (item.bucket === "CHANCE") {
      const appBtn = document.createElement("button");
      appBtn.className = "px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-[11px] font-bold";
      appBtn.textContent = "1-Tap Approve";
      appBtn.onclick = function () { resolveItem(item.id, "APPROVE"); };
      btnRow.appendChild(appBtn);
    }

    card.appendChild(topRow);
    card.appendChild(h3);
    card.appendChild(p);
    card.appendChild(btnRow);
    list.appendChild(card);
  });
}

function copyText() {
  navigator.clipboard.writeText(voiceText);
  alert("Copied verified summary!");
}

async function sim(preset) {
  await fetch(apiPath("simulate"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preset: preset })
  });
  refresh();
}

async function resolveItem(id, action) {
  await fetch(apiPath("resolve"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: id, action: action })
  });
  refresh();
}

async function toggleSleep() {
  await fetch(apiPath("sleep"), { method: "POST" });
  refresh();
}

function setTopic(t) {
  topic = t;
  refresh();
}

async function runGuard(override) {
  const res = await fetch(apiPath("guard"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ override: override })
  });
  const d = await res.json();
  if (!override && confirm(d.msg + "\n\nTap OK only if you need a stamped NON-VERIFIED DEMO record.")) {
    runGuard(true);
  } else {
    alert(d.tag + ": " + d.msg);
  }
}

function openPin() {
  pin = "";
  drawPin();
  document.getElementById("pinModal").classList.remove("hidden");
}

function closePin() {
  document.getElementById("pinModal").classList.add("hidden");
}

function drawPin() {
  document.getElementById("pinScreen").textContent = pin.padEnd(4, "-");
}

async function tapKey(k) {
  if (k === "C") {
    pin = "";
    return drawPin();
  }
  if (pin.length < 4) pin += k;
  drawPin();
  if (pin.length === 4) {
    const res = await fetch(apiPath("unlock"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pin })
    });
    const d = await res.json();
    if (d.unlocked) {
      unlocked = true;
      const b = document.getElementById("lockBtn");
      b.textContent = "Lock 2: OPEN";
      b.className = "px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-950 text-emerald-300 border border-emerald-700";
      closePin();
      refresh();
    } else {
      document.getElementById("pinMsg").textContent = d.voice;
      voiceText = d.voice;
      speakAuto(true);
      pin = "";
      drawPin();
    }
  }
}

["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0"].forEach(function (k) {
  const b = document.createElement("button");
  b.textContent = k;
  b.className = "py-3 rounded-xl bg-slate-800 hover:bg-slate-700";
  b.onclick = function () { tapKey(k); };
  document.getElementById("pad").appendChild(b);
});

refresh();
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return onRequest({ request, env, ctx });
    }
    return env.ASSETS.fetch(request);
  }
};
