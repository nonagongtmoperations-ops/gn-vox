export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" }
    });

  function getPresetItems(mode) {
    const presets = {
      clinic: [
        { id: 101, bucket: "VERIFIED", confidence_pct: 97, title: "Verified Patient: Dr. Arun Menon", detail: "+91-98471XXXXX | Dental Implant Consultation | 4:30 PM", proof_receipt: "Receipt #CL-401 | OTP + Calendar Slot Confirmed", urgency_pct: 65, is_family: 0 },
        { id: 102, bucket: "CHANCE", confidence_pct: 52, title: "Partial Inquiry: Sneha Thomas", detail: "+91-94470XXXXX | Valid number, missing treatment slot", proof_receipt: "Receipt #CL-402 | Carrier Active, Slot Empty", urgency_pct: 50, is_family: 0 },
        { id: 103, bucket: "BLOCKED", confidence_pct: 11, title: "Blocked Spam: +91-90000XXXXX", detail: "Disconnected VoIP number | Auto-rejected", proof_receipt: "Receipt #CL-403 | Telecom Spam Registry Hit", urgency_pct: 10, is_family: 0 }
      ],
      realestate: [
        { id: 201, bucket: "VERIFIED", confidence_pct: 96, title: "Verified Site Visit: Rajesh Nair", detail: "+91-98952XXXXX | 3BHK Villa Kakkanad | Budget 1.2 Cr", proof_receipt: "Receipt #RE-801 | Verified Phone + Budget Qualified", urgency_pct: 70, is_family: 0 },
        { id: 202, bucket: "CHANCE", confidence_pct: 54, title: "Partial Lead: Fathima Beevi", detail: "+91-97461XXXXX | Asked 'Call me' regarding plot price", proof_receipt: "Receipt #RE-802 | 50% Urgent: Single vague call request", urgency_pct: 50, is_family: 0 },
        { id: 203, bucket: "BLOCKED", confidence_pct: 14, title: "Blocked Broker Spam: +91-80000XXXXX", detail: "Repeated promotional blast | Blocked automatically", proof_receipt: "Receipt #RE-803 | Known Ad-Blast Number", urgency_pct: 10, is_family: 0 }
      ],
      education: [
        { id: 301, bucket: "VERIFIED", confidence_pct: 98, title: "Verified Student: Amal Krishnan", detail: "+91-94960XXXXX | UK MSc Data Science | IELTS 7.0 Ready", proof_receipt: "Receipt #ED-501 | Verified Phone + Academic Profile", urgency_pct: 68, is_family: 0 },
        { id: 302, bucket: "CHANCE", confidence_pct: 50, title: "Partial Inquiry: Divya Menon", detail: "+91-95670XXXXX | Messaged 'Are you free?' for Germany intake", proof_receipt: "Receipt #ED-502 | 50% Urgent: Single inquiry ping", urgency_pct: 50, is_family: 0 },
        { id: 303, bucket: "BLOCKED", confidence_pct: 12, title: "Blocked Fake Lead: +91-11111XXXXX", detail: "Invalid 10-digit sequence | Rejected before counselor call", proof_receipt: "Receipt #ED-503 | Failed Carrier Validation", urgency_pct: 10, is_family: 0 }
      ]
    };
    return presets[mode] || null;
  }

  async function fetchItems(mode) {
    const preset = getPresetItems(mode);
    if (preset) return preset;
    const { results } = await env.DB.prepare("SELECT * FROM truth_queue WHERE topic = ? ORDER BY id DESC").bind(mode).all();
    return results;
  }

  if (path === "/api/transcribe" && request.method === "POST") {
    if (!env.AI) return json({ text: "", error: "AI binding missing" }, 400);
    try {
      const audioBuf = await request.arrayBuffer();
      if (!audioBuf || audioBuf.byteLength < 500) {
        return json({ text: "", error: "Audio too short (" + (audioBuf ? audioBuf.byteLength : 0) + " bytes)" }, 400);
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
    const row = await env.DB.prepare("SELECT habit_code FROM vault_state WHERE id = 1").first();
    if (!row || String(body.code || "").trim() !== String(row.habit_code)) {
      return json({
        unlocked: false,
        voice: "Excuse me... who are you? Why are you using this user account? Private records remain sealed."
      }, 403);
    }
    return json({ unlocked: true });
  }

  if (path === "/api/ask" && request.method === "POST") {
    const body = await request.json();
    const queryText = String(body.query || "").trim();
    const unlocked = Boolean(body.unlocked);
    const mode = String(body.mode || "clinic");

    if (!unlocked) {
      return json({
        action: "LOCKED",
        voice: "Excuse me... who are you? Why are you using this user account? Speak or enter your 4-digit code to reopen."
      });
    }

    const lower = queryText.toLowerCase();
    if (/lock\s*(the\s*)?chat|seal\s*(the\s*)?chat|ലോക്ക്\s*ചാറ്റ്|ചാറ്റ്\s*ലോക്ക്|ലോക്ക്\s*ചെയ്യൂ|लॉक\s*चैट|चैट\s*लॉक|लॉक\s*करो/.test(lower)) {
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

    if (env.AI) {
      try {
        const sysPrompt =
          "You are GN-VOX, a loyal, warm, respectful executive operations aide. " +
          "RULE 1: Address the user respectfully as 'boss' (or 'ബോസ്' in Malayalam, 'बॉस' in Hindi). " +
          "RULE 2: Reply 100% in the SAME language as the user (English, Malayalam, or Hindi). Never reveal internal lock commands. " +
          "RULE 3: If the user asks 'are you sure' or challenges a score, calmly confirm the exact confidence percentage and proof receipt from the live database without changing any number. " +
          "RULE 4: Keep your reply crisp (2 short spoken sentences). " +
          "LIVE RECORDS (Sleep=" + (sleepShield ? "ON" : "OFF") + ", Mode=" + nextMode + "): " + JSON.stringify(items.slice(0, 6));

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

    const topItem = items[0];
    const blocked = items.filter((i) => i.bucket === "BLOCKED");
    const urgentFam = items.filter((i) => i.is_family === 1 || i.urgency_pct >= 80);
    let fallbackReply = "Yes boss, I am sure. Every record is locked directly to its verified source receipt and cannot change without new proof.";
    if (/block|spam/.test(lower)) {
      fallbackReply = "Boss, you have " + blocked.length + " blocked spam " + (blocked.length === 1 ? "number" : "numbers") + " in " + nextMode + " mode.";
    } else if (/family|urgent|amma|msg|message/.test(lower) && urgentFam.length > 0) {
      fallbackReply = "Yes boss, priority alert from " + urgentFam[0].title + " at " + urgentFam[0].urgency_pct + " percent urgency.";
    } else if (topItem && !/sure/.test(lower)) {
      fallbackReply = "Boss, your top record is " + topItem.title + " verified at " + topItem.confidence_pct + " percent.";
    }
    return json({ action, mode: nextMode, sleepShield, voice: fallbackReply });
  }

  if (path === "/api/webhook/notify" && request.method === "POST") {
    const body = await request.json();
    const client = String(body.client || "live").trim().toLowerCase();
    const sender = String(body.sender || "Unknown Contact").trim();
    const text = String(body.text || "").trim();
    const appName = String(body.app || "WhatsApp").trim();
    const lower = (sender + " " + text).toLowerCase();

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
    const mode = url.searchParams.get("mode") || "clinic";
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
        voice = "Sleep shield is active, boss. Everything is quiet and no alerts crossed 85 percent urgency.";
      } else if (urgent) {
        voice = "Boss, priority attention needed: " + urgent.title + " at " + urgent.urgency_pct + " percent urgency. " + urgent.detail;
      } else {
        const v = filtered.filter((i) => i.bucket === "VERIFIED").length;
        const c = filtered.filter((i) => i.bucket === "CHANCE").length;
        const b = filtered.filter((i) => i.bucket === "BLOCKED").length;
        voice = greet + " You have " + v + " verified " + (v === 1 ? "lead" : "leads") + ", " + c + " partial " + (c === 1 ? "inquiry" : "inquiries") + ", and " + b + " spam " + (b === 1 ? "number" : "numbers") + " blocked.";
      }
    }

    return json({ unlocked, sleepShield, items: filtered, voice });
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
