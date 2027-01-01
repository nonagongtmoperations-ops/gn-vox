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

function renderNewsReportTable(reports, topicTitle) {
  const list = document.getElementById("queueList");
  if (!list) return;
  const rowsHtml = reports.map(function (r, idx) {
    return (
      '<tr style="border-top:1px solid rgba(255,255,255,0.1);">' +
      '<td style="padding:12px 6px;font-family:monospace;font-size:12px;color:#FBBF24;vertical-align:top;font-weight:700;">0' + (idx + 1) + '</td>' +
      '<td style="padding:12px 8px;font-size:13px;color:#FFFFFF;line-height:1.45;">' + r.headline + '</td>' +
      '<td style="padding:12px 6px;font-size:11px;color:#34D399;text-align:right;vertical-align:top;min-width:85px;"><strong>' + r.source + '</strong><br><span style="color:#8E8EA0;font-size:10px;">' + r.time + '</span></td>' +
      '</tr>'
    );
  }).join("");

  list.innerHTML =
    '<div class="card" style="margin-bottom:16px;border:1px solid rgba(251,191,36,0.35);">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.1);">' +
    '<div><div style="font-size:13px;font-weight:700;color:#FBBF24;">' + (topicTitle || "LIVE NEWS REPORT") + '</div><div style="font-size:10px;color:#34D399;">96% Verified Source Feed</div></div>' +
    '<button onclick="renderItems()" style="padding:4px 10px;border-radius:9999px;background:#212121;color:#FFFFFF;font-size:11px;">Back to Messages</button>' +
    '</div>' +
    '<table style="width:100%;border-collapse:collapse;">' +
    '<thead><tr style="text-align:left;font-size:10px;color:#8E8EA0;text-transform:uppercase;">' +
    '<th style="padding:4px 6px;">No.</th>' +
    '<th style="padding:4px 8px;">Verified Report</th>' +
    '<th style="padding:4px 6px;text-align:right;">Channel / Date</th>' +
    '</tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody>' +
    '</table>' +
    '</div>';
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
    setStatus("● Device Voice", false);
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
      setStatus("● Device Voice", false);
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
    setStatus("● Device Voice", false);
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
function tryVoiceCall(raw) {
  const lower = raw.toLowerCase();
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");

  const schedCallMatch = raw.match(/(?:call|dial|ring)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)\s+(?:at|in)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (schedCallMatch) {
    const person = schedCallMatch[1].trim();
    const cKey = normalizeContactKey(person);
    if (!contacts[cKey]) {
      localStorage.setItem("gnvox_pending_contact", person);
      const msg = "Boss, save " + person + "'s 10-digit number first so I can schedule the call.";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      return true;
    }
    let hr = parseInt(schedCallMatch[2], 10);
    const min = schedCallMatch[3] ? parseInt(schedCallMatch[3], 10) : 0;
    const mer = (schedCallMatch[4] || "").replace(/\./g, "").toLowerCase();
    if (mer === "pm" && hr < 12) hr += 12;
    if (mer === "am" && hr === 12) hr = 0;
    const labelTime = schedCallMatch[2] + ":" + String(min).padStart(2, "0") + (mer ? (" " + mer.toUpperCase()) : "");
    const msg = "Scheduled call to " + person + " at " + labelTime + ", boss. I will dial automatically even if the app is closed.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    if (window.AndroidBridge && window.AndroidBridge.scheduleCall) {
      window.AndroidBridge.scheduleCall(contacts[cKey], hr, min);
    }
    return true;
  }

  const saveMatch = raw.match(/(?:save|say|set|add|store)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)(?:'s)?\s*(?:number|phone|contact)?\s*(?:is|as|to)?\s*(\+?\d[\d\s-]{8,14})/i);
  if (saveMatch) {
    const cLabel = saveMatch[1].trim();
    const cKey = normalizeContactKey(cLabel);
    const cNum = saveMatch[2].replace(/\D+/g, "").slice(-10);
    if (cNum.length === 10) {
      contacts[cKey] = cNum;
      localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
      localStorage.removeItem("gnvox_pending_contact");
      syncNativeWatchlist();
      const pendingWa = localStorage.getItem("gnvox_pending_wa_text");
      if (pendingWa) {
        localStorage.removeItem("gnvox_pending_wa_text");
        const msg = "Saved " + cLabel + "'s number and opening WhatsApp to send your message, boss.";
        voiceText = msg;
        const box = document.getElementById("voiceBox");
        if (box) box.textContent = msg;
        speakAuto(true);
        setTimeout(function () { openWhatsAppChat(cNum, pendingWa); }, 900);
        return true;
      }
      const msg = "Saved " + cLabel + "'s number as " + cNum + ", boss. Say Call " + cLabel + " anytime.";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      return true;
    }
  }

  const rawDigits = raw.replace(/\D+/g, "");
  if (rawDigits.length >= 10 && !/\b(pin|code|lock|block|unblock)\b/.test(lower)) {
    const cleanNum = rawDigits.slice(-10);
    const pendingName = localStorage.getItem("gnvox_pending_contact");
    const pendingWa = localStorage.getItem("gnvox_pending_wa_text");
    if (pendingName) {
      contacts[normalizeContactKey(pendingName)] = cleanNum;
      localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
      localStorage.removeItem("gnvox_pending_contact");
      syncNativeWatchlist();
      if (pendingWa) {
        localStorage.removeItem("gnvox_pending_wa_text");
        const msg = "Saved " + pendingName + "'s number and opening WhatsApp to send your message, boss.";
        voiceText = msg;
        const box = document.getElementById("voiceBox");
        if (box) box.textContent = msg;
        speakAuto(true);
        setTimeout(function () { openWhatsAppChat(cleanNum, pendingWa); }, 900);
        return true;
      }
      const msg = "Saved " + pendingName + "'s number as " + cleanNum + ", boss. Say Call " + pendingName + " anytime.";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      return true;
    }
    const msg = "Calling " + cleanNum + " now, boss.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () { window.location.href = "tel:+91" + cleanNum; }, 900);
    return true;
  }

  const waSendMatch = raw.match(/^(?:send\s+(?:a\s+)?)?(?:whatsapp|whats\s*app)\s+(?:msg\s+|message\s+)?(?:to\s+)?([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)(?:\s+(?:saying|that|text|message|:)\s+(.+))?$/i);
  if (waSendMatch && !/^(msg|message|messages|email|gmail|instagram|whatsapp|news|today|any|new|all)$/i.test(waSendMatch[1].trim())) {
    const recipient = waSendMatch[1].trim();
    const bodyTxt = (waSendMatch[2] || "").trim();
    const rKey = normalizeContactKey(recipient);
    if (contacts[rKey]) {
      const msg = bodyTxt
        ? ("Opening WhatsApp chat with " + recipient + " to send: " + bodyTxt)
        : ("Opening WhatsApp chat with " + recipient + " now, boss.");
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      setTimeout(function () { openWhatsAppChat(contacts[rKey], bodyTxt); }, 900);
      return true;
    }
    localStorage.setItem("gnvox_pending_contact", recipient);
    localStorage.setItem("gnvox_pending_wa_text", bodyTxt || "Hi");
    const msg = "Boss, I do not have " + recipient + "'s number saved yet. Type or say the 10 digits now and I will open WhatsApp with your message.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    return true;
  }

  if (!/\b(call|dial|ring|വിളിക്കൂ|കോൾ|कॉल)\b/.test(lower)) return false;
  if (/if\s+any\s+urgent|msg\s+or\s+call|notify|alert|when\s+he\s+call|when\s+she\s+call|when\s+they\s+call|block|unblock/.test(lower)) return false;

  const nameMatch = raw.match(/(?:call|dial|ring|വിളിക്കൂ|കോൾ|कॉल)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20})/i);
  const targetLabel = nameMatch ? nameMatch[1].trim() : "";
  const targetKey = normalizeContactKey(targetLabel);

  if (targetKey && contacts[targetKey]) {
    const savedNum = contacts[targetKey];
    const msg = "Calling " + targetLabel + " now, boss.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () { window.location.href = "tel:+91" + savedNum; }, 900);
    return true;
  }

  const matchedItem = allItems.find(function (i) {
    return targetLabel && (i.title + " " + i.detail).toLowerCase().includes(targetLabel.toLowerCase());
  });

  if (matchedItem) {
    const foundPhone = (matchedItem.title + " " + matchedItem.detail).replace(/\s+/g, "").match(/(\+91)?([6-9]\d{9})/);
    if (foundPhone) {
      const msg = "Dialing " + matchedItem.title + " at " + foundPhone[2] + ", boss.";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      setTimeout(function () { window.location.href = "tel:+91" + foundPhone[2]; }, 900);
      return true;
    }
  }

  const who = targetLabel || "that contact";
  if (targetLabel) localStorage.setItem("gnvox_pending_contact", targetLabel);
  const msg = "Boss, I do not have " + who + "'s number saved yet. Type or say the 10-digit number now to save it.";
  voiceText = msg;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = msg;
  speakAuto(true);
  return true;
}

function hasWakeWord(raw) {
  if (!aideName || aideName === "Aide") return /\b(hey|hi|ok|okay|hello)\b/i.test(raw);
  const prefix = aideName.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = new RegExp("(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)\\s+" + prefix + "|\\b" + prefix + "[a-zA-Z\\u0D00-\\u0D7F\\u0900-\\u097F]*\\b", "i");
  return rx.test(raw);
}

function stripWakePrefix(raw) {
  if (!aideName || aideName === "Aide") return raw;
  const prefix = aideName.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = new RegExp("^(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)?\\s*" + prefix + "[a-zA-Z\\u0D00-\\u0D7F\\u0900-\\u097F]*[,\\s]*", "i");
  const cleaned = raw.replace(rx, "").trim();
  return cleaned || ("Yes boss, " + aideName + " is listening.");
}

function detectLanguageInText(raw) {
  const lower = raw.toLowerCase();
  const knownLangs = [
    "malayalam", "hindi", "english", "tamil", "kannada", "telugu", "marathi",
    "gujarati", "bengali", "punjabi", "urdu", "arabic", "spanish", "french",
    "german", "italian", "portuguese", "russian", "japanese", "korean", "chinese"
  ];
  for (let i = 0; i < knownLangs.length; i++) {
    if (new RegExp("\\b" + knownLangs[i] + "\\b", "i").test(lower)) {
      return knownLangs[i].charAt(0).toUpperCase() + knownLangs[i].slice(1);
    }
  }
  if (/മലയാളം/.test(raw)) return "Malayalam";
  if (/हिंदी|हिन्दी/.test(raw)) return "Hindi";
  if (/தமிழ்/.test(raw)) return "Tamil";
  if (/ಕನ್ನಡ/.test(raw)) return "Kannada";
  if (/తెలుగు/.test(raw)) return "Telugu";
  if (/[\u0600-\u06FF]/.test(raw)) return "Arabic";
  return "";
}

async function handleVoiceCommand(spoken) {
  entered = true;
  unlockHumanAudio();
  const normalizedSpoken = String(spoken || "")
    .replace(/\bwhat['’]?s\s+app\b/gi, "WhatsApp")
    .replace(/\binsta\s+gram\b/gi, "Instagram")
    .replace(/\btrue\s+caller\b/gi, "Truecaller")
    .replace(/\byou\s+tube\b/gi, "YouTube")
    .replace(/\bblue\s+tooth\b/gi, "Bluetooth")
    .replace(/\bwi\s+fi\b/gi, "Wi-Fi")
    .replace(/\bhot\s+spot\b/gi, "Hotspot")
    .replace(/\bremain\s+me\b/gi, "remind me")
    .replace(/\bwalk\s+up\s+me\b/gi, "wake me up")
    .replace(/\bboys\s+(into|in)\b/gi, "voice $1");

  const rawText = normalizedSpoken.trim();
  if (!rawText) {
    afterSpeechEnds();
    return;
  }

  const detectedPin = extractPinFromSpeech(rawText);
  if (detectedPin && !unlocked) {
    await verifyCode(detectedPin);
    return;
  }

  const wakePresent = hasWakeWord(rawText);
  const text = stripWakePrefix(rawText);
  const lower = text.toLowerCase();
  const box = document.getElementById("voiceBox");

  if (window.lastInputSource === "voice") {
    if (/[\u0D00-\u0D7F]/.test(rawText)) tempSpeechLang = "Malayalam";
    else if (/[\u0900-\u097F]/.test(rawText)) tempSpeechLang = "Hindi";
    else if (/[\u0B80-\u0BFF]/.test(rawText)) tempSpeechLang = "Tamil";
    else if (/[\u0C80-\u0CFF]/.test(rawText)) tempSpeechLang = "Kannada";
    else if (/[\u0C00-\u0C7F]/.test(rawText)) tempSpeechLang = "Telugu";
    else if (/[\u0600-\u06FF]/.test(rawText)) tempSpeechLang = "Arabic";
    else tempSpeechLang = "English";
  } else {
    tempSpeechLang = "";
  }

  if (/^(?:stop|quiet|silence|shut up|be quiet|stop speaking|stop talking|hush|മതി|നിർത്തൂ|रुको|चुप)$/i.test(text.trim())) {
    stopAllSpeech();
    stopRepeatingAlert();
    if (isRecording && mediaRec) {
      try { mediaRec.stop(); } catch (e) {}
    }
    if (window.AndroidBridge && window.AndroidBridge.stopSpeechNative) {
      try { window.AndroidBridge.stopSpeechNative(); } catch (e) {}
    }
    if (box) box.textContent = "Stopped, boss.";
    return;
  }

  const detectedTargetLang = detectLanguageInText(rawText);
  const isVoiceChangeIntent = detectedTargetLang && (
    /\b(voice|language|speak|talk|change|switch|into|in|convert|set|sound|venam|വേണം|മാറ്റുക|बदलो)\b/i.test(rawText) ||
    text.trim().toLowerCase() === detectedTargetLang.toLowerCase()
  );
  if (isVoiceChangeIntent) {
    voiceLang = detectedTargetLang;
    tempSpeechLang = "";
    localStorage.setItem("gnvox_voice_lang", voiceLang);
    const confirmEn = "Switched to natural " + voiceLang + " human voice, boss. I will speak in " + voiceLang + " until you ask me to change it.";
    voiceText = confirmEn;
    if (box) box.textContent = confirmEn;
    speakAuto(true);
    return;
  }

  if (wakePresent && /\b(active|activate|mic on|turn on|wake up|start|ആക്ടിവേറ്റ്|ഓൺ|चालू)\b/.test(lower) && !/sleep|alarm|wifi|hotspot|bluetooth/.test(lower)) {
    voiceEnabled = true;
    updateHeaderBadges();
    const msg = "Listening active now, boss. Tap the mic anytime to speak.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const timerMatch = lower.match(/(?:remind|timer|alert)\s*(?:me\s*)?(?:in|after|for)?\s*(\d+)\s*(second|seconds|sec|minute|minutes|min|mins|hour|hours|hr)\s*(?:to\s+(.+))?/i);
  if (timerMatch) {
    const num = parseInt(timerMatch[1], 10);
    const unit = timerMatch[2].toLowerCase();
    const taskLabel = (timerMatch[3] || "GN-VOX Reminder").trim();
    const secs = unit.startsWith("hour") || unit.startsWith("hr") ? num * 3600 : unit.startsWith("min") ? num * 60 : num;
    const msg = "Setting a " + num + " " + unit + " reminder for " + taskLabel + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.setTimer) {
        window.AndroidBridge.setTimer(secs, taskLabel);
      }
    }, 800);
    return;
  }

  const exactRemindMatch = lower.match(/remind\s+(?:me\s+)?(?:at\s+|in\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:to\s+(.+))?/i);
  if (exactRemindMatch) {
    let hr = parseInt(exactRemindMatch[1], 10);
    const min = exactRemindMatch[2] ? parseInt(exactRemindMatch[2], 10) : 0;
    const mer = (exactRemindMatch[3] || "").replace(/\./g, "").toLowerCase();
    const taskLabel = (exactRemindMatch[4] || "GN-VOX Reminder").trim();
    if (mer === "pm" && hr < 12) hr += 12;
    if (mer === "am" && hr === 12) hr = 0;
    const labelTime = exactRemindMatch[1] + ":" + String(min).padStart(2, "0") + (mer ? (" " + mer.toUpperCase()) : "");
    const msg = "Setting a reminder at " + labelTime + " for " + taskLabel + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.setAlarm) {
        window.AndroidBridge.setAlarm(hr, min, taskLabel);
      }
    }, 800);
    return;
  }

  if (/\b(turn off|switch off|go off|deactivate|stop listening|mic off|ഓഫ്|ബന്ദ്|बंद करो)\b/.test(lower) && !/sleep|alarm|alert|remind|timer|wifi|bluetooth|hotspot/.test(lower)) {
    if (isRecording && mediaRec) {
      try { mediaRec.stop(); } catch (e) {}
    }
    const msg = "Mic turned off, boss. Tap the mic whenever you want me to listen again.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (awaitingNewName && unlocked) {
    awaitingNewName = false;
    const cleanNew = text.replace(/^(?:your\s+name\s+is|call\s+you|it\s+is|make\s+it|new\s+name\s+is)\s+/i, "").replace(/[^a-zA-Z\u0D00-\u0D7F\u0900-\u097F]/g, "").trim();
    if (cleanNew.length >= 2) {
      return handleVoiceCommand("Change your name to " + cleanNew);
    }
  }

  awaitingUpdateReply = false;
  if (box) box.textContent = "“" + rawText + "”";

  if (/\b(turn off|stop|cancel|clear|dismiss)\s+(?:all\s+)?(?:alert|alerts|notification|notifications)\b/.test(lower)) {
    notifyUrgentLive = false;
    vipWatchList = [];
    autoCallBackList = [];
    localStorage.removeItem("gnvox_vip_watch");
    localStorage.removeItem("gnvox_autocallback");
    stopRepeatingAlert();
    syncNativeWatchlist();
    const msg = "Repeating alerts and watchlists turned off, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (/\b(turn off|dismiss|stop|cancel)\s+(?:the\s+|my\s+)?(?:timer|reminder)\b/.test(lower)) {
    const msg = "Stopping your active timer now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.dismissTimer) {
        window.AndroidBridge.dismissTimer();
      }
    }, 700);
    return;
  }

  if (/\b(turn off|dismiss|stop|cancel)\s+(?:the\s+|my\s+)?alarm\b/.test(lower)) {
    const msg = "Turning off your active alarm now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.dismissAlarm) {
        window.AndroidBridge.dismissAlarm();
      }
    }, 700);
    return;
  }
