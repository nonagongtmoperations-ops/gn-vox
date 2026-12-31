export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" }
    });

  if (path === "/api/tts" && request.method === "POST") {
    const body = await request.json();
    const text = String(body.text || "").trim();
    if (!env.ELEVENLABS_API_KEY) {
      return json({ fallback: true, reason: "Missing ELEVENLABS_API_KEY" }, 400);
    }
    const voiceId = "TX3LPaxmHKxFdv7VOQHJ";
    const apiHost = ["api", "elevenlabs", "io"].join(".");
    const base = ["https:/", apiHost, "v1", "text-to-speech", voiceId, "stream"].join("/");
    const ttsUrl = base + "?optimize_streaming_latency=4&output_format=mp3_22050_32";

    const elRes = await fetch(ttsUrl, {
      method: "POST",
      headers: {
        "xi-api-key": env.ELEVENLABS_API_KEY,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg"
      },
      body: JSON.stringify({
        text: text,
        model_id: "eleven_flash_v2_5",
        voice_settings: { stability: 0.58, similarity_boost: 0.80, speed: 1.08 }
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
        voice: "Excuse me... who are you? Why are you using this user account? Lock 2 failed, vault remains sealed."
      }, 403);
    }
    return json({ unlocked: true });
  }

  if (path === "/api/state" && request.method === "GET") {
    const unlocked = url.searchParams.get("unlocked") === "1";
    const topic = url.searchParams.get("topic") || "leads";
    const st = await env.DB.prepare("SELECT sleep_shield FROM vault_state WHERE id = 1").first();
    const sleepShield = st ? st.sleep_shield === 1 : false;

    const sql = unlocked
      ? "SELECT * FROM truth_queue ORDER BY id DESC"
      : "SELECT * FROM truth_queue WHERE is_family = 0 AND bucket = 'BLOCKED' ORDER BY id DESC";

    const { results: items } = await env.DB.prepare(sql).all();
    const mem = unlocked
      ? await env.DB.prepare("SELECT rule_text FROM topic_vault WHERE topic = ?").bind(topic).first()
      : null;

    const filtered = sleepShield ? items.filter((i) => i.urgency_pct >= 85) : items;

    let voice = "Hey boss, good morning. Sorry for disturbing, I know you are in busy work. ";
    if (!unlocked) {
      voice = "Excuse me... who are you? Why are you using this user account? Please complete Lock 2 to access private records.";
    } else if (sleepShield && filtered.length === 0) {
      voice = "Sleep shield is on, boss. Zero urgent alerts above 85 percent. Rest peacefully.";
    } else if (sleepShield && filtered.length > 0) {
      voice = "Boss, please wake up. Serious priority alert: " + filtered[0].title + ".";
    } else {
      const v = filtered.filter((i) => i.bucket === "VERIFIED" && i.is_family === 0).length;
      const c = filtered.filter((i) => i.bucket === "CHANCE").length;
      const b = filtered.filter((i) => i.bucket === "BLOCKED").length;
      const fam = filtered.find((i) => i.is_family === 1);
      voice += "You have " + v + " verified leads ready, " + c + " partial matches for review, and " + b + " spam numbers blocked. ";
      if (fam) {
        voice += "Also boss, your daughter sent 20 messages. I think she is mad, buy some chocolate so she forgets the anger! ";
      }
      voice += "Take care of your health boss. Have a nice day.";
    }

    return json({ unlocked, sleepShield, items: filtered, memory: mem ? mem.rule_text : "", voice });
  }

  if (path === "/api/simulate" && request.method === "POST") {
    const body = await request.json();
    const preset = body.preset;
    let row = ["leads", "VERIFIED", 95, "Verified Lead: Kiran Varma", "+91-98950XXXXX | WhatsApp Booking Confirmed", "Receipt #LIVE-901 | Real-Time Carrier + Slot Match", 70, 0];
    if (preset === "CHANCE") {
      row = ["leads", "CHANCE", 54, "Partial Lead: Anjali Nair", "+91-97460XXXXX | Valid number, unclear slot", "Receipt #LIVE-902 | Carrier Valid, Intent 54%", 50, 0];
    } else if (preset === "BLOCKED") {
      row = ["leads", "BLOCKED", 14, "Blocked Fake Lead: +91-11111XXXXX", "Invalid number pattern | Blocked automatically", "Receipt #LIVE-903 | Failed Number Check", 10, 0];
    }
    await env.DB.prepare(
      "INSERT INTO truth_queue (topic, bucket, confidence_pct, title, detail, proof_receipt, urgency_pct, is_family) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7]).run();
    return json({ ok: true });
  }

  if (path === "/api/resolve" && request.method === "POST") {
    const body = await request.json();
    if (body.action === "APPROVE") {
      await env.DB.prepare("UPDATE truth_queue SET bucket = 'VERIFIED', confidence_pct = 92 WHERE id = ?").bind(body.id).run();
    } else {
      await env.DB.prepare("UPDATE truth_queue SET bucket = 'BLOCKED', confidence_pct = 15 WHERE id = ?").bind(body.id).run();
    }
    return json({ ok: true });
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
        msg: "Stamped as NON-VERIFIED DEMO DATA. Remember: fake claims lower your trust value."
      });
    }
    return json({
      tag: "BLOCKED BY REPUTATION GUARD",
      msg: "Sorry sir, I cannot generate fake product data. It kills people's trust in you."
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
