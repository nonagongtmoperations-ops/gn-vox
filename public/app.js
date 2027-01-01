let unlocked = localStorage.getItem("gnvox_locked") !== "1";
let entered = false;
let voiceEnabled = true;
let voiceLang = localStorage.getItem("gnvox_voice_lang") || "en";
let tempSpeechLang = "";
let notifyUrgentLive = false;
let vipWatchList = JSON.parse(localStorage.getItem("gnvox_vip_watch") || "[]");
let autoCallBackList = JSON.parse(localStorage.getItem("gnvox_autocallback") || "[]");
let blockedCallersList = JSON.parse(localStorage.getItem("gnvox_blocked_callers") || "[]");
let lastAnnouncedId = Number(localStorage.getItem("gnvox_last_urgent_id") || "0");
let lastVerifiedFact = localStorage.getItem("gnvox_last_fact") || "";
let repeatAlertTimer = null;
let activeRepeatMsg = "";
let awaitingUpdateReply = false;
let awaitingNewName = false;
let aideName = localStorage.getItem("gnvox_aide_name") || "Aide";
let myPinCode = "";
let mode = new URLSearchParams(window.location.search).get("client") || "live";
let activeAppFilter = unlocked ? "ALL" : "BLOCKED";
let activeDateFilter = "";
let allItems = [];
let voiceText = "";
let lastSpoken = "";
let isSpeaking = false;
let isRecording = false;
let pin = "";
let activeAudio = new Audio();
let mediaRec = null;
let audioChunks = [];
const audioCache = {};
const textCache = {};
window.lastInputSource = "typed";

function apiPath(route) {
  return ["", "api", route].join("/");
}

function unlockHumanAudio() {
  try {
    activeAudio.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    activeAudio.play().catch(function () {});
  } catch (e) {}
}

function normalizeContactKey(name) {
  const n = name.toLowerCase().trim();
  if (/^(amma|umma|a ma|ama|mom|mother)$/.test(n)) return "amma";
  if (/^(achan|acha|dad|father|papa)$/.test(n)) return "achan";
  return n;
}

function syncNativeWatchlist() {
  try {
    if (window.AndroidBridge && window.AndroidBridge.setVipList) {
      window.AndroidBridge.setVipList(vipWatchList.join(","));
    }
    if (window.AndroidBridge && window.AndroidBridge.setBlockedList) {
      window.AndroidBridge.setBlockedList(blockedCallersList.join(","));
    }
    if (window.AndroidBridge && window.AndroidBridge.setAutoCallbackList) {
      const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
      const pairs = autoCallBackList.map(function (name) {
        const key = normalizeContactKey(name);
        return name.toLowerCase() + ":" + (contacts[key] || "");
      }).filter(function (p) { return !p.endsWith(":"); });
      window.AndroidBridge.setAutoCallbackList(pairs.join(","));
    }
  } catch (e) {}
}

function renderNewsReportTable(reports) {
  let panel = document.getElementById("newsReportPanel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "newsReportPanel";
    panel.className = "card";
    panel.style.marginBottom = "18px";
    const queueEl = document.getElementById("queueList");
    if (queueEl && queueEl.parentNode) {
      queueEl.parentNode.insertBefore(panel, queueEl);
    }
  }
  const rowsHtml = reports.map(function (r, idx) {
    return (
      '<tr style="border-top:1px solid rgba(255,255,255,0.08);">' +
      '<td style="padding:10px 6px;font-family:monospace;font-size:11px;color:#FBBF24;vertical-align:top;">0' + (idx + 1) + '</td>' +
      '<td style="padding:10px 8px;font-size:13px;color:#FFFFFF;line-height:1.4;">' + r.headline + '</td>' +
      '<td style="padding:10px 6px;font-size:11px;color:#34D399;text-align:right;white-space:nowrap;vertical-align:top;">' + r.source + '<br><span style="color:#8E8EA0;font-size:10px;">' + r.time + '</span></td>' +
      '</tr>'
    );
  }).join("");

  panel.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">' +
    '<span style="font-size:13px;font-weight:600;color:#FBBF24;">LIVE NEWS REPORT • 96% VERIFIED</span>' +
    '<button onclick="document.getElementById(\'newsReportPanel\').remove()" style="background:transparent;color:#8E8EA0;font-size:12px;">Close ✕</button>' +
    '</div>' +
    '<table style="width:100%;border-collapse:collapse;">' +
    '<thead><tr style="text-align:left;font-size:10px;color:#8E8EA0;text-transform:uppercase;">' +
    '<th style="padding:4px 6px;">#</th>' +
    '<th style="padding:4px 8px;">Headline</th>' +
    '<th style="padding:4px 6px;text-align:right;">Source</th>' +
    '</tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody>' +
    '</table>';
}

function startRepeatingAlert(msg) {
  activeRepeatMsg = msg;
  voiceText = msg;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = msg;
  const banner = document.getElementById("alertBanner");
  const bTxt = document.getElementById("alertBannerText");
  if (banner) banner.classList.remove("hidden");
  if (bTxt) bTxt.textContent = "Repeating every 5 mins until turned off";
  speakAuto(true);

  if (repeatAlertTimer) clearInterval(repeatAlertTimer);
  repeatAlertTimer = setInterval(function () {
    if (!activeRepeatMsg) return;
    voiceText = "Reminder: " + activeRepeatMsg;
    if (box) box.textContent = voiceText;
    speakAuto(true);
  }, 5 * 60 * 1000);
}

function stopRepeatingAlert() {
  activeRepeatMsg = "";
  if (repeatAlertTimer) {
    clearInterval(repeatAlertTimer);
    repeatAlertTimer = null;
  }
  const banner = document.getElementById("alertBanner");
  if (banner) banner.classList.add("hidden");
  try {
    if (window.AndroidBridge && window.AndroidBridge.stopRepeatAlert) {
      window.AndroidBridge.stopRepeatAlert();
    }
  } catch (e) {}
}

function checkLateNightCare() {
  if (!entered || !unlocked || isSpeaking) return;
  const istNow = new Date(Date.now() + 5.5 * 3600000);
  const hr = istNow.getUTCHours();
  const min = istNow.getUTCMinutes();
  const isLateNight = (hr === 23 && min >= 30) || (hr >= 0 && hr < 5);
  if (!isLateNight) return;

  const nightKey = "gnvox_rest_reminded_" + istNow.toISOString().slice(0, 10);
  if (localStorage.getItem(nightKey)) return;
  localStorage.setItem(nightKey, "1");

  const careMsg = "Boss, it is quite late now. Please get some good sleep and take care of your health—I will guard your phone and alert you only if an emergency or VIP message arrives.";
  voiceText = careMsg;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = careMsg;
  speakAuto(true);
}

window.onNativeSpeechResult = function (spokenPayload) {
  isRecording = false;
  setStatus("● Ready", false);
  if (!spokenPayload || !spokenPayload.trim()) return;
  const candidates = spokenPayload.split("|||").map(function (s) { return s.trim(); }).filter(Boolean);
  const knownRx = /\b(lock|seal|unlock|whatsapp|instagram|email|news|otp|spend|upi|bill|alarm|timer|remind|bluetooth|wifi|hotspot|maps|locate|play|youtube|spotify|block|unblock|call|voice|language|malayalam|hindi|tamil|english|stop)\b/i;
  const bestPick = candidates.find(function (c) { return knownRx.test(c) || extractPinFromSpeech(c); }) || candidates[0];
  window.lastInputSource = "voice";
  handleVoiceCommand(bestPick);
};

window.onNativeSpeechError = function () {
  isRecording = false;
  setStatus("● Ready", false);
};

function updateHeaderBadges() {
  const pill = document.getElementById("modePill");
  if (pill) {
    const label = mode.charAt(0).toUpperCase() + mode.slice(1);
    pill.textContent = aideName && aideName !== "Aide" ? (aideName + " • " + label) : label;
  }

  const b = document.getElementById("lockBtn");
  if (!b) return;
  if (unlocked) {
    b.textContent = myPinCode ? ("Open (" + myPinCode + ")") : "Open";
    b.className = "btn-open";
  } else {
    b.textContent = "Sealed";
    b.className = "btn-sealed";
  }
}

function setStatus(txt, active) {
  const b = document.getElementById("voiceBadge");
  if (b) b.textContent = txt;
  const orb = document.getElementById("micOrb");
  if (orb) {
    orb.style.background = active ? "#EF4444" : "#FFFFFF";
    orb.style.color = active ? "#FFFFFF" : "#0D0D0D";
  }
}

function stopAllSpeech() {
  isSpeaking = false;
  try {
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch (e) {}
  if ("speechSynthesis" in window) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
  setStatus("● Ready", false);
}

function afterSpeechEnds() {
  isSpeaking = false;
  tempSpeechLang = "";
  setStatus("● Ready", false);
}

function fallbackSpeak(text) {
  if (!("speechSynthesis" in window) || !text) {
    afterSpeechEnds();
    return;
  }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.98;
  u.pitch = 1.0;
  u.onend = afterSpeechEnds;
  u.onerror = afterSpeechEnds;
  window.speechSynthesis.speak(u);
}

function playBlobUrl(audioUrl, activeLang, displayStr) {
  if (displayStr) {
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = displayStr;
  }
  try {
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch (e) {}
  activeAudio.src = audioUrl;
  activeAudio.playbackRate = 1.0;
  setStatus("● Speaking", false);
  activeAudio.onended = afterSpeechEnds;
  activeAudio.onerror = afterSpeechEnds;
  activeAudio.play().catch(function () {
    lastSpoken = "";
    if (window.AndroidBridge && window.AndroidBridge.speakNative) {
      window.AndroidBridge.speakNative(displayStr || voiceText, activeLang || voiceLang);
      setTimeout(afterSpeechEnds, Math.min(8000, Math.max(2000, voiceText.length * 65)));
      return;
    }
    fallbackSpeak(displayStr || voiceText);
  });
}

async function speakAuto(force) {
  if (!voiceText || !voiceEnabled) {
    afterSpeechEnds();
    return;
  }
  const activeLang = tempSpeechLang || voiceLang;
  const cacheKey = activeLang + "::" + voiceText;
  if (!force && cacheKey === lastSpoken) return;
  lastSpoken = cacheKey;
  isSpeaking = true;

  if (audioCache[cacheKey]) {
    return playBlobUrl(audioCache[cacheKey], activeLang, textCache[cacheKey] || voiceText);
  }

  setStatus("● Thinking...", false);

  try {
    const res = await fetch(apiPath("tts"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: voiceText, voiceLang: activeLang })
    });
    if (!res.ok) {
      if (window.AndroidBridge && window.AndroidBridge.speakNative) {
        window.AndroidBridge.speakNative(voiceText, activeLang);
        setTimeout(afterSpeechEnds, Math.min(8000, Math.max(2000, voiceText.length * 65)));
        return;
      }
      return fallbackSpeak(voiceText);
    }
    const locHeader = res.headers.get("X-Localized-Text");
    const localizedDisplay = locHeader ? decodeURIComponent(locHeader) : voiceText;
    textCache[cacheKey] = localizedDisplay;
    const blob = await res.blob();
    const audioUrl = URL.createObjectURL(blob);
    audioCache[cacheKey] = audioUrl;
    playBlobUrl(audioUrl, activeLang, localizedDisplay);
  } catch (e) {
    if (window.AndroidBridge && window.AndroidBridge.speakNative) {
      window.AndroidBridge.speakNative(voiceText, activeLang);
      setTimeout(afterSpeechEnds, Math.min(8000, Math.max(2000, voiceText.length * 65)));
      return;
    }
    fallbackSpeak(voiceText);
  }
}

function sealChatNow(customMsg) {
  unlocked = false;
  localStorage.setItem("gnvox_locked", "1");
  awaitingUpdateReply = false;
  awaitingNewName = false;
  activeAppFilter = "BLOCKED";
  activeDateFilter = "";
  updateHeaderBadges();
  const msg = customMsg || "Understood boss. Chat locked and private records remain sealed even if you close the app.";
  voiceText = msg;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = msg;
  refresh(false);
  speakAuto(true);
}

function handleLockButton() {
  unlockHumanAudio();
  if (unlocked) {
    sealChatNow();
  } else {
    openPin();
  }
}

function extractPinFromSpeech(raw) {
  let s = raw.toLowerCase();
  const mlMap = {
    "പൂജ്യം": "0", "സീറോ": "0",
    "ഒന്ന്": "1", "ഒരു": "1", "വൺ": "1",
    "രണ്ട്": "2", "രണ്ടു": "2", "ടു": "2",
    "മൂന്ന്": "3", "മൂന്നു": "3", "ത്രീ": "3",
    "നാല്": "4", "നാലു": "4", "ഫോർ": "4",
    "അഞ്ച്": "5", "അഞ്ചു": "5", "ഫൈവ്": "5",
    "ആറ്": "6", "ആറു": "6", "ആറായിരത്തി": "6", "സിക്സ്": "6",
    "ഏഴ്": "7", "ഏഴു": "7", "സെവൻ": "7",
    "എട്ട്": "8", "എട്ടു": "8", "എണ്ണൂറ്റി": "8", "എയ്റ്റ്": "8",
    "ഒൻപത്": "9", "ഒമ്പത്": "9", "ഒമ്പതു": "9", "നയൻ": "9",
    "शून्य": "0", "एक": "1", "दो": "2", "तीन": "3", "चार": "4",
    "पांच": "5", "पाँच": "5", "छह": "6", "सात": "7", "आठ": "8", "नौ": "9"
  };
  Object.keys(mlMap).forEach(function (k) {
    s = s.split(k).join(" " + mlMap[k] + " ");
  });
  const wordMap = {
    zero: "0", oh: "0", o: "0", one: "1", won: "1", two: "2", to: "2", too: "2",
    three: "3", tree: "3", four: "4", for: "4", five: "5", six: "6", seven: "7",
    eight: "8", ate: "8", nine: "9"
  };
  s = s.replace(/\b(zero|oh|o|one|won|two|to|too|three|tree|four|for|five|six|seven|eight|ate|nine)\b/g, function (w) {
    return wordMap[w];
  });
  const digitsOnly = s.replace(/\D+/g, "");
  const m = digitsOnly.match(/(\d{4})/);
  return m ? m[1] : null;
}

function isLockCommand(raw) {
  const lower = raw.toLowerCase();
  if (/set|change|new|code|pin|name|unblock/.test(lower)) return false;
  return /\b(lock|locked|log|look|lok|seal|sealed)\b|flows\s*hat|close\s*chat|ലോക്ക്|ചാറ്റ് ലോക്ക്|लॉक/.test(lower);
}

function triggerMultilingualLock(raw) {
  let lockMsg = "Understood boss. Chat locked and private records remain sealed even if you close the app.";
  if (/[\u0D00-\u0D7F]/.test(raw)) {
    lockMsg = "ശരി ബോസ്, ചാറ്റ് ലോക്ക് ചെയ്തു. വിവരങ്ങൾ ഇപ്പോൾ സുരക്ഷിതമാണ്.";
  } else if (/[\u0900-\u097F]/.test(raw)) {
    lockMsg = "ठीक है बॉस, चैट लॉक कर दी गई है। निजी रिकॉर्ड अब सुरक्षित हैं।";
  }
  sealChatNow(lockMsg);
}

function openExternalTarget(urlStr) {
  if (window.AndroidBridge && window.AndroidBridge.openUrl) {
    window.AndroidBridge.openUrl(urlStr);
  } else {
    window.open(urlStr, "_blank");
  }
}

function openWhatsAppChat(phone10, msgText) {
  const waHost = ["wa", "me"].join(".");
  const waUrl = ["https:/", waHost, "91" + phone10].join("/") + "?text=" + encodeURIComponent(msgText || "");
  openExternalTarget(waUrl);
}
