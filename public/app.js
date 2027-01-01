let unlocked = localStorage.getItem("gnvox_locked") !== "1";
let entered = false;
let voiceEnabled = true;
let notifyUrgentLive = false;
let vipWatchList = JSON.parse(localStorage.getItem("gnvox_vip_watch") || "[]");
let autoCallBackList = JSON.parse(localStorage.getItem("gnvox_autocallback") || "[]");
let blockedCallersList = JSON.parse(localStorage.getItem("gnvox_blocked_callers") || "[]");
let lastAnnouncedId = Number(localStorage.getItem("gnvox_last_urgent_id") || "0");
let activeRepeatAlertText = localStorage.getItem("gnvox_repeat_alert") || "";
let repeatAlertTimer = null;
let lastVerifiedFact = "";
let awaitingNewName = false;
let aideName = localStorage.getItem("gnvox_aide_name") || "Aide";
let myPinCode = "";
let mode = new URLSearchParams(window.location.search).get("client") || "live";
let currentAppFilter = "ALL";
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
  activeRepeatAlertText = msg;
  localStorage.setItem("gnvox_repeat_alert", msg);
  const banner = document.getElementById("alertBanner");
  const bTxt = document.getElementById("alertBannerText");
  if (banner) banner.classList.remove("hidden");
  if (bTxt) bTxt.textContent = msg;
  if (repeatAlertTimer) clearInterval(repeatAlertTimer);
  repeatAlertTimer = setInterval(function () {
    if (!activeRepeatAlertText) return;
    voiceText = "Reminder! " + activeRepeatAlertText;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = voiceText;
    speakAuto(true);
  }, 5 * 60 * 1000);
}

function stopRepeatingAlert(announce) {
  activeRepeatAlertText = "";
  localStorage.removeItem("gnvox_repeat_alert");
  if (repeatAlertTimer) {
    clearInterval(repeatAlertTimer);
    repeatAlertTimer = null;
  }
  const banner = document.getElementById("alertBanner");
  if (banner) banner.classList.add("hidden");
  try {
    if (window.AndroidBridge && window.AndroidBridge.stopNativeAlert) {
      window.AndroidBridge.stopNativeAlert();
    }
  } catch (e) {}
  if (announce) {
    const msg = "Repeating alert turned off, boss.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
  }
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

window.onNativeSpeechResult = function (spokenText) {
  isRecording = false;
  setStatus("● Ready", false);
  if (spokenText && spokenText.trim()) {
    handleVoiceCommand(spokenText.trim());
  }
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
  setStatus("● Ready", false);
}

function fallbackSpeak(text) {
  if (!text) {
    afterSpeechEnds();
    return;
  }
  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.98;
      u.pitch = 1.0;
      u.onend = afterSpeechEnds;
      u.onerror = afterSpeechEnds;
      window.speechSynthesis.speak(u);
      return;
    } catch (e) {}
  }
  try {
    if (window.AndroidBridge && window.AndroidBridge.speakNative) {
      window.AndroidBridge.speakNative(text);
    }
  } catch (e) {}
  afterSpeechEnds();
}

function playBlobUrl(audioUrl) {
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
    fallbackSpeak(voiceText);
  });
}

async function speakAuto(force) {
  if (!voiceText || !voiceEnabled) {
    afterSpeechEnds();
    return;
  }
  if (!force && voiceText === lastSpoken) return;
  lastSpoken = voiceText;
  isSpeaking = true;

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
      return fallbackSpeak(voiceText);
    }
    const blob = await res.blob();
    const audioUrl = URL.createObjectURL(blob);
    audioCache[voiceText] = audioUrl;
    playBlobUrl(audioUrl);
  } catch (e) {
    fallbackSpeak(voiceText);
  }
}

function sealChatNow(customMsg) {
  unlocked = false;
  localStorage.setItem("gnvox_locked", "1");
  awaitingNewName = false;
  currentAppFilter = "BLOCKED";
  updateHeaderBadges();
  const msg = customMsg || "Understood boss. Private records are permanently sealed until you speak or enter your 4-digit code.";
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
  if (/set|change|new|code|pin|name/.test(lower)) return false;
  return /\b(lock|locked|log|look|lok|seal|sealed)\b|ലോക്ക്|ചാറ്റ് ലോക്ക്|लॉक/.test(lower);
}

function triggerMultilingualLock(raw) {
  let lockMsg = "Understood boss. Chat locked and private records remain sealed even if you close the app.";
  if (/[\u0D00-\u0D7F]/.test(raw)) {
    lockMsg = "ശരി ബോസ്, ചാറ്റ് ലോക്ക് ചെയ്തു. കോഡ് നൽകാതെ ഇത് തുറക്കില്ല.";
  } else if (/[\u0900-\u097F]/.test(raw)) {
    lockMsg = "ठीक है बॉस, चैट लॉक कर दी गई है। बिना कोड के यह नहीं खुलेगी।";
  }
  sealChatNow(lockMsg);
}

function openWhatsAppChat(phone10, msgText) {
  const waHost = ["wa", "me"].join(".");
  const waUrl = ["https:/", waHost, "91" + phone10].join("/") + "?text=" + encodeURIComponent(msgText || "");
  window.open(waUrl, "_blank");
}

function tryVoiceCall(raw) {
  const lower = raw.toLowerCase();
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");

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

  const waSendMatch = raw.match(/(?:send|write)\s+(?:a\s+)?(?:(?:whatsapp|whats\s*app)\s+)?(?:msg|message)\s+(?:to\s+)?([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)(?:\s+(?:saying|that|text|message)\s+(.+))?$/i);
  if (waSendMatch) {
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

  const schedCallMatch = raw.match(/(?:call|dial|ring)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20}?)\s+(?:at|in)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (schedCallMatch) {
    const person = schedCallMatch[1].trim();
    const cKey = normalizeContactKey(person);
    const savedNum = contacts[cKey];
    if (!savedNum) {
      localStorage.setItem("gnvox_pending_contact", person);
      const msg = "Boss, save " + person + "'s 10-digit number first so I can call them automatically at " + schedCallMatch[2] + ".";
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
    const now = new Date();
    const target = new Date();
    target.setHours(hr, min, 0, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    const delayMs = target.getTime() - now.getTime();
    const labelTime = schedCallMatch[2] + ":" + String(min).padStart(2, "0") + (mer ? (" " + mer.toUpperCase()) : "");

    try {
      if (window.AndroidBridge && window.AndroidBridge.scheduleNativeCall) {
        window.AndroidBridge.scheduleNativeCall(savedNum, person, target.getTime());
      }
    } catch (e) {}

    setTimeout(function () {
      voiceText = "Boss, placing your scheduled call to " + person + " now.";
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = voiceText;
      speakAuto(true);
      setTimeout(function () { window.location.href = "tel:+91" + savedNum; }, 1000);
    }, delayMs);

    const msg = "Scheduled call to " + person + " at " + labelTime + ", boss. I will dial automatically at that exact time.";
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

  if (!unlocked) {
    const sealedMsg = "Chat is locked, boss. Speak or enter your 4-digit PIN to unlock first.";
    voiceText = sealedMsg;
    if (box) box.textContent = sealedMsg;
    speakAuto(true);
    openPin();
    return;
  }

  if (/\b(turn\s+off\s+alert|stop\s+alert|dismiss\s+alert|cancel\s+alert|stop\s+repeating)\b/.test(lower)) {
    stopRepeatingAlert(true);
    return;
  }

  if (wakePresent && /\b(active|activate|mic on|turn on|wake up|start|ആക്ടിവേറ്റ്|ഓൺ|चालू)\b/.test(lower) && !/sleep|alarm|wifi|hotspot|bluetooth/.test(lower)) {
    voiceEnabled = true;
    updateHeaderBadges();
    const msg = "Listening active now, boss. How can I help you?";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(manualMicWake, 2200);
    return;
  }

  if (/\b(turn off|switch off|go off|deactivate|stop listening|mic off|ഓഫ്|ബന്ദ്|बंद करो)\b/.test(lower) && !/sleep|alarm|alert|wifi|hotspot|bluetooth/.test(lower)) {
    if (isRecording && mediaRec) {
      try { mediaRec.stop(); } catch (e) {}
    }
    const msg = "Mic turned off, boss. Say Hey " + aideName + " active or tap the mic whenever you want me to listen again.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (awaitingNewName) {
    awaitingNewName = false;
    const cleanNew = text.replace(/^(?:your\s+name\s+is|call\s+you|it\s+is|make\s+it|new\s+name\s+is)\s+/i, "").replace(/[^a-zA-Z\u0D00-\u0D7F\u0900-\u097F]/g, "").trim();
    if (cleanNew.length >= 2) {
      return handleVoiceCommand("Change your name to " + cleanNew);
    }
  }

  if (box) box.textContent = "“" + rawText + "”";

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
    const msg = "Blocked calls from " + rawTarget + ", boss. Any incoming call from " + rawTarget + " will be rejected automatically.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (/\b(turn\s+off|dismiss|cancel|stop)\s+(?:the\s+|my\s+)?alarm\b/.test(lower)) {
    const msg = "Dismissing your active alarm now, boss.";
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

  const timerMatch = lower.match(/\b(?:remind\s+me\s+in|set\s+(?:a\s+)?timer\s+for)\s+(\d{1,3})\s*(?:min|mins|minute|minutes)\b(?:\s+to\s+(.+))?/i);
  if (timerMatch) {
    const mins = parseInt(timerMatch[1], 10);
    const taskLabel = (timerMatch[2] || "GN-VOX Reminder").trim();
    const msg = "Setting a " + mins + "-minute timer for " + taskLabel + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.setTimer) {
        window.AndroidBridge.setTimer(mins * 60, taskLabel);
      }
    }, 700);
    return;
  }

  const alarmMatch = lower.match(/(?:wake\s+(?:me\s+)?up|walk\s+up\s+me|set\s+(?:an\s+)?alarm)\s+(?:at\s+|in\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (alarmMatch) {
    let hr = parseInt(alarmMatch[1], 10);
    const min = alarmMatch[2] ? parseInt(alarmMatch[2], 10) : 0;
    const mer = (alarmMatch[3] || "").replace(/\./g, "").toLowerCase();
    if (mer === "pm" && hr < 12) hr += 12;
    if (mer === "am" && hr === 12) hr = 0;
    const labelTime = alarmMatch[1] + ":" + String(min).padStart(2, "0") + (mer ? (" " + mer.toUpperCase()) : "");
    const msg = "Setting your wake-up alarm for " + labelTime + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.setAlarm) {
        window.AndroidBridge.setAlarm(hr, min, "GN-VOX Wake Up");
      }
    }, 800);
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

  const ytMatch = rawText.match(/play\s+(.+?)\s+(?:in|on)\s+youtube/i);
  if (ytMatch) {
    const vidQuery = ytMatch[1].trim();
    const msg = "Opening YouTube to play " + vidQuery + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.playYouTube) {
        window.AndroidBridge.playYouTube(vidQuery);
      } else {
        const ytHost = ["www", "youtube", "com"].join(".");
        window.open(["https:/", ytHost, "results?search_query=" + encodeURIComponent(vidQuery)].join("/"), "_blank");
      }
    }, 800);
    return;
  }

  const spotifyMatch = rawText.match(/play\s+(.+?)(?:\s+(?:in|on)\s+spotify)?$/i);
  if (spotifyMatch && !/youtube|alarm|game/i.test(rawText)) {
    const songQuery = spotifyMatch[1].trim();
    const msg = "Opening Spotify to play " + songQuery + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.playSpotify) {
        window.AndroidBridge.playSpotify(songQuery);
      } else {
        const spHost = ["open", "spotify", "com"].join(".");
        window.open(["https:/", spHost, "search", encodeURIComponent(songQuery)].join("/"), "_blank");
      }
    }, 800);
    return;
  }

  const locateMatch = text.match(/\b(?:locate|find\s+location\s+of|where\s+is)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,20})/i);
  if (locateMatch) {
    const who = locateMatch[1].trim();
    const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");
    const cKey = normalizeContactKey(who);
    if (contacts[cKey]) {
      const msg = "Opening WhatsApp with " + who + " to check or request live location, boss.";
      voiceText = msg;
      if (box) box.textContent = msg;
      speakAuto(true);
      setTimeout(function () { openWhatsAppChat(contacts[cKey], "Hey, please share your live location."); }, 800);
      return;
    }
    const msg = "Opening Google Maps to search for " + who + ", boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      window.open("https://google.com" + encodeURIComponent(who), "_blank");
    }, 800);
    return;
  }

  const mapsMatch = lower.match(/\b(?:open\s+)?(?:google\s+)?maps?\b(?:\s+(?:to|for)\s+(.+))?/i);
  if (mapsMatch) {
    const dest = (mapsMatch[1] || "").trim();
    const msg = dest ? ("Opening Google Maps navigation to " + dest + ", boss.") : "Opening Google Maps now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (dest) {
        window.open("https://google.com" + encodeURIComponent(dest), "_blank");
      } else if (window.AndroidBridge && window.AndroidBridge.openApp) {
        window.AndroidBridge.openApp("com.google.android.apps.maps");
      }
    }, 700);
    return;
  }

  if (/\b(wifi|wi-fi|hotspot|bluetooth|settings|silent\s+mode)\b/.test(lower)) {
    const msg = "Opening phone connectivity settings now, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () {
      if (window.AndroidBridge && window.AndroidBridge.openSettings) {
        window.AndroidBridge.openSettings(lower);
      }
    }, 700);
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
    const msg = "Story watch armed for " + person + ", boss. I will automatically open Instagram or WhatsApp and alert you when " + person + " posts a story.";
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
      window.open(["https:/", igHost, encodeURIComponent(handle)].join("/"), "_blank");
    }, 800);
    return;
  }

  if (/\b(stop|clear|cancel)\s+(?:all\s+)?(?:alert|alerts|notification|notifications)\b/.test(lower)) {
    notifyUrgentLive = false;
    vipWatchList = [];
    autoCallBackList = [];
    localStorage.removeItem("gnvox_vip_watch");
    localStorage.removeItem("gnvox_autocallback");
    syncNativeWatchlist();
    stopRepeatingAlert(false);
    const msg = "All voice alerts and auto-callbacks turned off, boss.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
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
    const msg = "VIP alert set for " + person + ", boss. I will alert you out loud and repeat every 5 minutes until you open the app or say Turn off alert.";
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
    const msg = "Understood boss. I will alert you out loud and repeat every 5 minutes until acknowledged whenever a serious message or call arrives.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (isLockCommand(text)) {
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

  if (tryVoiceCall(text)) {
    return;
  }

  setStatus("● Checking...", false);
  try {
    const res = await fetch(apiPath("ask"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: text, unlocked: unlocked, mode: mode, lastVerifiedFact: lastVerifiedFact })
    });
    const d = await res.json();
    if (d.action === "LOCK_CHAT") {
      sealChatNow(d.voice);
      return;
    }
    if (d.action ===
