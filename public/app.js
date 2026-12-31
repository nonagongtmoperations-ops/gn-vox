localStorage.removeItem("gnvox_locked");
let unlocked = true;
let entered = false;
let handsFree = true;
let alexaActive = true;
let notifyUrgentLive = false;
let vipWatchList = JSON.parse(localStorage.getItem("gnvox_vip_watch") || "[]");
let lastAnnouncedId = Number(localStorage.getItem("gnvox_last_urgent_id") || "0");
let awaitingUpdateReply = false;
let awaitingNewName = false;
let aideName = localStorage.getItem("gnvox_aide_name") || "Aide";
let myPinCode = "";
let mode = new URLSearchParams(window.location.search).get("client") || "live";
let activeTab = "VERIFIED";
let allItems = [];
let voiceText = "";
let lastSpoken = "";
let isSpeaking = false;
let pin = "";
let activeAudio = new Audio();
let mediaRec = null;
let audioChunks = [];
let isRecording = false;
let audioCtx = null;
const audioCache = {};

function apiPath(route) {
  return ["", "api", route].join("/");
}

function updateHeaderBadges() {
  const pill = document.getElementById("modePill");
  if (pill) {
    const label = mode.charAt(0).toUpperCase() + mode.slice(1);
    const stateTag = alexaActive ? "" : " (Off)";
    pill.textContent = (aideName && aideName !== "Aide" ? (aideName + " • " + label) : label) + stateTag;
  }

  const b = document.getElementById("lockBtn");
  if (!b) return;
  if (unlocked) {
    b.textContent = myPinCode ? ("Open (" + myPinCode + ")") : "Open";
    b.className = "px-2.5 py-1 rounded-full text-xs text-emerald-400 bg-emerald-950/50 border border-emerald-800/50";
  } else {
    b.textContent = "Sealed";
    b.className = "px-2.5 py-1 rounded-full text-xs text-red-400 bg-[#1F1315] border border-red-900/50";
  }
}

function sealChatNow(customMsg) {
  unlocked = false;
  handsFree = false;
  awaitingUpdateReply = false;
  awaitingNewName = false;
  activeTab = "BLOCKED";
  updateHeaderBadges();
  const msg = customMsg || "Understood boss. Private records are now sealed.";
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

function setStatus(txt, active) {
  const b = document.getElementById("voiceBadge");
  if (b) b.textContent = txt;
  const orb = document.getElementById("micOrb");
  if (orb) {
    orb.className = active
      ? "w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0 ring-4 ring-red-500/30 animate-pulse transition"
      : alexaActive
        ? "w-10 h-10 rounded-full bg-white text-[#0D0D0D] flex items-center justify-center shrink-0 active:scale-95 transition"
        : "w-10 h-10 rounded-full bg-[#2A2A2A] text-[#8E8EA0] flex items-center justify-center shrink-0 active:scale-95 transition";
  }
}

function afterSpeechEnds() {
  isSpeaking = false;
  if (!alexaActive) {
    setStatus("● Off (Say 'Hey " + aideName + " activate')", false);
  } else {
    setStatus("● Ready (" + (aideName !== "Aide" ? "Say 'Hey " + aideName + "'" : "Tap Mic") + ")", false);
  }
  if (entered && handsFree && unlocked && !isRecording) {
    setTimeout(function () {
      if (handsFree && unlocked && !isRecording && !isSpeaking) {
        manualMicWake(true);
      }
    }, 500);
  }
}

function fallbackSpeak(text, reason) {
  if (reason) {
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = "[" + reason + "] " + text;
  }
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
    fallbackSpeak(voiceText, "");
  });
}

async function speakAuto(force) {
  if (!voiceText) return;
  if (!force && voiceText === lastSpoken) return;
  lastSpoken = voiceText;
  isSpeaking = true;

  if (isRecording && mediaRec && mediaRec.state === "recording") {
    try { mediaRec.stop(); } catch (e) {}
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
    "ഇരുപത്തി": "2", "മുപ്പത്തി": "3", "നാല്പത്തി": "4", "അൻപത്തി": "5",
    "അറുപത്തി": "6", "എഴുപത്തി": "7", "എൺപത്തി": "8", "തൊണ്ണൂറ്റി": "9",
    "शून्य": "0", "एक": "1", "दो": "2", "तीन": "3", "चार": "4",
    "पांच": "5", "पाँच": "5", "छह": "6", "सात": "7", "आठ": "8", "नौ": "9"
  };
  Object.keys(mlMap).forEach(function (k) {
    s = s.split(k).join(" " + mlMap[k] + " ");
  });
  s = s.replace(/\b(hundred|thousand)\b/g, " ");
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

function isLockCommand(raw) {
  const lower = raw.toLowerCase();
  if (/set|change|new|code|pin|name/.test(lower)) return false;
  return /\b(lock|locked|log|look|lok|seal|sealed)\b|ലോക്ക്|ചാറ്റ് ലോക്ക്|लॉक/.test(lower);
}

function triggerMultilingualLock(raw) {
  let lockMsg = "Understood boss. Chat locked and private records are sealed.";
  if (/[\u0D00-\u0D7F]/.test(raw)) {
    lockMsg = "ശരി ബോസ്, ചാറ്റ് ലോക്ക് ചെയ്തു. വിവരങ്ങൾ ഇപ്പോൾ സുരക്ഷിതമാണ്.";
  } else if (/[\u0900-\u097F]/.test(raw)) {
    lockMsg = "ठीक है बॉस, चैट लॉक कर दी गई है। निजी रिकॉर्ड अब सुरक्षित हैं।";
  }
  sealChatNow(lockMsg);
}

function tryVoiceCall(raw) {
  const lower = raw.toLowerCase();
  const contacts = JSON.parse(localStorage.getItem("gnvox_contacts") || "{}");

  const saveMatch = raw.match(/(?:save|add|store)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F]{2,20})(?:'s)?\s*(?:number|phone|contact)?\s*(?:is|as|to)?\s*(\+?\d[\d\s-]{8,14})/i);
  if (saveMatch) {
    const cName = saveMatch[1].trim();
    const cNum = saveMatch[2].replace(/\D+/g, "").slice(-10);
    if (cNum.length === 10) {
      contacts[cName.toLowerCase()] = cNum;
      localStorage.setItem("gnvox_contacts", JSON.stringify(contacts));
      const msg = "Saved " + cName + "'s number as " + cNum + ", boss. Say Call " + cName + " anytime.";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
      return true;
    }
  }

  if (!/\b(call|dial|ring|വിളിക്കൂ|കോൾ|कॉल)\b/.test(lower)) return false;
  if (/if\s+any\s+urgent|msg\s+or\s+call|notify|alert/.test(lower)) return false;

  const digits = raw.replace(/\D+/g, "");
  if (digits.length >= 10) {
    const num = digits.slice(-10);
    const msg = "Calling " + num + " now, boss.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () { window.location.href = "tel:+91" + num; }, 900);
    return true;
  }

  const nameMatch = raw.match(/(?:call|dial|ring|വിളിക്കൂ|കോൾ|कॉल)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F]{2,20})/i);
  const targetName = nameMatch ? nameMatch[1].trim() : "";

  if (targetName && contacts[targetName.toLowerCase()]) {
    const savedNum = contacts[targetName.toLowerCase()];
    const msg = "Calling " + targetName + " now, boss.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    setTimeout(function () { window.location.href = "tel:+91" + savedNum; }, 900);
    return true;
  }

  const matchedItem = allItems.find(function (i) {
    return targetName && (i.title + " " + i.detail).toLowerCase().includes(targetName.toLowerCase());
  }) || allItems[0];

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

  const who = targetName || "that contact";
  const msg = "Boss, I don't have " + who + "'s number saved yet. Say Save " + who + " number followed by the 10 digits, or tell me the number directly.";
  voiceText = msg;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = msg;
  speakAuto(true);
  return true;
}

function hasWakeWord(raw) {
  if (!aideName || aideName === "Aide") return true;
  const prefix = aideName.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = new RegExp("(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)\\s+" + prefix + "|\\b" + prefix + "[a-zA-Z\\u0D00-\\u0D7F\\u0900-\\u097F]*\\b", "i");
  return rx.test(raw);
}

function stripWakePrefix(raw) {
  if (!aideName || aideName === "Aide") return raw;
  const prefix = aideName.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = new RegExp("^(?:hey|hi|ok|okay|hello|ഹേ|ഹായ്|हे)?\\s*" + prefix + "[a-zA-Z\\u0D00-\\u0D7F\\u0900-\\u097F]*[,\\s]*", "i");
  const cleaned = raw.replace(rx, "").trim();
  return cleaned || ("Yes boss, " + aideName + " is active and listening.");
}

async function handleVoiceCommand(spoken, fromAutoLoop) {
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

  if (!alexaActive) {
    if (wakePresent && /\b(activate|active|turn on|wake up|start|on|ആക്ടിവേറ്റ്|ഓൺ|चालू)\b/.test(lower)) {
      alexaActive = true;
      handsFree = true;
      updateHeaderBadges();
      const msg = "I am active now, boss. How can I help you?";
      voiceText = msg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
      speakAuto(true);
    } else {
      afterSpeechEnds();
    }
    return;
  }

  if (/\b(turn off|switch off|go off|deactivate|shut down|power off|ഓഫ്|ബന്ദ്|बंद करो)\b/.test(lower) && !/sleep/.test(lower)) {
    alexaActive = false;
    updateHeaderBadges();
    const msg = "Turning off active mode, boss. Say Hey " + aideName + " activate whenever you need me.";
    voiceText = msg;
    const box = document.getElementById("voiceBox");
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (awaitingNewName && unlocked) {
    awaitingNewName = false;
    const cleanNew = text.replace(/^(?:your\s+name\s+is|call\s+you|it\s+is|make\s+it|new\s+name\s+is)\s+/i, "").replace(/[^a-zA-Z\u0D00-\u0D7F\u0900-\u097F]/g, "").trim();
    if (cleanNew.length >= 2) {
      return handleVoiceCommand("Change your name to " + cleanNew, false);
    }
  }

  const isUpdateAnswer = awaitingUpdateReply && /\b(yes|yeah|yep|sure|ok|okay|show|want|today|update|all|അതെ|കാണിക്കൂ|हां|दिखाओ)\b/i.test(rawText);
  const isNamingCmd = /(?:your\s+name\s+is|call\s+you|name\s+you|change\s+(?:your\s+)?name|rename\s+you|new\s+name|പേര്|नाम\s*बदल)/i.test(rawText);
  const isLockCmd = unlocked && isLockCommand(rawText);

  if (fromAutoLoop && unlocked && aideName !== "Aide" && !wakePresent && !isUpdateAnswer && !isNamingCmd && !isLockCmd) {
    afterSpeechEnds();
    return;
  }

  awaitingUpdateReply = false;
  const box = document.getElementById("voiceBox");
  if (box) box.textContent = "“" + rawText + "”";

  if (/\b(stop|clear|cancel)\s+(?:all\s+)?(?:alert|alerts|notification|notifications)\b/.test(lower)) {
    notifyUrgentLive = false;
    vipWatchList = [];
    localStorage.removeItem("gnvox_vip_watch");
    const msg = "Custom voice alerts turned off, boss. I will still alert you for true emergencies.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  const vipMatch = text.match(/(?:alert|notify|inform|tell)\s+me\s+(?:if|when)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F\s]{2,24}?)\s+(?:msg|msgs|message|messages|call|calls|texts)/i);
  if (vipMatch && !/\bany\b/i.test(vipMatch[1])) {
    const person = vipMatch[1].trim();
    if (!vipWatchList.some((p) => p.toLowerCase() === person.toLowerCase())) {
      vipWatchList.push(person);
      localStorage.setItem("gnvox_vip_watch", JSON.stringify(vipWatchList));
    }
    const maxId = allItems.reduce((mx, it) => Math.max(mx, Number(it.id) || 0), lastAnnouncedId);
    lastAnnouncedId = maxId;
    localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
    const msg = "VIP alert set for " + person + ", boss. I will notify you out loud when " + person + " messages or calls.";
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
    const msg = "Understood boss. I will alert you out loud whenever a serious message or call arrives.";
    voiceText = msg;
    if (box) box.textContent = msg;
    speakAuto(true);
    return;
  }

  if (isLockCmd) {
    triggerMultilingualLock(text);
    return;
  }

  if (unlocked && tryVoiceCall(text)) {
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
    if (d.action === "LOCK_CHAT") {
      sealChatNow(d.voice);
      return;
    }
    if (d.action === "SLEEP_ON" && /notify|alert|urgent|call|msg|message/.test(lower)) {
      notifyUrgentLive = true;
      const maxId = allItems.reduce((mx, it) => Math.max(mx, Number(it.id) || 0), lastAnnouncedId);
      lastAnnouncedId = maxId;
      localStorage.setItem("gnvox_last_urgent_id", String(lastAnnouncedId));
    }
    if (d.action === "ASK_NEW_NAME") {
      awaitingNewName = true;
    }
    if (d.action === "SET_NAME" && d.aideName) {
      aideName = d.aideName;
      localStorage.setItem("gnvox_aide_name", aideName);
      updateHeaderBadges();
    }
    if (d.action === "SET_PIN" && d.pinCode) {
      myPinCode = d.pinCode;
      updateHeaderBadges();
    }
    if (d.mode && d.mode !== mode) {
      mode = d.mode;
    }
    if (d.action === "SHOW_TAB" && d.tab) {
      activeTab = d.tab;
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
    setStatus("● Ready", false);
  }
}

function sendTypedCmd() {
  entered = true;
  try { activeAudio.play().catch(function () {}); } catch (e) {}
  const inp = document.getElementById("cmdInput");
  if (!inp) return;
  const val = inp.value.trim();
  if (!val) return;
  inp.value = "";
  handleVoiceCommand(val, false);
}

function fallbackBrowserSpeech(fromAutoLoop) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    afterSpeechEnds();
    return;
  }
  const rec = new SR();
  rec.lang = "en-IN";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onstart = function () { setStatus("● Listening (Speak freely)...", true); };
  rec.onresult = function (e) {
    const t = e.results[0][0].transcript;
    handleVoiceCommand(t, fromAutoLoop);
  };
  rec.onerror = function () { afterSpeechEnds(); };
  rec.start();
}

async function manualMicWake(autoTriggered) {
  entered = true;
  if (!autoTriggered) {
    handsFree = true;
    alexaActive = true;
    updateHeaderBadges();
  }
  if (isSpeaking) return;

  if (isRecording && mediaRec) {
    mediaRec.stop();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    fallbackBrowserSpeech(Boolean(autoTriggered));
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
    mediaRec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);

    let heardSpeech = false;
    let silenceStart = Date.now();
    const recordStart = Date.now();
    let monitorTimer = null;

    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === "suspended") await audioCtx.resume();
        const src = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const dataArr = new Uint8Array(analyser.frequencyBinCount);

        monitorTimer = setInterval(function () {
          if (!isRecording) return;
          analyser.getByteFrequencyData(dataArr);
          let sum = 0;
          for (let i = 0; i < dataArr.length; i++) sum += dataArr[i];
          const avg = sum / dataArr.length;

          if (avg > 15) {
            heardSpeech = true;
            silenceStart = Date.now();
            setStatus("● Hearing you (Finish speaking)...", true);
          } else {
            const silentMs = Date.now() - silenceStart;
            const totalMs = Date.now() - recordStart;
            if ((heardSpeech && silentMs > 1500) || (!heardSpeech && totalMs > 6000) || totalMs > 25000) {
              if (mediaRec && mediaRec.state === "recording") mediaRec.stop();
            }
          }
        }, 150);
      }
    } catch (e) {}

    mediaRec.ondataavailable = function (e) {
      if (e.data && e.data.size > 0) audioChunks.push(e.data);
    };
    mediaRec.onstop = async function () {
      isRecording = false;
      if (monitorTimer) clearInterval(monitorTimer);
      stream.getTracks().forEach(function (t) { t.stop(); });
      const hint = document.getElementById("micHint");
      if (hint) {
        hint.textContent = alexaActive
          ? ("Say 'Hey " + aideName + "' • 'Hey " + aideName + " turn off' to sleep")
          : ("Off • Say 'Hey " + aideName + " activate' to wake");
      }
      if (!heardSpeech && autoTriggered) {
        afterSpeechEnds();
        return;
      }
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
        await handleVoiceCommand(d.text, Boolean(autoTriggered));
      } catch (err) {
        afterSpeechEnds();
      }
    };
    isRecording = true;
    mediaRec.start(250);
    setStatus(
      !alexaActive
        ? ("● Standby (Say 'Hey " + aideName + " activate')")
        : autoTriggered
          ? ("● Listening for 'Hey " + aideName + "'")
          : "● Speak full sentence...",
      alexaActive
    );
  } catch (err) {
    fallbackBrowserSpeech(Boolean(autoTriggered));
  }
}

function enterApp() {
  entered = true;
  handsFree = true;
  alexaActive = true;
  if (unlocked) awaitingUpdateReply = true;
  try { activeAudio.play().catch(function () {}); } catch (e) {}
  const ov = document.getElementById("entryOverlay");
  if (ov) ov.classList.add("hidden");
  const lockBtn = document.getElementById("lockBtn");
  if (lockBtn) lockBtn.onclick = handleLockButton;
  const badge = document.getElementById("voiceBadge");
  if (badge) badge.onclick = function () { manualMicWake(false); };
  const box = document.getElementById("voiceBox");
  if (box) box.onclick = function () { speakAuto(true); };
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
    empty.textContent = unlocked ? "No records in this view." : "Chat sealed. Speak or enter your 4-digit code to view.";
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
    proofBtn.onclick = function () {
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = item.proof_receipt;
    };

    const lockBtn = document.createElement("button");
    lockBtn.className = "hover:text-white";
    lockBtn.textContent = "Audit";
    lockBtn.onclick = function () {
      const msg = "Confidence fixed at " + item.confidence_pct + "% based on " + item.proof_receipt + ". Score cannot be changed without new verified evidence.";
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = msg;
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
    body: JSON.stringify({ code: codeStr, mode: mode })
  });
  const d = await res.json();
  if (d.unlocked) {
    unlocked = true;
    handsFree = true;
    alexaActive = true;
    awaitingUpdateReply = true;
    if (d.aideName) {
      aideName = d.aideName;
      localStorage.setItem("gnvox_aide_name", aideName);
    }
    updateHeaderBadges();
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
  const query = apiPath("state") + "?unlocked=" + (unlocked ? "1" : "0") + "&mode=" + encodeURIComponent(mode);
  const res = await fetch(query);
  const d = await res.json();
  allItems = d.items || [];
  if (d.aideName) {
    aideName = d.aideName;
    localStorage.setItem("gnvox_aide_name", aideName);
  }
  if (d.pinCode) {
    myPinCode = d.pinCode;
  }
  updateHeaderBadges();
  if (!unlocked) activeTab = "BLOCKED";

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
      voiceText = alertMsg;
      const box = document.getElementById("voiceBox");
      if (box) box.textContent = alertMsg;
      activeTab = newMatch.bucket;
      setTab(newMatch.bucket);
      speakAuto(true);
      return;
    }
  }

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

setInterval(function () {
  if (entered && !isRecording && !isSpeaking) refresh(false);
}, 4000);

refresh(false);
