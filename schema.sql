CREATE TABLE IF NOT EXISTS vault_state (
  id INTEGER PRIMARY KEY,
  habit_code TEXT NOT NULL,
  sleep_shield INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS truth_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic TEXT NOT NULL,
  bucket TEXT NOT NULL,
  confidence_pct INTEGER NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  proof_receipt TEXT NOT NULL,
  urgency_pct INTEGER DEFAULT 40,
  is_family INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS topic_vault (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic TEXT NOT NULL,
  rule_text TEXT NOT NULL
);

INSERT OR IGNORE INTO vault_state (id, habit_code, sleep_shield)
VALUES (1, '2580', 0);

INSERT OR IGNORE INTO truth_queue (id, topic, bucket, confidence_pct, title, detail, proof_receipt, urgency_pct, is_family)
VALUES
  (1, 'leads', 'VERIFIED', 97, 'Verified Buyer: Dr. Arun Menon', '+91-98471XXXXX | Dental Implant Slot Confirmed', 'Receipt #WA-4410 | OTP + Calendar Match', 65, 0),
  (2, 'leads', 'CHANCE', 52, 'Partial Match: Sneha Thomas', '+91-94470XXXXX | Valid number, missing slot', 'Receipt #FM-109 | Phone Active, Slot Empty', 48, 0),
  (3, 'leads', 'BLOCKED', 11, 'Blocked Spam: +91-90000XXXXX', 'Disconnected VoIP number | Auto-rejected', 'Receipt #TR-772 | Telecom Spam Registry Hit', 10, 0),
  (4, 'family', 'VERIFIED', 99, 'Daughter Sent 20 Messages', '20 messages in 3 mins | Playful tone, zero emergency', 'Receipt #VIP-01 | Family Priority Rule Active', 88, 1);

INSERT OR IGNORE INTO topic_vault (id, topic, rule_text)
VALUES
  (1, 'leads', 'Locked Rule: Only Verified (90%+) leads go to sales staff.'),
  (2, 'finance', 'Locked Rule: Pilot fee is Rs 2,499/mo via UPI after 7-day trial.');
