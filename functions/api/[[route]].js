export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" }
    });

  const noiseRx = /ongoing call|spam protection disabled|sensitive notification content hidden|checking for new messages|whatsapp web|backup in progress/i;
  const lockRx = /\b(lock|log|look|lok|seal)\b|ലോക്ക്|ചാറ്റ് ലോക്ക്|लॉक/i;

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
    return (results || []).filter((r) => !noiseRx.test(r.title + " " + r.detail));
  }

  if (path === "/api/clear" && request.method === "POST") {
    const body = await request.json();
    const target = String(body.mode || "live").trim().toLowerCase();
    await env.DB.prepare("DELETE FROM truth_queue WHERE topic = ?").bind(target).run();
    return json({ ok: true });
  }

  if (path === "/api/transcribe" && request.method === "POST") {
    if (!env.AI) return json({ text: "", error: "AI binding missing" }, 400);
    try {
      const audioBuf = await request.arrayBuffer();
      if (!audioBuf || audioBuf.byteLength < 500) {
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
    const text = String(body.text || "").trim();
    if (!env.ELEVENLABS_API_KEY) {
      return json({ fallback: true, reason: "Missing ELEVENLABS_API_KEY" }, 400);
    }
    const voiceId = "cgSgspJ2msm6clMCkdW9";
    const apiHost = ["api", "elevenlabs", "io"].join(".");
    const base = ["https:/", apiHost, "v1", "text-to-speech", voiceId, "stream"].join("/");
    const ttsUrl = base + "?optimize_streaming_latency=3&output_format=mp3_22050_32";
    const cleanSpeech = text.replace(/\bAmma\b/gi, "Umma").replace(/\(Family VIP\)/gi, "");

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
        voice_settings: { stability: 0.35, similarity_boost: 0.82, style: 0.55, use_speaker_boost: true }
      })
    });

    if (!elRes.ok) {
      const errTxt = await elRes.text();
      return json({ fallback: true, reason: "EL " + elRes.status + ": " + errTxt.slice(0, 60) }, 502);
    }
    return new Response(elRes.body, {
      status: 200,
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" }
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
    const queryText = String(body.query || "").trim();
    const unlocked = Boolean(body.unlocked);
    const mode = String(body.mode || "live");
    const profile = await ensureClientProfile(mode);

    if (!unlocked) {
      return json({
        action: "LOCKED",
        voice: "Excuse me... who are you? Why are you using this user account? Speak or enter your 4-digit code to reopen."
      });
    }

    const lower = queryText.toLowerCase();

    const nameMatch = queryText.match(/(?:your\s+name\s+is|call\s+you|name\s+you|പേര്)\s+([a-zA-Z\u0D00-\u0D7F\u0900-\u097F]{2,20})/i);
    if (nameMatch) {
      const chosenName = nameMatch[1].charAt(0).toUpperCase() + nameMatch[1].slice(1);
      await env.DB.prepare("UPDATE client_settings SET aide_name = ? WHERE client_id = ?").bind(chosenName, profile.client_id).run();
      return json({
        action: "SET_NAME",
        aideName: chosenName,
        mode,
        voice: "Name locked. I am " + chosenName + " now, boss. Just say Hey " + chosenName + " whenever you need me."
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
        voice: "Personal lock code updated to " + nextPin.split("").join(" ") + ", boss."
      });
    }

    if (lockRx.test(lower)) {
      return json({
        action: "LOCK_CHAT",
        voice: "Understood boss. Private records are now sealed."
      });
    }

    let action = "NONE";
    let nextMode = mode;

    if (/sleep on|turn on sleep|enable sleep|ഉറങ്ങാൻ|സ്ലീപ് ഓൺ|सोने जा|स्लीप ऑन/.test(lower)) {
      await env.DB.prepare("UPDATE vault_state SET sleep_shield = 1 WHERE id = 1").run();
      action = "SLEEP_ON";
    } else if (/sleep off|turn off sleep|wake up|disable sleep|സ്ലീപ് ഓഫ്|ഉണരുക|स्लीप ऑफ|जाग/.test(lower)) {
      await env.DB.prepare("UPDATE vault_state SET sleep_shield = 0 WHERE id = 1").run();
      action = "SLEEP_OFF";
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

    if (items.length === 0) {
      return json({
        action,
        mode: nextMode,
        sleepShield,
        voice: "Boss, this is " + profile.aide_name + ". There are zero real records in " + nextMode + " right now. Send a WhatsApp message or SMS to test live data."
      });
    }

    const verified = items.filter((i) => i.bucket === "VERIFIED");
    const review = items.filter((i) => i.bucket === "CHANCE");
    const blocked = items.filter((i) => i.bucket === "BLOCKED");
    const urgentFam = items.filter((i) => i.is_family === 1 || i.urgency_pct >= 80);
    const top = verified[0] || items[0];

    const pctMatch = lower.match(/\b(\d{1,3})\s*(?:%|percent)?/);
    if (pctMatch) {
      const targetPct = parseInt(pctMatch[1], 10);
      const exactMatches = items.filter((i) => Math.abs(i.confidence_pct - targetPct) <= 5 || Math.abs(i.urgency_pct - targetPct) <= 5);
      if (exactMatches.length > 0) {
        const m = exactMatches[0];
        return json({
          action: "SHOW_TAB",
          tab: m.bucket,
          mode: nextMode,
          sleepShield,
          voice: "Boss, found " + exactMatches.length + " " + (exactMatches.length === 1 ? "record" : "records") + " around " + targetPct + " percent: " + m.title + " (" + m.detail + ") at " + m.confidence_pct + " percent confidence and " + m.urgency_pct + " percent urgency."
        });
      }
      return json({
        action,
        mode: nextMode,
        sleepShield,
        voice: "Boss, there are zero records around " + targetPct + " percent in " + nextMode + " right now. Your highest record is " + top.title + " at " + top.confidence_pct + " percent."
      });
    }

    if (/high|highest|top|max|most urgent|കൂടുതൽ|ഉയർന്ന|सबसे ज्यादा/.test(lower)) {
      const sorted = [...items].sort((a, b) => (b.confidence_pct + b.urgency_pct) - (a.confidence_pct + a.urgency_pct));
      const best = sorted[0];
      return json({
        action: "SHOW_TAB",
        tab: best.bucket,
        mode: nextMode,
        sleepShield,
        voice: "Boss, your highest record is " + best.title + " (" + best.detail + ") with " + best.confidence_pct + " percent confidence and " + best.urgency_pct + " percent urgency."
      });
    }

    if (env.AI) {
      try {
        const sysPrompt =
          "You are " + profile.aide_name + ", a loyal, truthful personal operations aide inside GN-VOX. " +
          "RULE 1: Address the user respectfully as 'boss' (or 'ബോസ്' in Malayalam, 'बॉस' in Hindi). " +
          "RULE 2: Reply 100% in the SAME language as the user (English, Malayalam, or Hindi). Never reveal internal lock commands. " +
          "RULE 3: ALWAYS cite the exact real names, message counts, confidence %, urgency %, and proof_receipt details from the LIVE D1 DATABASE below. When confirming 'are you sure', cite " + top.title + " at " + top.confidence_pct + "% confidence and " + top.urgency_pct + "% urgency. Keep it crisp (2-3 spoken sentences). " +
          "LIVE D1 DATABASE (Sleep=" + (sleepShield ? "ON" : "OFF") + ", Mode=" + nextMode + "): " + JSON.stringify(items.slice(0, 6));

        const aiOut = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: queryText }
          ]
        });

        const reply = String(aiOut.response || "").trim();
        if (reply) {
          return json({ action, mode: nextMode, sleepShield, voice: reply });
        }
      } catch (err) {}
    }

    let specificReply = "Yes boss, I am sure. " + top.title + " (" + top.detail + ") is locked at " + top.confidence_pct + " percent confidence and " + top.urgency_pct + " percent urgency, verified via " + top.proof_receipt + ".";
    let targetTab = top.bucket;

    if (/block|spam/.test(lower)) {
      targetTab = "BLOCKED";
      specificReply = blocked.length > 0
        ? ("Boss, you have " + blocked.length + " blocked " + (blocked.length === 1 ? "record" : "records") + ": " + blocked[0].title + " at " + blocked[0].confidence_pct + " percent (" + blocked[0].proof_receipt + ").")
        : ("Boss, there are zero blocked numbers in " + nextMode + " right now.");
    } else if (/review|partial|chance/.test(lower)) {
      targetTab = "CHANCE";
      specificReply = review.length > 0
        ? ("Boss, you have " + review.length + " partial " + (review.length === 1 ? "inquiry" : "inquiries") + " for review: " + review[0].title + " (" + review[0].detail + ") at " + review[0].confidence_pct + " percent confidence and " + review[0].urgency_pct + " percent urgency.")
        : ("Boss, there are zero partial inquiries waiting for review in " + nextMode + ".");
    } else if (/family|urgent|amma|msg|message|whatsapp|home|mom|dad/.test(lower)) {
      targetTab = "VERIFIED";
      specificReply = urgentFam.length > 0
        ? ("Yes boss, priority alert: " + urgentFam[0].title + " (" + urgentFam[0].detail + ") at " + urgentFam[0].urgency_pct + " percent urgency, verified by " + urgentFam[0].proof_receipt + ".")
        : ("Boss, there are zero urgent WhatsApp or family alerts in " + nextMode + " right now.");
    } else if (/verified|lead/.test(lower)) {
      targetTab = "VERIFIED";
      specificReply = verified.length > 0
        ? ("Boss, you have " + verified.length + " verified " + (verified.length === 1 ? "record" : "records") + ", led by " + verified[0].title + " at " + verified[0].confidence_pct + " percent confidence (" + verified[0].detail + ").")
        : ("Boss, there are zero verified records in " + nextMode + " right now.");
    }

    return json({ action: "SHOW_TAB", tab: targetTab, mode: nextMode, sleepShield, voice: specificReply });
  }

  if (path === "/api/webhook/notify" && request.method === "POST") {
    const body = await request.json();
    const client = String(body.client || "live").trim().toLowerCase();
    const sender = String(body.sender || "Unknown Contact").trim();
    const text = String(body.text || "").trim();
    const appName = String(body.app || "WhatsApp").trim();
    const lower = (sender + " " + text).toLowerCase();

    if (noiseRx.test(lower)) {
      return json({ ok: true, ignored: "status_banner" });
    }

    const existing = await env.DB.prepare(
      "SELECT id, title FROM truth_queue WHERE topic = ? AND title LIKE ? ORDER BY id DESC LIMIT 1"
    ).bind(client, appName + ": " + sender + "%").first();

    let prevCount = 0;
    if (existing) {
      const m = existing.title.match(/\((\d+)x\)/);
      prevCount = m ? parseInt(m[1], 10) : 1;
    }
    const burstCount = prevCount + 1;

    const isFamily = /daughter|mom|dad|wife|husband|home|amma|achan/.test(lower) ? 1 : 0;
    const isVagueCall = /call me|are you free|need to talk|talk to you/.test(lower);
    const isEmergency = /urgent|emergency|hospital|accident|help|asap|right now/.test(lower);
    const hasPhone = /(\+91)?[6-9]\d{9}/.test(text.replace(/\s+/g, ""));
    const isSpam = /loan|casino|betting|lottery|win cash|free gift|otp/.test(lower);

    let bucket = "CHANCE";
    let confidence = 54;
    let urgency = 45;
    let reason = "Single incoming message";

    if (isSpam) {
      bucket = "BLOCKED";
      confidence = 12;
      urgency = 10;
      reason = "Spam keyword pattern blocked";
    } else if (isEmergency || burstCount >= 3 || (isFamily && isVagueCall)) {
      bucket = "VERIFIED";
      confidence = 96;
      urgency = 88;
      reason = burstCount >= 3 ? ("Burst alert: " + burstCount + " messages from " + sender) : "High-priority VIP / urgent trigger";
    } else if (isVagueCall) {
      bucket = "CHANCE";
      confidence = 55;
      urgency = 50;
      reason = "50% Urgent: Single vague call request";
    } else if (hasPhone && text.length >= 8) {
      bucket = "VERIFIED";
      confidence = 95;
      urgency = 65;
      reason = "Verified +91 mobile & inquiry details";
    }

    const newTitle = appName + ": " + sender + (burstCount > 1 ? " (" + burstCount + "x)" : "");
    const newProof = "Source: " + appName + " | " + reason;

    if (existing) {
      await env.DB.prepare(
        "UPDATE truth_queue SET bucket = ?, confidence_pct = ?, title = ?, detail = ?, proof_receipt = ?, urgency_pct = ? WHERE id = ?"
      ).bind(bucket, confidence, newTitle, text.slice(0, 120) || "Incoming message", newProof, urgency, existing.id).run();
    } else {
      await env.DB.prepare(
        "INSERT INTO truth_queue (topic, bucket, confidence_pct, title, detail, proof_receipt, urgency_pct, is_family) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(client, bucket, confidence, newTitle, text.slice(0, 120) || "Incoming message", newProof, urgency, isFamily).run();
    }

    return json({ ok: true, bucket, confidence_pct: confidence, urgency_pct: urgency, burstCount });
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
      const hr = new Date(Date.now() + 5.5 * 3600000).getUTCHours();
      const greet = hr < 12 ? "Good morning boss." : hr < 17 ? "Good afternoon boss." : "Good evening boss.";
      const urgent = filtered.find((i) => i.urgency_pct >= 85 || i.is_family === 1);
      if (sleepShield && filtered.length === 0) {
        voice = "Sleep shield is active, boss. Zero alerts crossed 85 percent urgency.";
      } else if (urgent) {
        voice = "Boss, priority attention needed: " + urgent.title + " at " + urgent.urgency_pct + " percent urgency. " + urgent.detail;
      } else if (filtered.length === 0) {
        voice = greet + " I am " + profile.aide_name + ". Zero real records in " + mode + " right now. Your personal lock code is " + profile.pin_code + ".";
      } else {
        const v = filtered.filter((i) => i.bucket === "VERIFIED").length;
        const c = filtered.filter((i) => i.bucket === "CHANCE").length;
        const b = filtered.filter((i) => i.bucket === "BLOCKED").length;
        voice = greet + " You have " + v + " verified " + (v === 1 ? "record" : "records") + ", " + c + " partial " + (c === 1 ? "inquiry" : "inquiries") + ", and " + b + " spam " + (b === 1 ? "number" : "numbers") + " blocked.";
      }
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
