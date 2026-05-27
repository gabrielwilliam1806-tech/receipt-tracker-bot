const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');

const dbPath = path.join(__dirname, '..', 'data', 'transactions.db');
let db;

async function initDatabase() {
  const dataDir = path.join(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const SQL = await initSqlJs();

  if (fs.existsSync(dbPath)) {
    const buffer = fs.readFileSync(dbPath);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA journal_mode=WAL');
  db.run('PRAGMA synchronous=NORMAL');
  db.run('PRAGMA cache_size=-8000');
  db.run('PRAGMA temp_store=MEMORY');

  db.run(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
      keywords TEXT
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount REAL NOT NULL,
      description TEXT,
      category TEXT,
      type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
      photo_path TEXT,
      ocr_text TEXT,
      transaction_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      items TEXT DEFAULT '[]'
    )
  `);

  // Migration: add items column if missing
  try {
    db.run("ALTER TABLE transactions ADD COLUMN items TEXT DEFAULT '[]'");
  } catch (_) {}

  db.run('CREATE INDEX IF NOT EXISTS idx_trans_date ON transactions(transaction_date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_trans_type ON transactions(type)');
  db.run('CREATE INDEX IF NOT EXISTS idx_trans_category ON transactions(category)');
  db.run('CREATE INDEX IF NOT EXISTS idx_trans_date_type ON transactions(transaction_date, type)');

  saveDatabase();
  seedCategories();
  return db;
}

function saveDatabase() {
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(dbPath, buffer);
}

function seedCategories() {
  const count = db.exec('SELECT COUNT(*) as count FROM categories');
  if (count.length > 0 && count[0].values[0][0] > 0) return;

  const insert = db.prepare('INSERT OR IGNORE INTO categories (name, type, keywords) VALUES (?, ?, ?)');
  const categories = [
    ['Makanan & Minuman', 'expense', 'makan,minum,nasi,mie,ayam,bakso,soto,sate,gorengan,kopi,teh,indomie,restoran,kafe,warteg,pecel'],
    ['Transportasi', 'expense', 'bensin,bbm,pertalite,pertamax,solar,tol,parkir,gojek,grab,taxi,ojek,bus,kereta,transit,angkot,travel'],
    ['Belanja', 'expense', 'belanja,pasar,supermarket,sembako,minyak,beras,gula,telur,sayur,bumbu,alfamart,indomaret,hypermart'],
    ['Tagihan', 'expense', 'listrik,pln,pdam,air,telpon,internet,pulsa,indihome,tv kabel,angsuran,bpjs,kartu kredit'],
    ['Hiburan', 'expense', 'netflix,spotify,youtube,nonton,film,bioskop,game,steam,konser,liburan,wisata'],
    ['Kesehatan', 'expense', 'obat,dokter,rumah sakit,klinik,apotik,vitamin,cek kesehatan'],
    ['Pendidikan', 'expense', 'buku,kursus,les,sekolah,kuliah,peralatan sekolah,bimbel'],
    ['Gaji', 'income', 'gaji,honor,upah,pendapatan,pendapatan,income'],
    ['Freelance', 'income', 'freelance,project,design,tulis,web,aplikasi,konsultan'],
    ['Investasi', 'income', 'saham,bunga,crypto,bagi hasil,dividen,bonus'],
    ['Lainnya (Pengeluaran)', 'expense', ''],
    ['Lainnya (Pemasukan)', 'income', ''],
  ];

  for (const [name, type, keywords] of categories) {
    insert.run([name, type, keywords]);
  }
  saveDatabase();
}

function getAllTransactions() {
  const result = db.exec('SELECT * FROM transactions ORDER BY created_at DESC');
  if (result.length === 0) return [];
  const columns = result[0].columns;
  return result[0].values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    return obj;
  });
}

function getTransactionsByDateRange(startDate, endDate) {
  const stmt = db.prepare('SELECT * FROM transactions WHERE transaction_date BETWEEN ? AND ? ORDER BY created_at DESC');
  stmt.bind([startDate, endDate]);
  const results = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    results.push(row);
  }
  stmt.free();
  return results;
}

function getTransactionsByCategory(category) {
  const stmt = db.prepare('SELECT * FROM transactions WHERE category = ? ORDER BY created_at DESC');
  stmt.bind([category]);
  const results = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    results.push(row);
  }
  stmt.free();
  return results;
}

function addTransaction(transaction) {
  const stmt = db.prepare(`
    INSERT INTO transactions (amount, description, category, type, photo_path, ocr_text, transaction_date, items)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run([
    transaction.amount,
    transaction.description || '',
    transaction.category || '',
    transaction.type,
    transaction.photo_path || '',
    transaction.ocr_text || '',
    transaction.transaction_date,
    transaction.items || '[]'
  ]);
  stmt.free();
  saveDatabase();
  const result = db.exec('SELECT last_insert_rowid() as id');
  return result[0].values[0][0];
}

function getCategories() {
  const result = db.exec('SELECT * FROM categories');
  if (result.length === 0) return [];
  const columns = result[0].columns;
  return result[0].values.map(row => {
    const obj = {};
    columns.forEach((col, i) => { obj[col] = row[i]; });
    return obj;
  });
}

function getTodaySummary() {
  const today = new Date().toISOString().split('T')[0];
  const stmt = db.prepare(`
    SELECT type, COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE transaction_date = ?
    GROUP BY type
  `);
  stmt.bind([today]);
  let income = 0, expense = 0;
  while (stmt.step()) {
    const row = stmt.getAsObject();
    if (row.type === 'income') income = row.total;
    else expense = row.total;
  }
  stmt.free();
  return { income, expense, balance: income - expense };
}

function getWeeklySummary() {
  const now = new Date();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay());
  const start = startOfWeek.toISOString().split('T')[0];
  const end = now.toISOString().split('T')[0];

  const stmt = db.prepare(`
    SELECT type, COALESCE(SUM(amount), 0) as total
    FROM transactions
    WHERE transaction_date BETWEEN ? AND ?
    GROUP BY type
  `);
  stmt.bind([start, end]);
  let income = 0, expense = 0;
  while (stmt.step()) {
    const row = stmt.getAsObject();
    if (row.type === 'income') income = row.total;
    else expense = row.total;
  }
  stmt.free();
  return { income, expense, balance: income - expense, start_date: start, end_date: end };
}

function getMonthlySummary() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
  const end = now.toISOString().split('T')[0];

  const stmt = db.prepare(`
    SELECT type, category, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
    FROM transactions
    WHERE transaction_date BETWEEN ? AND ?
    GROUP BY type, category
    ORDER BY type, total DESC
  `);
  stmt.bind([start, end]);

  let income = 0, expense = 0;
  const expenseByCategory = [];
  const incomeByCategory = [];
  let totalCount = 0;

  while (stmt.step()) {
    const row = stmt.getAsObject();
    totalCount += row.count;
    if (row.type === 'income') {
      income += row.total;
      incomeByCategory.push({ category: row.category, total: row.total, count: row.count });
    } else {
      expense += row.total;
      expenseByCategory.push({ category: row.category, total: row.total, count: row.count });
    }
  }
  stmt.free();

  return {
    income, expense, balance: income - expense,
    start_date: start, end_date: end,
    expense_by_category: expenseByCategory,
    income_by_category: incomeByCategory,
    total_transactions: totalCount
  };
}

function getAllTimeSummary() {
  const stmt = db.prepare(`
    SELECT type, COALESCE(SUM(amount), 0) as total
    FROM transactions
    GROUP BY type
  `);
  stmt.bind([]);
  let income = 0, expense = 0;
  while (stmt.step()) {
    const row = stmt.getAsObject();
    if (row.type === 'income') income = row.total;
    else expense = row.total;
  }
  stmt.free();
  return { income, expense, balance: income - expense };
}

function getTransactionById(id) {
  const stmt = db.prepare('SELECT * FROM transactions WHERE id = ?');
  stmt.bind([id]);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }
  stmt.free();
  return null;
}

function updateTransaction(id, data) {
  const existing = getTransactionById(id);
  if (!existing) return false;

  const amount = data.amount != null ? data.amount : existing.amount;
  const description = data.description != null ? data.description : existing.description;
  const category = data.category != null ? data.category : existing.category;
  const type = data.type != null ? data.type : existing.type;
  const transaction_date = data.transaction_date != null ? data.transaction_date : existing.transaction_date;
  const items = data.items != null ? data.items : (existing.items || '[]');

  const stmt = db.prepare(`
    UPDATE transactions
    SET amount = ?, description = ?, category = ?, type = ?, transaction_date = ?, items = ?
    WHERE id = ?
  `);
  stmt.run([amount, description, category, type, transaction_date, items, id]);
  stmt.free();
  saveDatabase();
  return true;
}

function getCategoryBreakdown(startDate, endDate) {
  const stmt = db.prepare(`
    SELECT category, type, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
    FROM transactions
    WHERE transaction_date BETWEEN ? AND ?
    GROUP BY category
    ORDER BY total DESC
  `);
  stmt.bind([startDate, endDate]);
  const results = [];
  while (stmt.step()) {
    const row = stmt.getAsObject();
    results.push(row);
  }
  stmt.free();
  return results;
}

module.exports = {
  initDatabase,
  getAllTransactions,
  getTransactionsByDateRange,
  getTransactionsByCategory,
  addTransaction,
  getCategories,
  getTodaySummary,
  getWeeklySummary,
  getMonthlySummary,
  getAllTimeSummary,
  getTransactionById,
  updateTransaction,
  getCategoryBreakdown,
};
