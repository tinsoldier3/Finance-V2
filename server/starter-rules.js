// Suggested auto-categorize rules, based on merchants seen in the user's own receipts and Venmo statements.
// Order matters: the first matching rule wins, so specific patterns come before general ones.
import { db, applyRules } from './db.js';

export const STARTER_RULES = [
  // Income first: Venmo cash-back lines mention the merchant ("Cash back on your purchase at Uber"), so they must win
  ['cash back on your purchase', 'Income'], ['dividend payment', 'Income'],
  // Food
  ['hy-vee', 'Groceries'], ['hyvee', 'Groceries'],
  ['cottingham butler', 'Groceries'], ['365 retail', 'Groceries'],          // office micro-market snacks
  ['jersey mike', 'Restaurants'], ['blend business dining', 'Restaurants'],
  ['uber eats', 'Restaurants'],                                              // before plain "uber"
  // Shopping
  ['target', 'Shopping'], ['amazon', 'Shopping'], ['amzn', 'Shopping'],
  ['best buy', 'Shopping'], ['bestbuy', 'Shopping'], ['fanatics', 'Shopping'], ['dhgate', 'Shopping'],
  // Getting around
  ['uber', 'Auto & Transport'], ['passport parking', 'Auto & Transport'], ['gopassport', 'Auto & Transport'],
  // Fun and subscriptions
  ['comic world', 'Entertainment'], ['gnome games', 'Entertainment'], ['cryptid arcade', 'Entertainment'],
  ['playstation', 'Entertainment'], ['sony interactive', 'Entertainment'],
  ['xbox', 'Subscriptions'], ['apple.com/bill', 'Subscriptions'], ['itunes', 'Subscriptions'],
  // Money moving between your own accounts (not spending)
  ['payment thank you', 'Credit Card Payment'], ['capital one', 'Credit Card Payment'],
  ['apple card', 'Credit Card Payment'], ['gsbank', 'Credit Card Payment'],
  // Insurance
  ['state farm', 'Insurance'],
];

function plan() {
  const cats = Object.fromEntries(db.prepare('SELECT id, name FROM categories').all().map((c) => [c.name, c.id]));
  const have = new Set(db.prepare('SELECT pattern FROM rules').all().map((r) => r.pattern.toLowerCase()));
  return STARTER_RULES.map(([pattern, category]) => ({
    pattern, category, category_id: cats[category] ?? null, exists: have.has(pattern),
  }));
}

export function registerStarterRules(app, wrap) {
  app.get('/api/rules/starter', wrap(() => plan()));
  app.post('/api/rules/starter', wrap(() => {
    const todo = plan().filter((r) => !r.exists && r.category_id);
    const ins = db.prepare('INSERT INTO rules (pattern, category_id) VALUES (?, ?)');
    db.exec('BEGIN');
    for (const r of todo) ins.run(r.pattern, r.category_id);   // inserted in list order so specific rules keep priority
    db.exec('COMMIT');
    return { added: todo.length, categorized: applyRules(true) };
  }));
}
