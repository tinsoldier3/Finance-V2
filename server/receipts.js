// Email receipts: attach each receipt to the bank transaction it belongs to, or create one if the bank row isn't there.
// Matching = same amount (to the cent), bank date within [-3, +5] days of the receipt (banks post late), not already claimed.
import { db, applyRules } from './db.js';

const RECEIPTS_ACCOUNT = 'Email receipts';

function receiptsAccountId() {
  const row = db.prepare("SELECT id FROM accounts WHERE type = 'receipts'").get();
  if (row) return row.id;
  // type 'receipts' is excluded from net worth: these are spending records, not money held anywhere
  return Number(db.prepare("INSERT INTO accounts (name, institution, type, opening_balance) VALUES (?, 'Gmail', 'receipts', 0)").run(RECEIPTS_ACCOUNT).lastInsertRowid);
}

function findMatch(r, claimed) {
  const rows = db.prepare(`
    SELECT t.id, t.date, t.description FROM transactions t JOIN accounts a ON a.id = t.account_id
    WHERE a.type != 'receipts' AND ABS(t.amount + ?) < 0.005
      AND t.date >= date(?, '-3 days') AND t.date <= date(?, '+5 days')
      AND t.id NOT IN (SELECT transaction_id FROM receipts WHERE transaction_id IS NOT NULL)`).all(r.amount, r.date, r.date)
    .filter((t) => !claimed.has(t.id));
  const dist = (t) => Math.abs(new Date(t.date) - new Date(r.date));
  rows.sort((a, b) => dist(a) - dist(b) || a.id - b.id);
  return rows[0] ?? null;
}

function clean(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('receipts must be a non-empty array');
  return list.map((r, i) => {
    const amount = Math.abs(Number(r.amount));
    if (!r.source_id || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') || !r.merchant || !(amount > 0)) {
      throw new Error(`receipt #${i + 1} needs source_id, date (YYYY-MM-DD), merchant and a non-zero amount`);
    }
    return { source_id: String(r.source_id), date: r.date, merchant: String(r.merchant), amount: Math.round(amount * 100) / 100, kind: r.kind || 'merchant', note: r.note || '' };
  });
}

// Returns what would happen to each receipt. With commit=true, also writes it.
export function processReceipts(list, { commit = false, createUnmatched = true } = {}) {
  const receipts = clean(list);
  // A receipt only counts as imported while its transaction still exists; if you deleted that transaction, it can be imported again.
  const known = new Set(db.prepare('SELECT source_id FROM receipts WHERE transaction_id IS NOT NULL').all().map((r) => r.source_id));
  const claimed = new Set();
  const results = [];
  if (commit) db.exec('BEGIN');
  try {
    for (const r of receipts) {
      if (known.has(r.source_id)) { results.push({ ...r, action: 'already_imported' }); continue; }
      known.add(r.source_id);
      const m = findMatch(r, claimed);
      if (m) {
        claimed.add(m.id);
        results.push({ ...r, action: 'matched', transaction_id: m.id, bank_description: m.description, bank_date: m.date });
        if (commit) {
          const tag = `Receipt: ${r.merchant}${r.note ? ' (' + r.note + ')' : ''}`;
          db.prepare("UPDATE transactions SET notes = CASE WHEN notes = '' OR notes IS NULL THEN ? ELSE notes || ' | ' || ? END WHERE id = ?").run(tag, tag, m.id);
          db.prepare('INSERT OR REPLACE INTO receipts (source_id, date, merchant, amount, kind, note, transaction_id, matched) VALUES (?,?,?,?,?,?,?,1)')
            .run(r.source_id, r.date, r.merchant, r.amount, r.kind, r.note, m.id);
        }
      } else if (createUnmatched) {
        results.push({ ...r, action: 'created' });
        if (commit) {
          const tid = Number(db.prepare('INSERT INTO transactions (account_id, date, description, amount, notes, hash) VALUES (?,?,?,?,?,?)')
            .run(receiptsAccountId(), r.date, r.merchant, -r.amount, r.note, 'receipt:' + r.source_id).lastInsertRowid);
          db.prepare('INSERT OR REPLACE INTO receipts (source_id, date, merchant, amount, kind, note, transaction_id, matched) VALUES (?,?,?,?,?,?,?,0)')
            .run(r.source_id, r.date, r.merchant, r.amount, r.kind, r.note, tid);
        }
      } else results.push({ ...r, action: 'skipped' });
    }
    if (commit) db.exec('COMMIT');
  } catch (e) { if (commit) db.exec('ROLLBACK'); throw e; }
  const count = (a) => results.filter((x) => x.action === a).length;
  return {
    matched: count('matched'), created: count('created'), already_imported: count('already_imported'), skipped: count('skipped'),
    categorized: commit ? applyRules(true) : 0, results,
  };
}

export function registerReceipts(app, wrap) {
  app.post('/api/receipts/preview', wrap((req) => processReceipts(req.body.receipts, { createUnmatched: req.body.createUnmatched !== false })));
  app.post('/api/receipts/import', wrap((req) => processReceipts(req.body.receipts, { commit: true, createUnmatched: req.body.createUnmatched !== false })));
}
