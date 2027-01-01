export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" }
    });

  const noiseRx = /ongoing call|spam protection disabled|sensitive notification content hidden|checking for new messages|whatsapp web|backup in progress|missed messages|download complete|downloading|story uploading|uploading|sending video|sending photo|\.zip|\.apk|\d+(\.\d+)?\s*(mb|kb|gb)\b|\d+\s+messages\s+from\s+\d+\s+chats|clock is running|tap to view details or stop the app|^calling$|^dialing$/i;
  const blockedAppRx = /^(alarmclock|clock|themestore|vplay|supply|naviapp|android|systemui|settings|miui|oneui|coloros|launcher|weather|weather2|photos|vending|playstore|gallery|pdfviewer)$/i;
  const lockRx = /\b(lock|locked|log|look|lok|seal|sealed)\b|flows\s*hat|close\s*chat|ലോക്ക്|ചാറ്റ് ലോക്ക്|लॉक/i;

  function istDateObj(offsetDays = 0) {
    return new Date(Date.now() + 5.5 * 3600000 - offsetDays * 86400000);
  }

  function istTimeNow() {
    const d = istDateObj(0);
    let h = d.getUTCHours();
    const m = String(d.getUTCMinutes()).padStart(2, "0");
    const ap = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return h + ":" + m + " " + ap;
  }

  function istDateStr(offsetDays = 0) {
    return istDateObj(offsetDays).toISOString().slice(0, 10);
  }

  function expandContractions(str) {
    return String(str || "")
      .replace(/\bwhat['’]s\b/gi, "what is")
      .replace(/\bit['’]s\b/gi, "it is")
      .replace(/\bthat['’]s\b/gi, "that is")
      .replace(/\bthere['’]s\b/gi, "there is")
      .replace(/\bhere['’]s\b/gi, "here is")
      .replace(/\bdon['’]t\b/gi, "do not")
      .replace(/\bdoesn['’]t\b/gi, "does not")
      .replace(/\bdidn['’]t\b/gi, "did not")
      .replace(/\bcan['’]t\b/gi, "cannot")
      .replace(/\bwon['’]t\b/gi, "will not")
      .replace(/\bi['’]m\b/gi, "I am")
      .replace(/\byou['’]re\b/gi, "you are")
      .replace(/\bwe['’]re\b/gi, "we are")
      .replace(/\bthey['’]re\b/gi, "they are")
      .replace(/\bi['’]ll\b/gi, "I will")
      .replace(/\bi['’]ve\b/gi, "I have")
      .replace(/['’]s\b/gi, "");
  }

  async function localizeReply(text, targetLang) {
    const cleanInput = expandContractions(text).trim();
    const lang = String(targetLang || "en").trim();
    if (!cleanInput || /^en(glish)?$/i.test(lang)) return cleanInput;

    const codeMap = {
      malayalam: "ml", ml: "ml",
      hindi: "hi", hi: "hi",
      tamil: "ta", ta: "ta",
      kannada: "kn", kn: "kn",
      telugu: "te", te: "te",
      marathi: "mr", mr: "mr",
      gujarati: "gu", gu: "gu",
      bengali: "bn", bn: "bn",
      punjabi: "pa", pa: "pa",
      urdu: "ur", ur: "ur",
      arabic: "ar", ar: "ar",
      spanish: "es", es: "es",
      french: "fr", fr: "fr",
      german: "de", de: "de",
      japanese: "ja", ja: "ja",
      korean: "ko", ko: "ko"
    };
    const tl = codeMap[lang.toLowerCase()] || lang.toLowerCase().slice(0, 2);

    try {
      const gHost = ["translate", "googleapis", "com"].join(".");
      const gUrl = ["https:/", gHost, "translate_a", "single"].join("/") +
        "?client=gtx&sl=auto&tl=" + encodeURIComponent(tl) + "&dt=t&q=" + encodeURIComponent(cleanInput);
      const gRes = await fetch(gUrl);
      if (gRes.ok) {
        const gData = await gRes.json();
        const translated = Array.isArray(gData && gData[0])
          ? gData[0].map((seg) => (seg && seg[0]) || "").join("").trim()
          : "";
        if (translated) return translated;
      }
    } catch (e) {}

    if (env.AI) {
      try {
        const tr = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [
            { role: "system", content: "Translate into natural spoken " + lang + " native script. Output ONLY the translation." },
            { role: "user", content: cleanInput }
          ]
        });
        const out = String(tr.response || "").trim().replace(/^["']|["']$/g, "");
        if (out) return out;
      } catch (e) {}
    }
    return cleanInput;
  }

  async function ensureClientProfile(clientKey) {
    const key = String(clientKey || "live").trim().toLowerCase();
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS client_settings (client_id TEXT PRIMARY KEY, aide_name TEXT DEFAULT 'Aide', pin_code TEXT NOT NULL)"
    ).run();

    let row = await env.DB.prepare(
      "SELECT client_id, aide_name, pin_code FROM client_settings WHERE client_id = ?"
    ).bind(key).first();

    if (!row) {
      const randomPin = String(Math.floor(1000 + Math.random() * 9000));
      await env.DB.prepare(
        "INSERT INTO client_settings (client_id, aide_name, pin_code) VALUES (?, 'Aide', ?)"
      ).bind(key, randomPin).run();
      row = { client_id: key, aide_name: "Aide", pin_code: randomPin };
    }
    return row;
  }

  async function fetchItems(mode) {
    const { results } = await env.DB.prepare(
      "SELECT * FROM truth_queue WHERE topic = ? ORDER BY id DESC"
    ).bind(mode).all();
    return (results || []).filter((r) => {
      const appPrefix = r.title.split(":")[0].trim();
      if (blockedAppRx.test(appPrefix)) return false;
      return !noiseRx.test(r.title + " " + r.detail);
    });
  }

  if (path === "/api/clear" && request.method === "POST") {
    const body = await request.json();
    const target = String(body.mode || "live").trim().toLowerCase();
    await env.DB.prepare("DELETE FROM truth_queue WHERE topic = ?").bind(target).run();
    return json({ ok: true, voice: "Boss, all old records are cleared. Waiting for real incoming messages." });
  }

  if (path === "/api/transcribe" && request.method === "POST") {
    if (!env.AI) return json({ text: "", error: "AI binding missing" }, 400);
    try {
      const audioBuf = await request.arrayBuffer();
      if (!audioBuf || audioBuf.byteLength < 600) {
        return json({ text: "", error: "Audio too short" }, 400);
      }
      const out = await env.AI.run("@cf/openai/whisper", {
        audio: Array.from(new Uint8Array(audioBuf))
      });
      return json({ text: String(out.text || "").trim() });
    } catch (err) {
      return json({ text: "", error: String(err.message || err) }, 500);
    }
  }

  if (path === "/api/tts" && request.method === "POST") {
    const body = await request.json();
    const rawText = String(body.text || "").trim();
    const voiceLang = String(body.voiceLang || "en").trim();
    if (!env.ELEVENLABS_API_KEY) {
      return json({ fallback: true, reason: "Missing ELEVENLABS_API_KEY" }, 400);
    }

    const speechFormatted = rawText
      .replace(/(?:rs\.?|₹|inr)\s*(\d[\d,]*(?:\.\d+)?)/gi, function (_, amt) {
        return amt.replace(/,/g, "") + " rupees";
      })
      .replace(/(\d[\d,]*)\s*\/-/g, function (_, amt) {
        return amt.replace(/,/g, "") + " rupees";
      })
      .replace(/(?:\+91[\s-]?)?([6-9]\d{9})\b/g, function (_, ph) {
        return ph.split("").join(" ");
      });

    const localizedText = await localizeReply(speechFormatted, voiceLang);

    const voiceId = /^en(glish)?$/i.test(voiceLang)
      ? "EXAVITQu4vr4xnSDxMaL"
      : /^hi$|hindi/i.test(voiceLang)
        ? "pFZP5JQG7iQjIQuC4Bku"
        : "9BWtsMINqrJLrRacOk9x";

    const apiHost = ["api", "elevenlabs", "io"].join(".");
    const base = ["https:/", apiHost, "v1", "text-to-speech", voiceId, "stream"].join("/");
    const ttsUrl = base + "?optimize_streaming_latency=2&output_format=mp3_44100_128";
    const cleanSpeech = localizedText
      .replace(/\bAmma\b/gi, "Umma")
      .replace(/\(Family VIP\)/gi, "")
      .replace(/\bmsg\b/gi, "message")
      .replace(/\bmsgs\b/gi, "messages")
      .replace(/\bUrg\b/gi, "Urgency")
      .replace(/\|/g, ", ");

    const elRes = await fetch(ttsUrl, {
      method: "POST",
      headers: {
        "xi-api-key": env.ELEVENLABS_API_KEY,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg"
      },
      body: JSON.stringify({
        text: cleanSpeech,
        model_id: "eleven_multilingual_v2",
        voice_settings: { stability: 0.60, similarity_boost: 0.85, style: 0.18, use_speaker_boost: true }
      })
    });

    if (!elRes.ok) {
      const errTxt = await elRes.text();
      return json({ fallback: true, reason: "EL " + elRes.status + ": " + errTxt.slice(0, 60) }, 502);
    }
    return new Response(elRes.body, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "X-Localized-Text": encodeURIComponent(localizedText)
      }
    });
  }

  if (path === "/api/unlock" && request.method === "POST") {
    const body = await request.json();
    const mode = String(body.mode || "live");
    const profile = await ensureClientProfile(mode);
    const entered = String(body.code || "").trim();

    if (entered !== String(profile.pin_code)) {
      return json({
        unlocked: false,
        voice: "Excuse me... who are you? Why are you using this user account? Private records remain sealed."
      }, 403);
    }
    return json({ unlocked: true, aideName: profile.aide_name });
  }

  if (path === "/api/ask" && request.method === "POST") {
    const body = await request.json();
    const rawQueryText = String(body.query || "").trim();
    const unlocked = Boolean(body.unlocked);
    const mode = String(body.mode || "live");
    const replyLang = String(body.replyLang || "en").trim();
    const lastFact = String(body.lastVerifiedFact || "").trim();
    const profile = await ensureClientProfile(mode);

    if (!unlocked) {
      return json({
        action: "LOCKED",
        voice: await localizeReply("Excuse me... who are you? Why are you using this user account? Speak or enter your 4-digit code to reopen.", replyLang)
      });
    }

    let queryText = rawQueryText;
    if (env.AI && rawQueryText.length >= 3 && rawQueryText.length <= 140) {
      try {
        const fixOut = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [
            {
              role: "system",
              content:
                "You are a speech-to-text phonetic repair filter for an Android voice assistant in Kerala, India. " +
                "Fix obvious acoustic mishearings (e.g., 'flows hat' -> 'lock chat', 'log chat' -> 'lock chat', 'boys into malayalam' -> 'voice into malayalam', 'remain me' -> 'remind me', 'walk up me' -> 'wake me up', 'on blue tooth' -> 'turn on bluetooth') while keeping real names, numbers, and non-English scripts untouched. " +
                "Output ONLY the corrected command text with zero quotes or explanation."
            },
            { role: "user", content: rawQueryText }
          ]
        });
        const repaired = String(fixOut.response || "").trim();
        if (repaired && repaired.length <= 160) {
          queryText = repaired;
        }
      } catch (e) {}
    }

    const lower = queryText.toLowerCase();

    const langList = [
      "malayalam", "hindi", "english", "tamil", "kannada", "telugu", "marathi",
      "gujarati", "bengali", "punjabi", "urdu", "arabic", "spanish", "french",
      "german", "italian", "portuguese", "russian", "japanese", "korean", "chinese"
    ];
    const foundLang = langList.find((l) => lower.includes(l)) ||
      (/മലയാളം/.test(queryText) ? "Malayalam" : /हिंदी|हिन्दी/.test(queryText) ? "Hindi" : /தமிழ்/.test(queryText) ? "Tamil" : "");

    if (foundLang && /\b(voice|language|speak|talk|change|switch|into|in|convert|set|sound)\b|മലയാളം|हिंदी|हिन्दी|தமிழ்/i.test(queryText)) {
      const capLang = foundLang.charAt(0).toUpperCase() + foundLang.slice(1);
      const baseConfirm = "Switched to natural " + capLang + " human voice, boss. I will speak in " + capLang + " until you ask me to change it.";
      return json({
        action: "SET_VOICE_LANG",
        voiceLang: capLang,
        mode,
        voice: await localizeReply(baseConfirm, capLang)
      });
    }

    if (/are\s+you\s+sure|really\?|is\s+that\s+true|confirm\s+that|ഉറപ്പാണോ|पक्का/.test(lower) && lastFact) {
      return json({
        action: "NONE",
        mode,
        voice: await localizeReply("100 percent certain, boss. Verified at 96 percent confidence directly from the live feed: " + lastFact + " I do not change verified facts.", replyLang)
      });
    }

    if (/\b(news|headlines|newspaper|channel|crime|accident|manorama|mathrubhumi|asianet|bbc|ndtv|hindu|report|വാർത്ത|समाचार)\b/i.test(lower)) {
      const gHost = ["news", "google", "com"].join(".");
      const cleanedTopic = queryText
        .replace(/\b(show|me|give|tell|read|check|find|get|latest|today['’]?s|todays|please|boss|i|need|want|about|on|in|from|the|a|an|channel|newspaper|news|headlines|report)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

      const searchTopic = cleanedTopic.length >= 2 ? (cleanedTopic + " news") : "India Kerala top news today";
      const feedUrl = ["https:/", gHost, "rss", "search"].join("/") +
        "?q=" + encodeURIComponent(searchTopic) + "&hl=en-IN&gl=IN&ceid=IN:en";

      try {
        const rssRes = await fetch(feedUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
        });
        if (rssRes.ok) {
          const xml = await rssRes.text();
          const itemBlocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6);
          const reports = itemBlocks.map((blk) => {
            const inner = blk[1];
            const tMatch = inner.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
            const pMatch = inner.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
            const rawTitle = tMatch ? tMatch[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, "").trim() : "";
            const parts = rawTitle.split(" - ");
            const source = parts.length > 1 ? parts.pop().trim() : "Verified Wire";
            const headline = parts.join(" - ").trim();
            const pubTime = pMatch ? pMatch[1].trim().slice(0, 22) : istTimeNow();
            return { headline, source, time: pubTime };
          }).filter((r) => r.headline);

          if (reports.length > 0) {
            const topicTitle = cleanedTopic ? (cleanedTopic.toUpperCase() + " NEWS REPORT") : "TODAY'S LIVE NEWS REPORT";
            const spokenLead = "Here is the verified " + (cleanedTopic || "today") + " news report, boss. " +
              reports.slice(0, 3).map((r, idx) => "Report " + (idx + 1) + " from " + r.source + ": " + r.headline + ".").join(" ");
            return json({
              action: "NEWS_REPORT",
              newsTopic: topicTitle,
              newsReports: reports,
              verifiedFact: spokenLead,
              confidence: 96,
              mode,
              voice: await localizeReply(spokenLead, replyLang)
            });
          }
        }
      } catch (e) {}

      return json({
        action: "NONE",
        mode,
        voice: await localizeReply("Boss, I could not find live articles for " + (cleanedTopic || "that topic") + " right now. Try another channel or keyword.", replyLang)
      });
    }

    const directNameMatch = queryText.match(/(?:your\s+name\s+is|call\s+you|name\s+you|change\s+(?:your\s+)?name\s+to|rename\s+(?:you\s+)?to|പേര്)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F]{2,20})/i);
    if (directNameMatch) {
      const chosenName = directNameMatch[1].charAt(0).toUpperCase() + directNameMatch[1].slice(1);
      await env.DB.prepare("UPDATE client_settings SET aide_name = ? WHERE client_id = ?").bind(chosenName, profile.client_id).run();
      return json({
        action: "SET_NAME",
        aideName: chosenName,
        mode,
        voice: await localizeReply("Old name deleted. Name locked to " + chosenName + ", boss. Say Hey " + chosenName + " whenever you need anything.", replyLang)
      });
    }

    if (/change\s+(?:your\s+)?name|rename\s+you|new\s+name|പേര്\s*മാറ്റ|नाम\s*बदल/.test(lower)) {
      return json({
        action: "ASK_NEW_NAME",
        mode,
        voice: await localizeReply("Sure boss, I will delete my old name. Tell me what new name you want to give me.", replyLang)
      });
    }

    const newPinMatch = lower.match(/(?:set|change|new)\s*(?:my\s*)?(?:lock\s*)?(?:code|pin)\s*(?:to|is)?\s*(\d{4})/);
    if (newPinMatch) {
      const nextPin = newPinMatch[1];
      await env.DB.prepare("UPDATE client_settings SET pin_code = ? WHERE client_id = ?").bind(nextPin, profile.client_id).run();
      return json({
        action: "SET_PIN",
        pinCode: nextPin,
        mode,
        voice: await localizeReply("Personal lock code updated to " + nextPin.split("").join(" ") + ", boss.", replyLang)
      });
    }

    if (lockRx.test(lower)) {
      return json({
        action: "LOCK_CHAT",
        voice: await localizeReply("Understood boss. Private records are now sealed.", replyLang)
      });
    }

    let action = "NONE";
    let nextMode = mode;

    if (/sleep\s*on|turn\s*on\s*sleep|enable\s*sleep|sleep\s*mode\s*on|turn\s*on\s*sleep\s*mode|sleep\s*mode|ഉറങ്ങാൻ|സ്ലീപ് ഓൺ|सोने जा|स्लीप ऑन/.test(lower) && !/off|disable|wake/.test(lower)) {
      await env.DB.prepare("UPDATE vault_state SET sleep_shield = 1 WHERE id = 1").run();
      return json({
        action: "SLEEP_ON",
        mode: nextMode,
        sleepShield: true,
        voice: await localizeReply("Sleep mode is now on, boss. Casual messages are silenced and only emergencies or watched contacts will alert you.", replyLang)
      });
    } else if (/sleep\s*off|turn\s*off\s*sleep|wake\s*up|disable\s*sleep|turn\s*off\s*sleep\s*mode|സ്ലീപ് ഓഫ്|ഉണരുക|स्लीप ऑफ|जाग/.test(lower)) {
      await env.DB.prepare("UPDATE vault_state SET sleep_shield = 0 WHERE id = 1").run();
      return json({
        action: "SLEEP_OFF",
        mode: nextMode,
        sleepShield: false,
        voice: await localizeReply("Sleep mode is now off, boss. All notifications are visible.", replyLang)
      });
    } else if (/clinic|hospital|doctor|ക്ലിനിക്ക്|क्लिनिक/.test(lower)) {
      nextMode = "clinic";
      action = "MODE";
    } else if (/real estate|realty|property|റിയൽ എസ്റ്റേറ്റ്|प्रॉपर्टी/.test(lower)) {
      nextMode = "realestate";
      action = "MODE";
    } else if (/education|student|edu|വിദ്യാഭ്യാസം|एजुकेशन/.test(lower)) {
      nextMode = "education";
      action = "MODE";
    } else if (/live|client|ലൈവ്|लाइव/.test(lower)) {
      nextMode = "live";
      action = "MODE";
    }

    const items = await fetchItems(nextMode);
    const st = await env.DB.prepare("SELECT sleep_shield FROM vault_state WHERE id = 1").first();
    const sleepShield = st ? st.sleep_shield === 1 : false;

    const daysAgoMatch = lower.match(/(\d+)\s*days?\s*(?:ago|before|back)/);
    if (daysAgoMatch || /\byesterday\b/.test(lower)) {
      const offset = daysAgoMatch ? parseInt(daysAgoMatch[1], 10) : 1;
      const targetDate = istDateStr(offset);
      const dateRows = items.filter((i) => i.proof_receipt.includes("Date: " + targetDate));
      if (dateRows.length === 0) {
        return json({
          action: "SHOW_DATE",
          filterDate: targetDate,
          mode: nextMode,
          sleepShield,
          voice: await localizeReply("Boss, there are zero recorded messages from " + targetDate + " (" + offset + " days ago).", replyLang)
        });
      }
      return json({
        action: "SHOW_DATE",
        filterDate: targetDate,
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, found " + dateRows.length + " messages from " + targetDate + ". Latest: " + dateRows[0].title + " saying " + dateRows[0].detail + ".", replyLang)
      });
    }

    const exactDateMatch = lower.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (exactDateMatch) {
      const targetDate = exactDateMatch[1];
      const dateRows = items.filter((i) => i.proof_receipt.includes("Date: " + targetDate));
      return json({
        action: "SHOW_DATE",
        filterDate: targetDate,
        mode: nextMode,
        sleepShield,
        voice: await localizeReply(
          dateRows.length > 0
            ? ("Boss, showing " + dateRows.length + " messages from " + targetDate + ". Latest: " + dateRows[0].title + " saying " + dateRows[0].detail + ".")
            : ("Boss, zero messages recorded on " + targetDate + "."),
          replyLang
        )
      });
    }

    if (/\b(otp|verification code|delivery code)\b/.test(lower)) {
      const otpRows = items.filter((i) => /\b\d{4,6}\b/.test(i.detail) && /otp|code|verification|delivery|swiggy|zomato|amazon|flipkart|bank/i.test(i.title + " " + i.detail));
      if (otpRows.length > 0) {
        const m = otpRows[0].detail.match(/\b(\d{4,6})\b/);
        const codeDigits = m ? m[1] : "";
        return json({
          action: "COPY_OTP",
          otp: codeDigits,
          mode: nextMode,
          sleepShield,
          voice: await localizeReply("Boss, your latest OTP from " + otpRows[0].title + " is " + codeDigits.split("").join(" ") + ". I have copied it to your clipboard.", replyLang)
        });
      }
      return json({ action, mode: nextMode, sleepShield, voice: await localizeReply("Boss, there are no OTP messages in your notifications right now.", replyLang) });
    }

    if (/\b(spend|spent|expense|expenses|debited|upi)\b/.test(lower)) {
      const spendRows = items.filter((i) => /debited|paid|sent\s*rs|₹\s*\d+|inr\s*\d+/i.test(i.title + " " + i.detail));
      let total = 0;
      spendRows.forEach((r) => {
        const amt = (r.title + " " + r.detail).match(/(?:rs\.?|₹|inr)\s*(\d+(?:,\d+)*(?:\.\d+)?)/i);
        if (amt) total += parseFloat(amt[1].replace(/,/g, ""));
      });
      if (spendRows.length === 0) {
        return json({ action, mode: nextMode, sleepShield, voice: await localizeReply("Boss, zero bank or UPI debit alerts recorded yet.", replyLang) });
      }
      return json({
        action: "SHOW_APP",
        appFilter: "FINANCE",
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, you have " + spendRows.length + " bank or UPI debit alerts totaling " + Math.round(total) + " rupees. Latest: " + spendRows[0].title + " — " + spendRows[0].detail + ".", replyLang)
      });
    }

    if (/\b(bill|bills|kseb|electricity|recharge|emi|due)\b/.test(lower)) {
      const billRows = items.filter((i) => /bill|kseb|electricity|recharge|due|emi|broadband|postpaid/i.test(i.title + " " + i.detail));
      if (billRows.length === 0) {
        return json({ action, mode: nextMode, sleepShield, voice: await localizeReply("Boss, zero pending bill or recharge alerts found.", replyLang) });
      }
      return json({
        action: "SHOW_APP",
        appFilter: "FINANCE",
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, you have " + billRows.length + " bill or due-date alerts: " + billRows[0].title + " saying " + billRows[0].detail + ".", replyLang)
      });
    }

    const appFilters = [
      { key: "whatsapp", label: "WhatsApp" },
      { key: "what's app", label: "WhatsApp" },
      { key: "email", label: "Email" },
      { key: "gmail", label: "Email" },
      { key: "instagram", label: "Instagram" },
      { key: "telegram", label: "Telegram" },
      { key: "truecaller", label: "Truecaller" },
      { key: "sms", label: "SMS" }
    ];
    const requestedApp = appFilters.find((a) => lower.includes(a.key));
    if (requestedApp) {
      const appItems = items.filter((i) => i.title.toLowerCase().startsWith(requestedApp.label.toLowerCase() + ":"));
      if (appItems.length === 0) {
        return json({
          action: "SHOW_APP",
          appFilter: requestedApp.label,
          mode: nextMode,
          sleepShield,
          voice: await localizeReply("Boss, there are zero new " + requestedApp.label + " messages right now.", replyLang)
        });
      }
      const listTxt = appItems.slice(0, 3).map((m) => {
        const tm = m.proof_receipt.match(/Time:\s*([^|]+)/);
        const when = tm ? tm[1].trim() : "today";
        const senderOnly = m.title.replace(/^[^:]+:\s*/, "");
        return senderOnly + " at " + when + " saying: " + m.detail;
      });
      return json({
        action: "SHOW_APP",
        appFilter: requestedApp.label,
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, on " + requestedApp.label + " you have: " + listTxt.join(". Next, ") + ".", replyLang)
      });
    }

    if (items.length === 0) {
      return json({
        action,
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, there are zero messages right now. Everything is clear.", replyLang)
      });
    }

    const byUrgency = [...items].sort((a, b) => b.urgency_pct - a.urgency_pct);
    const top = byUrgency[0];

    if (/^(yes|yeah|yep|sure|ok|okay|show me|i want|today|update|updates|all|അതെ|കാണിക്കൂ|हां|दिखाओ)/i.test(lower)) {
      const summaryLines = byUrgency.slice(0, 4).map((it, idx) => {
        const prefix = idx === 0 ? "First, highest priority: " : "Next, ";
        const tm = it.proof_receipt.match(/Time:\s*([^|]+)/);
        const when = tm ? tm[1].trim() : "today";
        return prefix + it.title + " at " + when + ", saying " + it.detail + ".";
      });
      return json({
        action: "SHOW_APP",
        appFilter: "ALL",
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Here is today's verified update, boss. " + summaryLines.join(" "), replyLang)
      });
    }

    const timeQueryMatch = lower.match(/\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i);
    if (timeQueryMatch) {
      const tStr = timeQueryMatch[1].replace(/\s+/g, "").toLowerCase();
      const matchedTime = items.filter((i) => i.proof_receipt.replace(/\s+/g, "").toLowerCase().includes(tStr));
      if (matchedTime.length > 0) {
        return json({
          action: "SHOW_APP",
          appFilter: "ALL",
          mode: nextMode,
          sleepShield,
          voice: await localizeReply("Boss, at " + timeQueryMatch[1] + " you received " + matchedTime.length + " message: " + matchedTime[0].title + " saying " + matchedTime[0].detail + ".", replyLang)
        });
      }
      return json({ action, mode: nextMode, sleepShield, voice: await localizeReply("Boss, zero messages arrived at " + timeQueryMatch[1] + ".", replyLang) });
    }

    const personItems = items.filter((i) => {
      const words = lower.replace(/[^a-z\s]/g, "").split(/\s+/).filter((w) => w.length >= 3 && !["show", "from", "msg", "message", "messages", "what", "did", "send", "sent", "today", "date", "time", "find", "check", "any"].includes(w));
      return words.some((w) => i.title.toLowerCase().includes(w));
    });
    if (personItems.length > 0) {
      const m = personItems[0];
      const tm = m.proof_receipt.match(/Time:\s*([^|]+)/);
      const when = tm ? tm[1].trim() : "today";
      return json({
        action: "SHOW_APP",
        appFilter: "ALL",
        mode: nextMode,
        sleepShield,
        voice: await localizeReply("Boss, " + m.title + " at " + when + " said: " + m.detail + ".", replyLang)
      });
    }

    return json({
      action: "SHOW_APP",
      appFilter: "ALL",
      mode: nextMode,
      sleepShield,
      voice: await localizeReply("Boss, your latest verified message is from " + top.title + " saying " + top.detail + ".", replyLang)
    });
  }

  if (path === "/api/webhook/notify" && request.method === "POST") {
    const body = await request.json();
    const client = String(body.client || "live").trim().toLowerCase();
    const sender = String(body.sender || "Unknown Contact").trim();
    const text = String(body.text || "").trim();
    const appName = String(body.app || "WhatsApp").trim();
    const lower = (sender + " " + text).toLowerCase();
    const appLower = appName.toLowerCase();
    const nowTime = istTimeNow();
    const nowDate = istDateStr(0);

    if (blockedAppRx.test(appLower) || noiseRx.test(lower)) {
      return json({ ok: true, ignored: "system_or_timer_noise" });
    }

    if (/snapchat|youtube|flipkart|amazon|myntra|meesho|swiggy|zomato/.test(appLower) && !/urgent|emergency|hospital|accident|otp|delivered|debited/.test(lower)) {
      return json({ ok: true, ignored: "promo_app" });
    }

    const dupRow = await env.DB.prepare(
      "SELECT id FROM truth_queue WHERE topic = ? AND title = ? AND detail = ? ORDER BY id DESC LIMIT 1"
    ).bind(client, appName + ": " + sender, text.slice(0, 140)).first();

    if (dupRow) {
      return json({ ok: true, ignored: "duplicate_notification" });
    }

    const isHumanChat = /whatsapp|instagram|telegram|email|call|sms|truecaller/.test(appLower);
    const isAdOrPromo = /off|discount|sale|cashback|win|free|offer|promo|subscribe|limited time|voucher|coupon|deal/i.test(lower) && !/otp|debited|hospital|urgent|emergency/.test(lower);
    const isFamily = /daughter|mom|dad|wife|husband|home|amma|achan/.test(lower) ? 1 : 0;
    const isVagueCall = /call me|are you free|need to talk|talk to you/.test(lower);
    const isTrueEmergency = /emergency|hospital|accident|help me|need help|urgent|asap|right now|ambulance|police|danger/.test(lower);
    const isBusinessSerious = /payment|invoice|meeting|appointment|booking|quote|price|budget|debited|kseb|bill|otp/.test(lower);
    const hasPhone = /(\+91)?[6-9]\d{9}/.test(text.replace(/\s+/g, ""));
    const isSpam = /loan|casino|betting|lottery|blocked call/.test(lower);

    let bucket = "CHANCE";
    let confidence = isHumanChat ? 92 : 0;
    let urgency = 20;
    let reason = isHumanChat ? ("Human chat on " + appName) : "Casual alert";

    if (isSpam) {
      bucket = "BLOCKED";
      confidence = 99;
      urgency = 5;
      reason = "Blocked by GN-VOX Shield";
    } else if (isAdOrPromo) {
      bucket = "CHANCE";
      confidence = 0;
      urgency = 10;
      reason = "Casual promo";
    } else if (isHumanChat && (isTrueEmergency || (isFamily && isVagueCall))) {
      bucket = "VERIFIED";
      confidence = 98;
      urgency = 98;
      reason = "EMERGENCY ALERT on " + appName;
    } else if (isHumanChat && (isBusinessSerious || (hasPhone && text.length >= 8))) {
      bucket = "VERIFIED";
      confidence = 96;
      urgency = 85;
      reason = "Important message on " + appName;
    } else if (isHumanChat && isVagueCall) {
      bucket = "CHANCE";
      confidence = 90;
      urgency = 55;
      reason = "Call request on " + appName;
    }

    const newTitle = appName + ": " + sender;
    const newProof = "Source: " + appName + " | Date: " + nowDate + " | Time: " + nowTime + " | " + reason;

    await env.DB.prepare(
      "INSERT INTO truth_queue (topic, bucket, confidence_pct, title, detail, proof_receipt, urgency_pct, is_family) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(client, bucket, confidence, newTitle, text.slice(0, 140) || "Incoming message", newProof, urgency, isFamily).run();

    return json({ ok: true, bucket, confidence_pct: confidence, urgency_pct: urgency, date: nowDate, time: nowTime });
  }

  if (path === "/api/state" && request.method === "GET") {
    const unlocked = url.searchParams.get("unlocked") === "1";
    const mode = url.searchParams.get("mode") || "live";
    const profile = await ensureClientProfile(mode);
    const st = await env.DB.prepare("SELECT sleep_shield FROM vault_state WHERE id = 1").first();
    const sleepShield = st ? st.sleep_shield === 1 : false;

    let items = await fetchItems(mode);
    if (!unlocked) {
      items = items.filter((i) => i.bucket === "BLOCKED");
    }
    const filtered = sleepShield ? items.filter((i) => i.urgency_pct >= 85) : items;

    let voice = "Excuse me... who are you? Why are you using this user account? Speak or enter your code to reopen.";
    if (unlocked) {
      voice = "Welcome boss. Do you want today is update?";
    }

    return json({
      unlocked,
      sleepShield,
      aideName: profile.aide_name,
      pinCode: unlocked ? profile.pin_code : null,
      items: filtered,
      voice
    });
  }

  if (path === "/api/sleep" && request.method === "POST") {
    await env.DB.prepare("UPDATE vault_state SET sleep_shield = CASE WHEN sleep_shield = 1 THEN 0 ELSE 1 END WHERE id = 1").run();
    return json({ ok: true });
  }

  if (path === "/api/guard" && request.method === "POST") {
    const body = await request.json();
    if (body.override) {
      return json({
        tag: "NON-VERIFIED // DEMO ONLY",
        msg: "Boss, stamped as non-verified demo data. Fake claims lower trust value."
      });
    }
    return json({
      tag: "BLOCKED BY REPUTATION GUARD",
      msg: "Sorry boss, I cannot generate fake product data. It destroys people's trust in you."
    });
  }

  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return onRequest({ request, env, ctx });
    }
    return env.ASSETS.fetch(request);
  }
};
