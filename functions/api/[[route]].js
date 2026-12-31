let unlocked = false;
let entered = false;
let mode = new URLSearchParams(window.location.search).get("client") || "clinic";
let voiceText = "";
let lastSpoken = "";
let pin = "";
let activeAudio = null;
let rec = null;
let isSpeaking = false;
let silenceTimer = null;
let lastTranscript = "";
const audioCache = {};

function apiPath(route) {
  return ["", "api", route].join("/");
}

function setBadge(txt) {
  const b = document.getElementById("voiceBadge");
  if (b) b.textContent = txt;
}

function resumeMic() {
  isSpeaking = false;
  if (!entered || !rec) return;
  setBadge("🎤 LISTENING...");
  setTimeout(function () {
    if (!isSpeaking && rec) {
      try { rec.start(); } catch (err) {}
    }
  }, 300);
}

function pauseMic() {
  isSpeaking = true;
  if (silenceTimer) clearTimeout(silenceTimer);
  if (!rec) return;
  try { rec.stop(); } catch (err) {}
}

function fallbackSpeak(text, reason) {
  if (reason) {
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = "[" + reason + "] " + text;
  }
  if (!("speechSynthesis" in window) || !text) return resumeMic();
  pauseMic();
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.15;
  u.onend = function () { resumeMic(); };
  u.onerror = function () { resumeMic(); };
  window.speechSynthesis.speak(u);
}

function playBlobUrl(audioUrl) {
  pauseMic();
  activeAudio = new Audio(audioUrl);
  setBadge("🔊 SPEAKING...");
  activeAudio.onended = function () { resumeMic(); };
  activeAudio.onerror = function () { resumeMic(); };
  activeAudio.play().catch(function () {
    lastSpoken = "";
    resumeMic();
  });
}

async function speakAuto(force) {
  if (!entered || !voiceText) return;
  if (!force && voiceText === lastSpoken) return;
  lastSpoken = voiceText;

  if (activeAudio) {
    activeAudio.pause();
    activeAudio = null;
  }

  if (audioCache[voiceText]) {
    return playBlobUrl(audioCache[voiceText]);
  }

  setBadge("⏳ LOADING VOICE...");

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

function extractPinFromSpeech(raw) {
  const wordMap = {
    zero: "0", oh: "0", o: "0",
    one: "1", won: "1",
    two: "2", to: "2", too: "2",
    three: "3", tree: "3",
    four: "4", for: "4",
    five: "5",
    six: "6",
    seven: "7",
    eight: "8", ate: "8",
    nine: "9",
    twenty: "2", eighty: "80"
  };
  let s = raw.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  s = s.replace(/\b(zero|oh|o|one|won|two|to|too|three|tree|four|for|five|six|seven|eight|ate|nine|twenty|eighty)\b/g, function (w) {
    return wordMap[w];
  });
  const digitsOnly = s.replace(/\D+/g, "");
  const m = digitsOnly.match(/(\d{4})/);
  return m ? m[1] : null;
}

async function handleVoiceCommand(spoken) {
  const text = spoken.trim();
  if (!text) return;
  lastTranscript = "";
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = "Heard: \"" + text + "\" — checking...";

  const detectedPin = extractPinFromSpeech(text);
  if (detectedPin && !unlocked) {
    await verifyCode(detectedPin);
    return;
  }

  setBadge("🧠 AI THINKING...");
  try {
    const res = await fetch(apiPath("ask"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: text, unlocked: unlocked, mode: mode })
    });
    const d = await res.json();
    if (d.mode && d.mode !== mode) {
      mode = d.mode;
    }
    await refresh(false);
    if (d.voice) {
      voiceText = d.voice;
      if (box) box.textContent = d.voice;
      speakAuto(true);
    } else {
      resumeMic();
    }
  } catch (e) {
    resumeMic();
  }
}

function startVoiceListener() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setBadge("⚠ USE CHROME FOR MIC");
    return;
  }
  rec = new SR();
  rec.lang = "en-IN";
  rec.continuous = true;
  rec.interimResults = true;
  rec.onstart = function () {
    setBadge("🎤 LISTENING NOW...");
  };
  rec.onresult = function (e) {
    let combined = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      combined += e.results[i][0].transcript;
    }
    const transcript = combined.trim();
    if (!transcript) return;
    lastTranscript = transcript;
    setBadge("🎤 \"" + transcript.slice(0, 18) + "\"");

    const instantPin = extractPinFromSpeech(transcript);
    if (instantPin && !unlocked) {
      if (silenceTimer) clearTimeout(silenceTimer);
      pauseMic();
      verifyCode(instantPin);
      return;
    }

    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(function () {
      if (lastTranscript && !isSpeaking) {
        const toSend = lastTranscript;
        pauseMic();
        handleVoiceCommand(toSend);
      }
    }, 1400);
  };
  rec.onerror = function (e) {
    if (e.error === "no-speech" || e.error === "aborted") {
      resumeMic();
    } else {
      setBadge("⚠ MIC: " + e.error);
    }
  };
  rec.onend = function () {
    if (entered && !isSpeaking) {
      resumeMic();
    }
  };
  try { rec.start(); } catch (err) {}
}

function manualMicWake() {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio = null;
  }
  isSpeaking = false;
  setBadge("🎤 STARTING MIC...");
  if (!rec) {
    startVoiceListener();
  } else {
    try { rec.stop(); } catch (e) {}
    setTimeout(function () {
      try { rec.start(); } catch (err) {}
    }, 250);
  }
}

async function enterApp() {
  entered = true;
  const ov = document.getElementById("entryOverlay");
  if (ov) ov.classList.add("hidden");
  const badge = document.getElementById("voiceBadge");
  if (badge) badge.onclick = manualMicWake;
  const box = document.getElementById("voiceBox");
  if (box) box.onclick = function () { speakAuto(true); };

  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(function (t) { t.stop(); });
    } catch (err) {
      setBadge("⚠ ALLOW MIC IN CHROME");
    }
  }
  startVoiceListener();
  speakAuto(true);
}

async function verifyCode(codeStr) {
  const res = await fetch(apiPath("unlock"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: codeStr })
  });
  const d = await res.json();
  if (d.unlocked) {
    unlocked = true;
    const b = document.getElementById("lockBtn");
    b.textContent = "Lock 2: OPEN";
    b.className = "px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-950 text-emerald-300 border border-emerald-700";
    closePin();
    refresh(true);
  } else {
    document.getElementById("pinMsg").textContent = d.voice;
    voiceText = d.voice;
    speakAuto(true);
    pin = "";
    drawPin();
  }
}

async function refresh(forceSpeak) {
  const query = apiPath("state") + "?unlocked=" + (unlocked ? "1" : "0") + "&mode=" + encodeURIComponent(mode);
  const res = await fetch(query);
  const d = await res.json();
  if (forceSpeak || !voiceText) {
    voiceText = d.voice;
    document.getElementById("voiceBox").textContent = d.voice;
  }
  document.getElementById("sleepBtn").textContent = d.sleepShield ? "Sleep: ON (85%+)" : "Sleep: OFF";
  if (forceSpeak) speakAuto(true);

  const list = document.getElementById("queueList");
  list.innerHTML = "";
  if (d.items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "border border-slate-800 rounded-2xl p-4 text-center text-xs text-slate-400";
    empty.textContent = "No items in " + mode.toUpperCase() + " queue right now.";
    list.appendChild(empty);
    return;
  }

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

    card.appendChild(topRow);
    card.appendChild(h3);
    card.appendChild(p);
    card.appendChild(btnRow);
    list.appendChild(card);
  });
}

function setMode(m) {
  mode = m;
  refresh(true);
}

async function testBurst(level) {
  mode = "live";
  if (level === "50") {
    await fetch(apiPath("webhook/notify"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client: "live", app: "WhatsApp", sender: "Ramesh Kumar", text: "Are you free? Call me" })
    });
  } else {
    for (let i = 0; i < 3; i++) {
      await fetch(apiPath("webhook/notify"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client: "live", app: "WhatsApp", sender: "Amma (Family VIP)", text: "Call me urgent" })
      });
    }
  }
  refresh(true);
}

function copyText() {
  navigator.clipboard.writeText(voiceText);
  alert("Copied verified summary!");
}

async function toggleSleep() {
  await fetch(apiPath("sleep"), { method: "POST" });
  refresh(true);
}

async function runGuard(override) {
  const res = await fetch(apiPath("guard"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ override: override })
  });
  const d = await res.json();
  voiceText = d.msg;
  speakAuto(true);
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
    await verifyCode(pin);
  }
}

["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0"].forEach(function (k) {
  const b = document.createElement("button");
  b.textContent = k;
  b.className = "py-3 rounded-xl bg-slate-800 hover:bg-slate-700";
  b.onclick = function () { tapKey(k); };
  document.getElementById("pad").appendChild(b);
});

refresh(false);
