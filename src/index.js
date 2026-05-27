const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const multer = require('multer');
const db = require('./database');
const telegram = require('./telegram');
const scheduler = require('./scheduler');
const ai = require('./ai');

const app = express();
const PORT = process.env.PORT || 3000;

const uploadsDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1E9)}${ext}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use('/uploads', express.static(uploadsDir));

// Initialize database
db.initDatabase();
console.log('🗄️  Database initialized');

// Initialize Telegram bot
const bot = telegram.initTelegram();

// Initialize scheduler
scheduler.initScheduler();

// Initialize AI
ai.initAI();

// Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/api/transactions', (req, res) => {
  const { start_date, end_date, category } = req.query;

  let transactions;
  if (start_date && end_date) {
    transactions = db.getTransactionsByDateRange(start_date, end_date);
  } else if (category) {
    transactions = db.getTransactionsByCategory(category);
  } else {
    transactions = db.getAllTransactions();
  }

  res.json({ success: true, data: transactions });
});

app.post('/api/transactions', upload.single('photo'), (req, res) => {
  const { amount, description, category, type, ocr_text, transaction_date, items } = req.body;

  if (!amount || !type || !transaction_date) {
    return res.status(400).json({
      success: false,
      error: 'amount, type, and transaction_date are required',
    });
  }

  if (!['income', 'expense'].includes(type)) {
    return res.status(400).json({
      success: false,
      error: 'type must be "income" or "expense"',
    });
  }

  try {
    const photoPath = req.file ? `/uploads/${req.file.filename}` : '';

    const id = db.addTransaction({
      amount: parseFloat(amount),
      description: description || '',
      category: category || '',
      type,
      photo_path: photoPath,
      ocr_text: ocr_text || '',
      transaction_date,
      items: items || '[]',
    });

    res.json({ success: true, data: { id, photo_path: photoPath } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/categories', (req, res) => {
  const categories = db.getCategories();
  res.json({ success: true, data: categories });
});

app.get('/api/summary/today', (req, res) => {
  res.json({ success: true, data: db.getTodaySummary() });
});

app.get('/api/summary/weekly', (req, res) => {
  res.json({ success: true, data: db.getWeeklySummary() });
});

app.get('/api/summary/monthly', (req, res) => {
  res.json({ success: true, data: db.getMonthlySummary() });
});

app.get('/api/summary/all', (req, res) => {
  res.json({ success: true, data: db.getAllTimeSummary() });
});

app.put('/api/transactions/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { amount, description, category, type, transaction_date } = req.body;

  if (isNaN(id)) {
    return res.status(400).json({ success: false, error: 'Invalid transaction ID' });
  }

  const existing = db.getTransactionById(id);
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Transaction not found' });
  }

  try {
    const success = db.updateTransaction(id, {
      amount: amount !== undefined ? parseFloat(amount) : undefined,
      description,
      category,
      type,
      transaction_date,
    });

    if (success) {
      res.json({ success: true, data: db.getTransactionById(id) });
    } else {
      res.status(500).json({ success: false, error: 'Failed to update transaction' });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/summary/category-breakdown', (req, res) => {
  const { start_date, end_date } = req.query;
  if (!start_date || !end_date) {
    return res.status(400).json({ success: false, error: 'start_date and end_date are required' });
  }
  res.json({ success: true, data: db.getCategoryBreakdown(start_date, end_date) });
});

app.post('/api/telegram/test', async (req, res) => {
  if (!bot) {
    return res.status(400).json({
      success: false,
      error: 'Telegram bot not configured. Set TELEGRAM_BOT_TOKEN in .env',
    });
  }

  const chatId = req.body.chat_id || process.env.TELEGRAM_CHAT_ID;
  if (!chatId) {
    return res.status(400).json({
      success: false,
      error: 'chat_id is required (in request body or TELEGRAM_CHAT_ID in .env)',
    });
  }

  try {
    await telegram.sendMonthlyReport(chatId);
    res.json({ success: true, message: 'Report sent!' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════╗
║     Receipt Tracker Backend Server     ║
╠════════════════════════════════════════╣
║  Port: ${PORT}                           ║
║  API: http://localhost:${PORT}/api         ║
║  Health: http://localhost:${PORT}/api/health ║
╚════════════════════════════════════════╝
  `);
});
