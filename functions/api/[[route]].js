let unlocked = false;
let entered = false;
let mode = new URLSearchParams(window.location.search).get("client") || "clinic";
let activeTab = "VERIFIED";
let allItems = [];
let voiceText = "";
let lastSpoken = "";
let pin = "";
let activeAudio = null;
let rec = null;
let isSpeaking = false;
let silenceTimer = null;
let lastTranscript = "";
const audioCache = {};

const micLangs = [
  { code: "en-IN", label: "Mic: English (Tap to switch ML / HI)" },
  { code: "ml-IN", label: "Mic: മലയാളം (Tap to switch HI / EN)" },
  { code: "hi-IN", label: "Mic: हिन्दी (Tap to switch EN / ML)" }
];
let langIdx = 0;

function apiPath(route) {
  return ["", "api", route].join("/");
}

function setStatus(txt, listening) {
  const b = document.getElementById("voiceBadge");
  if (b) b.textContent = txt;
  const orb = document.getElementById("micOrb");
  if (orb) {
    orb.className = listening
      ? "w-14 h-14 rounded-full bg-emerald-400 text-[#0D0D0D] flex items-center justify-center shadow-lg ring-4 ring-emerald-400/25 transition"
      : "w-14 h-14 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center shadow-lg active:scale-95 transition";
  }
}

function resumeMic() {
  isSpeaking = false;
  if (!entered || !rec) return;
  setStatus("● Listening", true);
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
  u.rate = 1.12;
  u.onend = function () { resumeMic(); };
  u.onerror = function () { resumeMic(); };
  window.speechSynthesis.speak(u);
}

function playBlobUrl(audioUrl) {
  pauseMic();
  activeAudio = new Audio(audioUrl);
  setStatus("● Speaking", false);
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

  setStatus("● Thinking...", false);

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
  let s = raw.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  s = s.replace(/\b(twenty\s*five)\b/g, "25").replace(/\b(eighty)\b/g, "80").replace(/\b(hundred|thousand)\b/g, " ");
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
    nine: "9"
  };
  s = s.replace(/\b(zero|oh|o|one|won|two|to|too|three|tree|four|for|five|six|seven|eight|ate|nine)\b/g, function (w) {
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
  if (box) box.textContent = "“" + text + "”";

  const detectedPin = extractPinFromSpeech(text);
  if (detectedPin && !unlocked) {
    await verifyCode(detectedPin);
    return;
  }

  setStatus("● Checking...", false);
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
    setStatus("● Mic Unavailable", false);
    return;
  }
  rec = new SR();
  rec.lang = micLangs[langIdx].code;
  rec.continuous = true;
  rec.interimResults = true;
  rec.onstart = function () {
    setStatus("● Listening", true);
  };
  rec.onresult = function (e) {
    let combined = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      combined += e.results[i][0].transcript;
    }
    const transcript = combined.trim();
    if (!transcript) return;
    lastTranscript = transcript;
    const hint = document.getElementById("micHint");
    if (hint) hint.textContent = "Heard: " + transcript;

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
    }, 1300);
  };
  rec.onerror = function (e) {
    if (e.error === "no-speech" || e.error === "aborted") {
      resumeMic();
    } else {
      setStatus("● Tap Mic (" + e.error + ")", false);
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
  setStatus("● Listening", true);
  if (!rec) {
    startVoiceListener();
  } else {
    try { rec.stop(); } catch (e) {}
    setTimeout(function () {
      try { rec.start(); } catch (err) {}
    }, 200);
  }
}

function cycleMicLang() {
  langIdx = (langIdx + 1) % micLangs.length;
  const hint = document.getElementById("micHint");
  if (hint) hint.textContent = micLangs[langIdx].label;
  if (rec) {
    rec.lang = micLangs[langIdx].code;
    manualMicWake();
  }
}

async function enterApp() {
  entered = true;
  const ov = document.getElementById("entryOverlay");
  if (ov) ov.classList.add("hidden");
  const badge = document.getElementById("voiceBadge");
  if (badge) badge.onclick = manualMicWake;
  const hint = document.getElementById("micHint");
  if (hint) {
    hint.textContent = micLangs[langIdx].label;
    hint.className = "text-[11px] text-[#8E8EA0] cursor-pointer underline";
    hint.onclick = cycleMicLang;
  }

  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(function (t) { t.stop(); });
    } catch (err) {
      setStatus("● Allow Mic", false);
    }
  }
  startVoiceListener();
  speakAuto(true);
}

function toggleMenu() {
  const m = document.getElementById("salesMenu");
  if (m) m.classList.toggle("hidden");
}

function setTab(tab) {
  activeTab = tab;
  ["VERIFIED", "CHANCE", "BLOCKED"].forEach(function (t) {
    const el = document.getElementById("tab" + t);
    if (!el) return;
    if (t === tab) {
      el.className = "pb-2.5 px-4 text-white border-b-2 border-white";
    } else {
      el.className = "pb-2.5 px-4 text-[#8E8EA0]";
    }
  });
  renderItems();
}

function renderItems() {
  const list = document.getElementById("queueList");
  list.innerHTML = "";
  const shown = allItems.filter(function (i) { return i.bucket === activeTab; });

  if (shown.length === 0) {
    const empty = document.createElement("div");
    empty.className = "py-8 text-center text-xs text-[#8E8EA0]";
    empty.textContent = unlocked ? "No records in this view." : "Records sealed until Lock 2 is verified.";
    list.appendChild(empty);
    return;
  }

  shown.forEach(function (item) {
    const dot = item.bucket === "VERIFIED"
      ? "bg-emerald-400"
      : item.bucket === "CHANCE"
        ? "bg-amber-400"
        : "bg-red-400";

    const row = document.createElement("div");
    row.className = "py-3.5 flex items-start justify-between gap-3";

    const left = document.createElement("div");
    left.className = "space-y-1";

    const titleLine = document.createElement("div");
    titleLine.className = "flex items-center gap-2";
    const d = document.createElement("span");
    d.className = "w-2 h-2 rounded-full " + dot;
    const h3 = document.createElement("h3");
    h3.className = "text-sm font-medium text-white";
    h3.textContent = item.title;
    titleLine.appendChild(d);
    titleLine.appendChild(h3);

    const p = document.createElement("p");
    p.className = "text-xs text-[#8E8EA0]";
    p.textContent = item.detail;

    const actions = document.createElement("div");
    actions.className = "flex items-center gap-3 pt-1 text-[11px] text-[#8E8EA0]";
    const proofBtn = document.createElement("button");
    proofBtn.className = "hover:text-white";
    proofBtn.textContent = "Proof";
    proofBtn.onclick = function () { alert(item.proof_receipt); };

    const lockBtn = document.createElement("button");
    lockBtn.className = "hover:text-white";
    lockBtn.textContent = "Verify Lock";
    lockBtn.onclick = function () {
      alert("Locked at " + item.confidence_pct + "%. Challenged 100 times — verified proof never bends.");
    };

    actions.appendChild(proofBtn);
    actions.appendChild(lockBtn);

    left.appendChild(titleLine);
    left.appendChild(p);
    left.appendChild(actions);

    const right = document.createElement("div");
    right.className = "text-right shrink-0 space-y-0.5";
    const pct = document.createElement("div");
    pct.className = "text-xs font-mono font-medium text-white";
    pct.textContent = item.confidence_pct + "%";
    const urg = document.createElement("div");
    urg.className = "text-[10px] text-[#8E8EA0]";
    urg.textContent = "Urg " + item.urgency_pct + "%";
    right.appendChild(pct);
    right.appendChild(urg);

    row.appendChild(left);
    row.appendChild(right);
    list.appendChild(row);
  });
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
    b.textContent = "Unlocked";
    b.className = "px-2.5 py-1 rounded-full text-xs text-emerald-400 bg-emerald-950/50 border border-emerald-800/50";
    closePin();
    activeTab = "VERIFIED";
    setTab("VERIFIED");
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
  const pill = document.getElementById("modePill");
  if (pill) pill.textContent = mode.charAt(0).toUpperCase() + mode.slice(1);

  const query = apiPath("state") + "?unlocked=" + (unlocked ? "1" : "0") + "&mode=" + encodeURIComponent(mode);
  const res = await fetch(query);
  const d = await res.json();
  allItems = d.items || [];
  if (!unlocked) activeTab = "BLOCKED";

  if (forceSpeak || !voiceText) {
    voiceText = d.voice;
    document.getElementById("voiceBox").textContent = d.voice;
  }
  document.getElementById("sleepBtn").textContent = d.sleepShield ? "Sleep On" : "Sleep Off";
  if (forceSpeak) speakAuto(true);
  setTab(activeTab);
}

function setMode(m) {
  mode = m;
  toggleMenu();
  refresh(true);
}

async function testBurst(level) {
  mode = "live";
  toggleMenu();
  if (level === "50") {
    await fetch(apiPath("webhook/notify"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client: "live", app: "WhatsApp", sender: "Ramesh Kumar", text: "Are you free? Call me" })
    });
    activeTab = "CHANCE";
  } else {
    for (let i = 0; i < 3; i++) {
      await fetch(apiPath("webhook/notify"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client: "live", app: "WhatsApp", sender: "Amma (Family VIP)", text: "Call me urgent" })
      });
    }
    activeTab = "VERIFIED";
  }
  refresh(true);
}

function copyText() {
  navigator.clipboard.writeText(voiceText);
  setStatus("● Copied", false);
}

function shareWhatsApp() {
  const waHost = ["wa", "me"].join(".");
  const waUrl = ["https:/", waHost].join("/") + "?text=" + encodeURIComponent(voiceText);
  window.open(waUrl, "_blank");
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
  document.getElementById("voiceBox").textContent = d.msg;
  speakAuto(true);
  if (!override && confirm(d.msg + "\n\nTap OK only if you need a stamped NON-VERIFIED DEMO record.")) {
    runGuard(true);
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
  b.className = "py-2.5 rounded-xl bg-[#212121] hover:bg-[#2A2A2A] text-white";
  b.onclick = function () { tapKey(k); };
  document.getElementById("pad").appendChild(b);
});

refresh(false);
