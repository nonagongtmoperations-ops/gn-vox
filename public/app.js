let unlocked = localStorage.getItem("gnvox_locked") !== "1";
let entered = false;
let voiceEnabled = true;
let handsFreeLoop = true;
let speechBuffer = "";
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
  if (!spokenPayload || !spokenPayload.trim()) {
    if (entered && voiceEnabled && handsFreeLoop && !isSpeaking) {
      setTimeout(manualMicWake, 500);
    }
    return;
  }
  const candidates = spokenPayload.split("|||").map(function (s) { return s.trim(); }).filter(Boolean);
  const rawSegment = candidates[0];

  if (/^(?:stop|quiet|silence|shut up|stop speaking|മതി|നിർത്തൂ|रुको|चुप)$/i.test(rawSegment)) {
    speechBuffer = "";
    const inp = document.getElementById("cmdInput");
    if (inp) inp.value = "";
    window.lastInputSource = "voice";
    handleVoiceCommand(rawSegment);
    return;
  }

  speechBuffer = (speechBuffer + " " + rawSegment).trim();
  const inp = document.getElementById("cmdInput");
  if (inp) inp.value = speechBuffer;
  setStatus("● Listening (Say 'Hey " + aideName + " ... send')", true);

  const shortPrefix = aideName.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wakeRx = new RegExp("(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)\\s+" + shortPrefix, "i");
  const sendTriggerRx = /\b(send this feature|send this|send it|send|do it|execute|അയക്കൂ|भेजो)\b/i;

  if (wakeRx.test(speechBuffer) && sendTriggerRx.test(speechBuffer)) {
    const stripHead = new RegExp("^.*?(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)\\s+" + shortPrefix + "[a-zA-Z\\u0D00-\\u0D7F\\u0900-\\u097F]*[,\\s]*", "i");
    let extracted = speechBuffer
      .replace(stripHead, "")
      .replace(/\b(send this feature|send this|send it|send|do it|execute|അയക്കൂ|भेजो)\b[.!?]*$/i, "")
      .trim();
    speechBuffer = "";
    if (inp) inp.value = "";
    if (extracted) {
      window.lastInputSource = "voice";
      handleVoiceCommand(extracted);
      return;
    }
  }

  if (entered && voiceEnabled && handsFreeLoop && !isSpeaking) {
    setTimeout(manualMicWake, 450);
  }
};

window.onNativeSpeechError = function () {
  isRecording = false;
  if (entered && voiceEnabled && handsFreeLoop && !isSpeaking) {
    setTimeout(function () {
      if (entered && voiceEnabled && handsFreeLoop && !isSpeaking && !isRecording) {
        manualMicWake();
      }
    }, 800);
  } else {
    setStatus("● Ready", false);
  }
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
  if (entered && voiceEnabled && handsFreeLoop && !isRecording) {
    setTimeout(function () {
      if (entered && voiceEnabled && handsFreeLoop && !isSpeaking && !isRecording) {
        manualMicWake();
      }
    }, 650);
  }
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

  const waSendMatch = raw.match(/(?:send|write|message|msg|text|whatsapp)\s+(?:a\s+)?(?:(?:whatsapp|whats\s*app)\s+)?(?:msg|message)?\s*(?:to\s+)?([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)(?:\s+(?:saying|that|text|message|:)\s+(.+))?$/i);
  if (waSendMatch && !/\b(show|check|read|any|new|from|all|want|need|give|my)\b/i.test(waSendMatch[1])) {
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
    const msg = "Boss, I don't have " + recipient + "'s number saved yet. Type or say the 10 digits now and I will open WhatsApp with your message.";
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
  const msg = "Boss, I don't have " + who + "'s number saved yet. Type or say the 10-digit number now to save it.";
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
  const rawText = spoken.trim();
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
    handsFreeLoop = false;
    speechBuffer = "";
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
    handsFreeLoop = true;
    updateHeaderBadges();
    const msg = "Listening active now, boss. Say Hey " + aideName + " followed by your command and say send.";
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
    handsFreeLoop = false;
    speechBuffer = "";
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
  const alarmMatch = lower.match(/(?:wake\s+(?:me\s+)?up|walk\s+up\s+me|set\s+(?:an\s+)?alarm|turn\s+on\s+alarm)\s+(?:at\s+|in\s+|for\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (alarmMatch) {
    let hr = parseInt(alarmMatch[1], 10);
    const min = alarmMatch[2] ? parseInt(alarmMatch[2], 10) : 0;
    const mer = (alarmMatch[3] || "").replace(/\./g, "").toLowerCase();
    if (mer === "pm" && hr < 12) hr += 12;
    if (mer === "am" && hr === 12) hr = 0;
    const labelTime = alarmMatch[1] + ":" + String(min).padStart(2, "0") + (mer ? (" " + mer.toUpperCase()) : "");
    const msg = "Setting your alarm for " + labelTime + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.setAlarm) {
        window.AndroidBridge.setAlarm(hr, min, "GN-VOX Alarm");
      }
    }, 800);
    return;
  }

  const settingMatch = lower.match(/\b(wi-?fi|bluetooth|hotspot|silent|sound)\b/);
  if (settingMatch && /\b(on|off|turn on|turn off|open|enable|disable|settings|switch|idu|ഇടൂ|ഓൺ|ऑन|चलाओ)\b/.test(lower)) {
    const kind = settingMatch[1].replace("-", "");
    const msg = "Opening " + kind + " controls now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.openSetting) {
        window.AndroidBridge.openSetting(kind);
      }
    }, 700);
    return;
  }

  const mapNavMatch = rawText.match(/(?:open\s+google\s+maps?\s*(?:to|for)?|navigate\s+to|directions\s+to|route\s+to|map\s+to)\s+(.+)/i);
  if (mapNavMatch) {
    const place = mapNavMatch[1].trim();
    const msg = "Opening Google Maps navigation to " + place + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      const mHost = ["www", "google", "com"].join(".");
      openExternalTarget(["https:/", mHost, "maps", "dir", ""].join("/") + "?api=1&destination=" + encodeURIComponent(place));
    }, 800);
    return;
  }

  if (/\b(?:open\s+)?google\s+maps?\b/.test(lower)) {
    const msg = "Opening Google Maps now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.openApp) {
        window.AndroidBridge.openApp("com.google.android.apps.maps");
      }
    }, 700);
    return;
  }

  const locateMatch = rawText.match(/\blocate\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20})/i);
  if (locateMatch) {
    const person = locateMatch[1].trim();
    const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
    const cKey = normalizeContactKey(person);
    if (contacts[cKey]) {
      const msg = "Opening WhatsApp with " + person + " so you can request or view live location, boss.";
      voiceText = msg;
      if (box) box.textContent = msg;
      speakAuto(true);
      setTimeout(function () { openWhatsAppChat(contacts[cKey], "Please share your live location."); }, 800);
      return;
    }
    const msg = "Opening Google Maps to search for " + person + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      const mHost = ["www", "google", "com"].join(".");
      openExternalTarget(["https:/", mHost, "maps", "search", ""].join("/") + "?api=1&query=" + encodeURIComponent(person));
    }, 800);
    return;
  }

  const ytMatch = rawText.match(/play\s+(.+?)\s+(?:in|on)\s+youtube/i);
  if (ytMatch) {
    const vidQuery = ytMatch[1].trim();
    const msg = "Playing " + vidQuery + " on YouTube now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      const yHost = ["www", "youtube", "com"].join(".");
      openExternalTarget(["https:/", yHost, "results"].join("/") + "?search_query=" + encodeURIComponent(vidQuery));
    }, 800);
    return;
  }

  const spotifyMatch = rawText.match(/play\s+(.+?)(?:\s+(?:in|on)\s+spotify)?$/i);
  if (spotifyMatch && !/youtube|video/.test(lower)) {
    const songQuery = spotifyMatch[1].trim();
    const msg = "Playing " + songQuery + " on Spotify now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      const spHost = ["open", "spotify", "com"].join(".");
      openExternalTarget(["https:/", spHost, "search", encodeURIComponent(songQuery)].join("/"));
    }, 800);
    return;
  }

  const unblockMatch = text.match(/\bunblock\s+(?:this\s+number\s+|number\s+|caller\s+)?([a-zA-Z0-9+\s]{2,24}?)(?:\s+calls?)?$/i);
  if (unblockMatch) {
    const rawTarget = unblockMatch[1].trim();
    const digits = rawTarget.replace(/\D+/g, "").slice(-10);
    if (/^all$/i.test(rawTarget)) {
      blockedCallersList = [];
      localStorage.removeItem("gnvox_blocked_callers");
      syncNativeWatchlist();
      const msg = "All blocked numbers have been unblocked, boss.";
      voiceText = msg;
      if (box) box.textContent = msg;
      speakAuto(true);
      return;
    }
    const targetVal = digits.length >= 7 ? digits : rawTarget.toLowerCase();
    blockedCallersList = blockedCallersList.filter(function (entry) {
      return !entry.includes(targetVal) && !targetVal.includes(entry);
    });
    localStorage.setItem("gnvox_blocked_callers", JSON.stringify(blockedCallersList));
    syncNativeWatchlist();
    const msg = "Unblocked " + rawTarget + ", boss. Calls from " + rawTarget + " are allowed again.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const blockMatch = text.match(/\bblock\s+(?:this\s+number\s+|number\s+|caller\s+)?([a-zA-Z0-9+\s]{2,24}?)(?:\s+calls?)?$/i);
  if (blockMatch && !/\b(spam|record|records|chat)\b/i.test(blockMatch[1])) {
    const rawTarget = blockMatch[1].trim();
    const digits = rawTarget.replace(/\D+/g, "").slice(-10);
    const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
    const cKey = normalizeContactKey(rawTarget);
    const blockToken = digits.length >= 7 ? digits : (contacts[cKey] || rawTarget.toLowerCase());
    if (!blockedCallersList.includes(blockToken)) {
      blockedCallersList.push(blockToken);
      localStorage.setItem("gnvox_blocked_callers", JSON.stringify(blockedCallersList));
    }
    syncNativeWatchlist();
    const msg = "Blocked calls from " + rawTarget + ", boss. Incoming calls from " + rawTarget + " will be rejected automatically.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const autoCbMatch = text.match(/call\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)\s+when\s+(?:he|she|they|it)\s+call/i);
  if (autoCbMatch) {
    const person = autoCbMatch[1].trim();
    const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
    const cKey = normalizeContactKey(person);
    if (!contacts[cKey]) {
      localStorage.setItem("gnvox_pending_contact", person);
      const msg = "Boss, save " + person + "'s 10-digit number first so I can auto-call them back when they call.";
      voiceText = msg;
      if (box) box.textContent = msg;
      speakAuto(true);
      return;
    }
    if (!autoCallBackList.some((p) => p.toLowerCase() === person.toLowerCase())) {
      autoCallBackList.push(person);
      localStorage.setItem("gnvox_autocallback", JSON.stringify(autoCallBackList));
    }
    syncNativeWatchlist();
    const msg = "Auto-callback armed for " + person + ", boss. When " + person + " calls you, I will place the call back automatically.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const storyWatchMatch = text.match(/(?:alert|notify|open|show)\s+(?:me\s+)?(?:if|when)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,24}?)\s+(?:upload|uploads|post|posts|put)\s+(?:any\s+)?(?:instagram|insta|whatsapp|whats\s*app)?\s*(?:story|status)/i);
  if (storyWatchMatch) {
    const person = storyWatchMatch[1].trim();
    if (!vipWatchList.some((p) => p.toLowerCase() === person.toLowerCase())) {
      vipWatchList.push(person);
      localStorage.setItem("gnvox_vip_watch", JSON.stringify(vipWatchList));
    }
    syncNativeWatchlist();
    const msg = "Story watch armed for " + person + ", boss. I will automatically open Instagram or WhatsApp and repeat alerts every 5 minutes until you open the app.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const openStoryMatch = text.match(/(?:open|show|view)\s+([a-zA-Z0-9._]{2,24})(?:'s)?\s+(?:instagram|insta)\s+story/i);
  if (openStoryMatch) {
    const handle = openStoryMatch[1].trim();
    const msg = "Opening " + handle + "'s Instagram profile so you can view their story, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      const igHost = ["instagram", "com"].join(".");
      openExternalTarget(["https:/", igHost, encodeURIComponent(handle)].join("/"));
    }, 800);
    return;
  }

  const vipMatch = text.match(/(?:alert|notify|inform|tell)\s+me\s+(?:if|when)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,24}?)\s+(?:msg|msgs|message|messages|call|calls|texts)/i);
  if (vipMatch && !/\bany\b/i.test(vipMatch[1])) {
    const person = vipMatch[1].replace(/\s+(?:in|on)\s+(?:instagram|whatsapp|email|telegram|sms)$/i, "").trim();
    if (!vipWatchList.some((p) => p.toLowerCase() === person.toLowerCase())) {
      vipWatchList.push(person);
      localStorage.setItem("gnvox_vip_watch", JSON.stringify(vipWatchList));
    }
    syncNativeWatchlist();
    const maxId = allItems.reduce((mx, it) => Math.max(mx, Number(it.id) || 0), lastAnnouncedId);
    lastAnnouncedId = maxId;
    localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
    const msg = "VIP alert set for " + person + ", boss. I will alert you out loud and repeat every 5 minutes until you open the app or turn off the alert.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (/\b(notify|alert|give notification|inform)\b/.test(lower) && /\b(urgent|call|msg|message|came|comes)\b/.test(lower) && !/sleep/.test(lower)) {
    notifyUrgentLive = true;
    const maxId = allItems.reduce((mx, it) => Math.max(mx, Number(it.id) || 0), lastAnnouncedId);
    lastAnnouncedId = maxId;
    localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
    const msg = "Understood boss. I will alert you out loud and repeat every 5 minutes until acknowledged.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (unlocked && isLockCommand(text)) {
    triggerMultilingualLock(text);
    return;
  }

  const openAppMatch = lower.match(/\b(?:open|launch|start)\s+(?:this\s+(?:msg|message)\s+(?:in|on)\s+)?(instagram|insta|whatsapp|whats\s*app|gmail|email|telegram|truecaller|spotify|youtube)\b/);
  if (openAppMatch) {
    const appKey = openAppMatch[1].replace(/\s+/g, "");
    const pkgMap = {
      instagram: { pkg: "com.instagram.android", label: "Instagram" },
      insta: { pkg: "com.instagram.android", label: "Instagram" },
      whatsapp: { pkg: "com.whatsapp", label: "WhatsApp" },
      gmail: { pkg: "com.google.android.gm", label: "Gmail" },
      email: { pkg: "com.google.android.gm", label: "Gmail" },
      telegram: { pkg: "org.telegram.messenger", label: "Telegram" },
      truecaller: { pkg: "com.truecaller", label: "Truecaller" },
      spotify: { pkg: "com.spotify.music", label: "Spotify" },
      youtube: { pkg: "com.google.android.youtube", label: "YouTube" }
    };
    const target = pkgMap[appKey];
    const msg = "Opening " + target.label + " now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.openApp) {
        window.AndroidBridge.openApp(target.pkg);
      }
    }, 700);
    return;
  }

  if (unlocked && tryVoiceCall(text)) {
    return;
  }

  setStatus("● Checking...", false);
  const targetReplyLang = tempSpeechLang || voiceLang;
  try {
    const res = await fetch(apiPath("ask"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: text, unlocked: unlocked, mode: mode, lastVerifiedFact: lastVerifiedFact, replyLang: targetReplyLang })
    });
    const d = await res.json();
    if (d.action === "LOCK_CHAT") {
      sealChatNow(d.voice);
      return;
    }
    if (d.action === "VERIFIED_FACT" && d.verifiedFact) {
      lastVerifiedFact = d.verifiedFact;
      localStorage.setItem("gnvox_last_fact", lastVerifiedFact);
    }
    if (d.action === "COPY_OTP" && d.otp) {
      try { navigator.clipboard.writeText(d.otp); } catch (e) {}
    }
    if (d.action === "SLEEP_ON") {
      const sb = document.getElementById("sleepBtn");
      if (sb) sb.textContent = "Sleep On";
      if (/notify|alert|urgent|call|msg|message/.test(lower)) {
        notifyUrgentLive = true;
        const maxId = allItems.reduce((mx, it) => Math.max(mx, Number(it.id) || 0), lastAnnouncedId);
        lastAnnouncedId = maxId;
        localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
      }
    }
    if (d.action === "SLEEP_OFF") {
      const sb = document.getElementById("sleepBtn");
      if (sb) sb.textContent = "Sleep Off";
    }
    if (d.action === "ASK_NEW_NAME") {
      awaitingNewName = true;
    }
    if (d.action === "SET_NAME" && d.aideName) {
      aideName = d.aideName;
      localStorage.setItem("gnvox_aide_name", aideName);
      updateHeaderBadges();
    }
    if (d.action === "SET_VOICE_LANG" && d.voiceLang) {
      voiceLang = d.voiceLang;
      tempSpeechLang = "";
      localStorage.setItem("gnvox_voice_lang", voiceLang);
    }
    if (d.action === "SET_PIN" && d.pinCode) {
      myPinCode = d.pinCode;
      updateHeaderBadges();
    }
    if (d.mode && d.mode !== mode) {
      mode = d.mode;
    }
    if (d.action === "SHOW_DATE" && d.filterDate) {
      activeDateFilter = d.filterDate;
      activeAppFilter = "ALL";
    } else if (d.action === "SHOW_APP" && d.appFilter) {
      activeDateFilter = "";
      activeAppFilter = d.appFilter;
    }
    await refresh(false);
    if (d.voice) {
      voiceText = d.voice;
      if (box) box.textContent = d.voice;
      speakAuto(true);
    } else {
      afterSpeechEnds();
    }
  } catch (e) {
    if (box) box.textContent = "Boss, connection interrupted. Please try again.";
    afterSpeechEnds();
  }
}

function sendTypedCmd() {
  entered = true;
  speechBuffer = "";
  window.lastInputSource = "typed";
  const inp = document.getElementById("cmdInput");
  if (!inp) return;
  const val = inp.value.trim();
  if (!val) return;
  inp.value = "";
  handleVoiceCommand(val);
}

async function manualMicWake() {
  entered = true;
  handsFreeLoop = true;
  stopAllSpeech();

  if (window.AndroidBridge && window.AndroidBridge.startNativeSpeech) {
    isRecording = true;
    setStatus("● Listening (Say 'Hey " + aideName + " ... send')", true);
    try {
      window.AndroidBridge.startNativeSpeech();
      return;
    } catch (e) {
      isRecording = false;
    }
  }

  if (isRecording && mediaRec) {
    mediaRec.stop();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("● Type Command Below", false);
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
    mediaRec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);

    mediaRec.ondataavailable = function (e) {
      if (e.data && e.data.size > 0) audioChunks.push(e.data);
    };

    mediaRec.onstop = async function () {
      isRecording = false;
      stream.getTracks().forEach(function (t) { t.stop(); });
      const hint = document.getElementById("micHint");
      if (hint) hint.textContent = "Say 'Hey " + aideName + " [command] send' or type below";
      setStatus("● Processing...", false);
      const blob = new Blob(audioChunks, { type: mediaRec.mimeType || "audio/webm" });
      try {
        const res = await fetch(apiPath("transcribe"), {
          method: "POST",
          body: blob
        });
        const d = await res.json();
        if (d.error || !d.text) {
          afterSpeechEnds();
          return;
        }
        window.lastInputSource = "voice";
        await handleVoiceCommand(d.text);
      } catch (err) {
        afterSpeechEnds();
      }
    };

    isRecording = true;
    mediaRec.start(250);
    setStatus("● Listening (Tap red mic to send)", true);
    const hint = document.getElementById("micHint");
    if (hint) hint.textContent = "Speak clearly, then tap red mic to send";
    setTimeout(function () {
      if (isRecording && mediaRec && mediaRec.state === "recording") mediaRec.stop();
    }, 6000);
  } catch (err) {
    setStatus("● Type Command Below", false);
  }
}

function enterApp() {
  entered = true;
  voiceEnabled = true;
  handsFreeLoop = true;
  syncNativeWatchlist();
  if (localStorage.getItem("gnvox_locked") === "1") {
    unlocked = false;
    activeAppFilter = "BLOCKED";
    voiceText = "Excuse me... who are you? Why are you using this user account? Speak or enter your 4-digit code to reopen.";
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = voiceText;
  } else {
    unlocked = true;
    awaitingUpdateReply = true;
  }
  try { activeAudio.play().catch(function () {}); } catch (e) {}
  const ov = document.getElementById("entryOverlay");
  if (ov) ov.classList.add("hidden");
  const lockBtn = document.getElementById("lockBtn");
  if (lockBtn) lockBtn.onclick = handleLockButton;
  const badge = document.getElementById("voiceBadge");
  if (badge) badge.onclick = function () { manualMicWake(); };
  const box = document.getElementById("voiceBox");
  if (box) box.onclick = function () { speakAuto(true); };
  updateHeaderBadges();
  refresh(true);
  setTimeout(checkLateNightCare, 20 * 60 * 1000);
}

function toggleMenu() {
  const m = document.getElementById("salesMenu");
  if (m) m.classList.toggle("hidden");
}

function setAppFilter(filterName) {
  activeAppFilter = filterName;
  ["ALL", "WhatsApp", "Instagram", "Email", "CALLS", "FINANCE", "BLOCKED"].forEach(function (t) {
    const el = document.getElementById("chip" + t);
    if (!el) return;
    if (t === filterName) {
      el.classList.add("active");
    } else {
      el.classList.remove("active");
    }
  });
  renderItems();
}

function renderItems() {
  const list = document.getElementById("queueList");
  list.innerHTML = "";

  const shown = allItems.filter(function (i) {
    if (!unlocked) return i.bucket === "BLOCKED";
    if (activeDateFilter && !i.proof_receipt.includes("Date: " + activeDateFilter)) return false;
    if (activeAppFilter === "BLOCKED") return i.bucket === "BLOCKED";
    if (i.bucket === "BLOCKED") return false;
    if (activeAppFilter === "ALL") return true;
    if (activeAppFilter === "CALLS") return /^(Call|SMS|Truecaller):/i.test(i.title);
    if (activeAppFilter === "FINANCE") return /debited|paid|sent\s*rs|₹\s*\d+|inr\s*\d+|bill|kseb|electricity|recharge|due|emi|otp/i.test(i.title + " " + i.detail);
    return i.title.toLowerCase().startsWith(activeAppFilter.toLowerCase() + ":");
  });

  if (shown.length === 0) {
    const empty = document.createElement("div");
    empty.style.padding = "32px 0";
    empty.style.textAlign = "center";
    empty.style.fontSize = "12px";
    empty.style.color = "#8E8EA0";
    empty.textContent = unlocked ? "No records match this filter." : "Vault sealed. Speak or enter your 4-digit code to view.";
    list.appendChild(empty);
    return;
  }

  shown.forEach(function (item) {
    const isHumanOrImportant = item.confidence_pct >= 80 || item.bucket === "BLOCKED";
    const dotColor = item.bucket === "BLOCKED"
      ? "#F87171"
      : item.urgency_pct >= 80
        ? "#34D399"
        : isHumanOrImportant
          ? "#FBBF24"
          : "#6B7280";

    const row = document.createElement("div");
    row.style.padding = "14px 0";
    row.style.display = "flex";
    row.style.alignItems = "flex-start";
    row.style.justifyContent = "space-between";
    row.style.gap = "12px";
    row.style.borderBottom = "1px solid rgba(255,255,255,0.08)";

    const left = document.createElement("div");
    left.style.flex = "1";

    const titleLine = document.createElement("div");
    titleLine.style.display = "flex";
    titleLine.style.alignItems = "center";
    titleLine.style.gap = "8px";
    const d = document.createElement("span");
    d.style.width = "8px";
    d.style.height = "8px";
    d.style.borderRadius = "9999px";
    d.style.background = dotColor;
    d.style.flexShrink = "0";
    const h3 = document.createElement("h3");
    h3.style.margin = "0";
    h3.style.fontSize = "14px";
    h3.style.fontWeight = "500";
    h3.style.color = "#FFFFFF";
    h3.textContent = item.title;
    titleLine.appendChild(d);
    titleLine.appendChild(h3);

    const p = document.createElement("p");
    p.style.margin = "4px 0 6px";
    p.style.fontSize = "12px";
    p.style.color = "#8E8EA0";
    p.textContent = item.detail;

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.alignItems = "center";
    actions.style.gap = "14px";
    const proofBtn = document.createElement("button");
    proofBtn.style.background = "transparent";
    proofBtn.style.color = "#8E8EA0";
    proofBtn.style.fontSize = "11px";
    proofBtn.style.padding = "0";
    proofBtn.textContent = "Proof";
    proofBtn.onclick = function () {
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = item.proof_receipt;
      voiceText = item.proof_receipt;
      speakAuto(true);
    };

    const lockBtn = document.createElement("button");
    lockBtn.style.background = "transparent";
    lockBtn.style.color = "#8E8EA0";
    lockBtn.style.fontSize = "11px";
    lockBtn.style.padding = "0";
    lockBtn.textContent = "Audit";
    lockBtn.onclick = function () {
      const msg = isHumanOrImportant
        ? ("Verified at " + item.confidence_pct + "% based on " + item.proof_receipt + ".")
        : ("Casual alert logged at " + item.proof_receipt + ".");
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      voiceText = msg;
      speakAuto(true);
    };

    actions.appendChild(proofBtn);
    actions.appendChild(lockBtn);

    left.appendChild(titleLine);
    left.appendChild(p);
    left.appendChild(actions);

    const right = document.createElement("div");
    right.style.textAlign = "right";
    right.style.flexShrink = "0";
    const pct = document.createElement("div");
    pct.style.fontFamily = "monospace";
    pct.style.fontSize = "12px";
    pct.style.fontWeight = "600";
    pct.style.color = isHumanOrImportant ? "#FFFFFF" : "#8E8EA0";
    pct.textContent = isHumanOrImportant ? (item.confidence_pct + "%") : "Casual";
    const urg = document.createElement("div");
    urg.style.fontSize = "10px";
    urg.style.color = "#8E8EA0";
    urg.style.marginTop = "2px";
    urg.textContent = isHumanOrImportant ? ("Urg " + item.urgency_pct + "%") : "Low";
    right.appendChild(pct);
    right.appendChild(urg);

    row.appendChild(left);
    row.appendChild(right);
    list.appendChild(row);
  });
}

function autoLearnContacts(items) {
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
  let changed = false;
  items.forEach(function (it) {
    const senderPart = it.title.replace(/^[^:]+:\s*/, "").replace(/\(\d+x\)/g, "").trim();
    const phoneMatch = (it.title + " " + it.detail).replace(/\s+/g, "").match(/(?:\+91)?([6-9]\d{9})/);
    if (phoneMatch && senderPart && !/^\+?\d+$/.test(senderPart)) {
      const key = normalizeContactKey(senderPart);
      if (!contacts[key]) {
        contacts[key] = phoneMatch[1];
        changed = true;
      }
    }
  });
  if (changed) {
    localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
    syncNativeWatchlist();
  }
}

function openContacts() {
  const m = document.getElementById("salesMenu");
  if (m) m.classList.add("hidden");
  renderContactsList();
  const modal = document.getElementById("contactsModal");
  if (modal) modal.classList.remove("hidden");
}

function closeContacts() {
  const modal = document.getElementById("contactsModal");
  if (modal) modal.classList.add("hidden");
}

function renderContactsList() {
  const box = document.getElementById("contactsList");
  if (!box) return;
  box.innerHTML = "";
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
  const keys = Object.keys(contacts);
  if (keys.length === 0) {
    box.innerHTML = '<div style="text-align:center;font-size:12px;color:#8E8EA0;padding:16px 0;">No saved contacts yet.</div>';
    return;
  }
  keys.forEach(function (k) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:10px;background:#0D0D0D;border:1px solid rgba(255,255,255,0.08);";
    const label = k.charAt(0).toUpperCase() + k.slice(1);
    row.innerHTML = '<div><div style="font-size:13px;color:#FFFFFF;font-weight:500;">' + label + '</div><div style="font-size:11px;color:#8E8EA0;font-family:monospace;">+91 ' + contacts[k] + '</div></div>';
    const del = document.createElement("button");
    del.textContent = "Delete";
    del.style.cssText = "background:transparent;color:#F87171;font-size:11px;";
    del.onclick = function () {
      delete contacts[k];
      localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
      syncNativeWatchlist();
      renderContactsList();
    };
    row.appendChild(del);
    box.appendChild(row);
  });
}

function addContactManual() {
  const nameEl = document.getElementById("cNameInput");
  const phoneEl = document.getElementById("cPhoneInput");
  if (!nameEl || !phoneEl) return;
  const rawName = nameEl.value.trim();
  const cleanNum = phoneEl.value.replace(/\D+/g, "").slice(-10);
  if (!rawName || cleanNum.length !== 10) return;
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
  contacts[normalizeContactKey(rawName)] = cleanNum;
  localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
  syncNativeWatchlist();
  nameEl.value = "";
  phoneEl.value = "";
  renderContactsList();
}

async function verifyCode(codeStr) {
  const res = await fetch(apiPath("unlock"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: codeStr, mode: mode })
  });
  const d = await res.json();
  if (d.unlocked) {
    unlocked = true;
    localStorage.removeItem("gnvox_locked");
    awaitingUpdateReply = true;
    if (d.aideName) {
      aideName = d.aideName;
      localStorage.setItem("gnvox_aide_name", aideName);
    }
    updateHeaderBadges();
    closePin();
    activeAppFilter = "ALL";
    activeDateFilter = "";
    setAppFilter("ALL");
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
  allItems = d.items || [];
  autoLearnContacts(allItems);
  if (d.aideName) {
    aideName = d.aideName;
    localStorage.setItem("gnvox_aide_name", aideName);
  }
  if (d.pinCode) {
    myPinCode = d.pinCode;
  }
  updateHeaderBadges();
  if (!unlocked) activeAppFilter = "BLOCKED";

  if (unlocked && entered && !isSpeaking) {
    const newMatch = allItems.find(function (it) {
      if (Number(it.id) <= lastAnnouncedId) return false;
      const isTrueEmergency = it.urgency_pct >= 95;
      const isWatchedVip = vipWatchList.some((p) => it.title.toLowerCase().includes(p.toLowerCase()));
      return isTrueEmergency || isWatchedVip || (notifyUrgentLive && it.urgency_pct >= 85);
    });
    if (newMatch) {
      lastAnnouncedId = Number(newMatch.id);
      localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
      const tm = newMatch.proof_receipt.match(/Time:\s*([^|]+)/);
      const when = tm ? tm[1].trim() : "just now";
      const prefix = newMatch.urgency_pct >= 95 ? "Boss, emergency alert! " : "Boss, alert! ";
      const alertMsg = prefix + newMatch.title + " at " + when + " saying: " + newMatch.detail + ".";
      startRepeatingAlert(alertMsg);
      return;
    }
  }

  if (forceSpeak || !voiceText) {
    voiceText = d.voice;
    document.getElementById("voiceBox").textContent = d.voice;
  }
  document.getElementById("sleepBtn").textContent = d.sleepShield ? "Sleep On" : "Sleep Off";
  if (forceSpeak) speakAuto(true);
  setAppFilter(activeAppFilter);
}

function setMode(m) {
  mode = m;
  activeDateFilter = "";
  toggleMenu();
  refresh(true);
}

async function clearLiveData() {
  toggleMenu();
  const res = await fetch(apiPath("clear"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: mode })
  });
  const d = await res.json();
  await refresh(false);
  if (d.voice) {
    voiceText = d.voice;
    document.getElementById("voiceBox").textContent = d.voice;
    speakAuto(true);
  }
}

function copyText() {
  navigator.clipboard.writeText(voiceText);
  setStatus("● Copied", false);
}

function shareWhatsApp() {
  const waHost = ["wa", "me"].join(".");
  const waUrl = ["https:/", waHost].join("/") + "?text=" + encodeURIComponent(voiceText);
  openExternalTarget(waUrl);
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
  b.onclick = function () { tapKey(k); };
  document.getElementById("pad").appendChild(b);
});

setInterval(function () {
  if (entered && !isRecording && !isSpeaking) refresh(false);
}, 4000);

refresh(false);
handsFreeLoop = false;
speechBuffer = "";

window.onNativeSpeechResult = function (spokenPayload) {
  isRecording = false;
  setStatus("● Ready", false);
  if (!spokenPayload || !spokenPayload.trim()) return;
  const candidates = spokenPayload.split("|||").map(function (s) { return s.trim(); }).filter(Boolean);
  const knownRx = /\b(lock|seal|unlock|whatsapp|instagram|email|news|otp|spend|upi|bill|alarm|timer|remind|bluetooth|wifi|hotspot|maps|locate|play|youtube|spotify|block|unblock|call|voice|language|malayalam|hindi|tamil|english|stop)\b/i;
  const bestPick = candidates.find(function (c) { return knownRx.test(c) || extractPinFromSpeech(c); }) || candidates[0];
  const inp = document.getElementById("cmdInput");
  if (inp) inp.value = "";
  window.lastInputSource = "voice";
  handleVoiceCommand(bestPick);
};

window.onNativeSpeechError = function () {
  isRecording = false;
  setStatus("● Ready", false);
};

afterSpeechEnds = function () {
  isSpeaking = false;
  tempSpeechLang = "";
  setStatus("● Ready", false);
};

manualMicWake = async function () {
  entered = true;
  handsFreeLoop = false;
  speechBuffer = "";
  stopAllSpeech();

  if (window.AndroidBridge && window.AndroidBridge.startNativeSpeech) {
    if (isRecording) {
      isRecording = false;
      setStatus("● Ready", false);
      try { window.AndroidBridge.stopSpeechNative(); } catch (e) {}
      return;
    }
    isRecording = true;
    setStatus("● Listening...", true);
    try {
      window.AndroidBridge.startNativeSpeech();
      return;
    } catch (e) {
      isRecording = false;
      setStatus("● Ready", false);
    }
  }
};
