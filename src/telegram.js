const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const fs = require('fs');
const db = require('./database');
const ai = require('./ai');

let bot;
const uploadsDir = path.join(__dirname, '..', 'uploads');
const editSessions = {};
const addSessions = {};

function initTelegram() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || token === 'your_bot_token_here') {
    console.warn('⚠️  TELEGRAM_BOT_TOKEN not configured. Telegram features disabled.');
    return null;
  }

  bot = new TelegramBot(token, {
    polling: {
      interval: 300,
      params: { timeout: 10 },
    },
  });

  bot.on('webhook_error', (err) => console.error('Webhook error:', err.message));

  bot.on('polling_error', (err) => {
    if (err.message && err.message.includes('412')) {
      console.log('🔄 Resetting bot update offset...');
      bot._polling?.stop();
      setTimeout(() => bot._polling?.start(), 1000);
    }
  });

  bot.onText(/\/start/, handleStart);
  bot.onText(/\/help/, handleHelp);
  bot.onText(/\/today/, (msg) => sendTodayReport(msg.chat.id));
  bot.onText(/\/week/, (msg) => sendWeeklyReport(msg.chat.id));
  bot.onText(/\/month/, (msg) => sendMonthlyReport(msg.chat.id));
  bot.onText(/\/summary/, (msg) => sendAllTimeSummary(msg.chat.id));
  bot.onText(/\/photo/, handlePhotoHelp);
  bot.onText(/\/edit(?:\s+(\d+))?/, handleEdit);
  bot.onText(/\/tambah/, handleTambah);
  bot.onText(/\/items?\s+(\d+)/, handleItems);

  bot.on('message', handleMessage);

  console.log('🤖 Telegram bot initialized');
  return bot;
}

async function handleStart(msg) {
  const chatId = msg.chat.id;
  const message = [
    '👋 Selamat Datang di Receipt Tracker Bot!',
    '',
    'Saya akan mencatat keuangan Anda dari struk belanja.',
    '',
    '📊 Perintah:',
    '/today - Laporan hari ini',
    '/week - Laporan minggu ini',
    '/month - Laporan bulan ini',
    '/summary - Total seluruh pemasukan & pengeluaran',
    '/tambah - Tambah transaksi manual',
    '/items <id> - Lihat/tambah barang transaksi',
    '/edit <id> - Edit nominal transaksi',
    '/photo - Cara upload foto struk',
    '/help - Bantuan',
    '',
    '📸 Kirim foto struk langsung untuk diproses otomatis!',
  ].join('\n');
  bot.sendMessage(chatId, message).catch(() => {});
}

async function handleHelp(msg) {
  const message = [
    '📖 Bantuan Perintah:',
    '',
    '/today - Ringkasan transaksi hari ini',
    '/week - Ringkasan transaksi minggu ini',
    '/month - Laporan detail bulan ini',
    '/summary - Total seluruh pemasukan & pengeluaran',
    '/tambah - Tambah transaksi baru secara manual (input barang)',
    '/items <id> - Lihat daftar barang dari transaksi',
    '/edit <id> - Edit nominal transaksi',
    '/photo - Cara upload foto struk',
    '/start - Pesan selamat datang',
    '',
    '💡 Bot kirim laporan otomatis setiap jam 20:00.',
  ].join('\n');
  bot.sendMessage(msg.chat.id, message).catch(() => {});
}

async function handlePhotoHelp(msg) {
  const message = [
    '📸 Cara Upload Foto Struk:',
    '',
    '1. Ambil foto struk belanja',
    '2. Kirim foto ke chat ini',
    '3. Bot akan proses otomatis pake AI',
    '4. Hasil ditampilkan dan disimpan',
    '',
    '💡 Tips:',
    '• Pastikan pencahayaan cukup',
    '• Foto jelas dan tidak blur',
    '• Posisikan struk rata dalam frame',
  ].join('\n');
  bot.sendMessage(msg.chat.id, message, { parse_mode: 'Markdown' }).catch(() => {});
}

async function handleEdit(msg, match) {
  const chatId = msg.chat.id;
  const id = match[1];

  if (!id) {
    bot.sendMessage(chatId, '❌ Gunakan: /edit <id_transaksi>\nContoh: /edit 5').catch(() => {});
    return;
  }

  const txId = parseInt(id, 10);
  const tx = db.getTransactionById(txId);

  if (!tx) {
    bot.sendMessage(chatId, `❌ Transaksi ID ${txId} tidak ditemukan.`).catch(() => {});
    return;
  }

  const formattedAmount = new Intl.NumberFormat('id-ID').format(tx.amount);
  const typeLabel = tx.type === 'expense' ? 'Pengeluaran' : 'Pemasukan';

  editSessions[chatId] = { transactionId: txId, step: 'awaiting_amount' };

  const lines = [
    `✏️ Edit Transaksi #${txId}`,
    '',
    `💰 Nominal: Rp${formattedAmount}`,
    `📂 Kategori: ${tx.category || '-'}`,
    `📝 Tipe: ${typeLabel}`,
    `📅 Tanggal: ${tx.transaction_date || '-'}`,
    `📄 Deskripsi: ${tx.description || '-'}`,
    '',
    '📝 Kirim nominal baru (angka saja):',
  ];

  bot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'Markdown' }).catch(() => {});
}

async function handleTambah(msg) {
  const chatId = msg.chat.id;

  addSessions[chatId] = { step: 'awaiting_items', items: [] };

  const message = [
    '🛒 Tambah Transaksi Manual',
    '',
    'Kirim daftar barang dengan format:',
    '<nama barang> - <harga>',
    '',
    'Contoh:',
    'Indomie Goreng - 5000',
    'Telur - 2000',
    'Minyak - 15000',
    '',
    'Atau kirim "skip" jika tanpa barang.',
    'Ketik "selesai" setelah selesai.',
  ].join('\n');
  bot.sendMessage(chatId, message).catch(() => {});
}

async function handleItems(msg, match) {
  const chatId = msg.chat.id;
  const id = parseInt(match[1], 10);
  const tx = db.getTransactionById(id);

  if (!tx) {
    bot.sendMessage(chatId, `❌ Transaksi ID ${id} tidak ditemukan.`).catch(() => {});
    return;
  }

  let items = [];
  try {
    items = JSON.parse(tx.items || '[]');
  } catch (_) {}

  const lines = [
    `🛒 Barang Transaksi #${id}`,
    `💰 Total: Rp${new Intl.NumberFormat('id-ID').format(tx.amount)}`,
    '',
  ];

  if (items.length === 0) {
    lines.push('Belum ada barang.');
    lines.push('');
    lines.push('📝 Ketik "/tambah" untuk transaksi baru.');
  } else {
    for (const item of items) {
      const subtotal = (item.quantity || 1) * (item.price || 0);
      lines.push(`  • ${item.name} x${item.quantity || 1} = Rp${new Intl.NumberFormat('id-ID').format(subtotal)}`);
    }
  }

  bot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'Markdown' }).catch(() => {});
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;

  if (msg.photo) {
    return handlePhotoMessage(chatId, msg.photo);
  }

  if (!msg.text || msg.text.startsWith('/')) return;

  if (editSessions[chatId]) {
    return handleEditStep(chatId, msg.text);
  }

  if (addSessions[chatId]) {
    return handleAddStep(chatId, msg.text);
  }

  try {
    await bot.sendChatAction(chatId, 'typing');
    const reply = await ai.generateResponse(msg.text);
    if (reply) {
      try {
        await bot.sendMessage(chatId, reply, { parse_mode: 'Markdown' });
      } catch {
        await bot.sendMessage(chatId, reply);
      }
    }
  } catch (err) {
    console.error('AI message handler error:', err.message);
  }
}

async function handleAddStep(chatId, text) {
  const session = addSessions[chatId];

  if (session.step === 'awaiting_items') {
    if (text.toLowerCase() === 'selesai') {
      if (session.items.length === 0) {
        session.step = 'awaiting_amount';
        bot.sendMessage(chatId, '📝 Kirim total nominal (angka saja):').catch(() => {});
        return;
      }
      session.step = 'awaiting_amount';
      const itemList = session.items.map((item, i) =>
        `${i + 1}. ${item.name} - Rp${new Intl.NumberFormat('id-ID').format(item.price)}`
      ).join('\n');
      bot.sendMessage(chatId,
        `📋 Barang:\n${itemList}\n\n📝 Sekarang kirim total nominal (angka saja):`
      ).catch(() => {});
      return;
    }

    if (text.toLowerCase() === 'skip') {
      session.step = 'awaiting_amount';
      bot.sendMessage(chatId, '📝 Kirim total nominal (angka saja):').catch(() => {});
      return;
    }

    const match = text.match(/^\s*(.+?)\s*[-–:]\s*(\d[\d.,]*)\s*$/);
    if (match) {
      const name = match[1].trim();
      const price = parseFloat(match[2].replace(/\./g, '').replace(',', '.'));
      if (!isNaN(price) && price > 0) {
        session.items.push({ name, quantity: 1, price });
        bot.sendMessage(chatId,
          `✅ ${name} - Rp${new Intl.NumberFormat('id-ID').format(price)}\n` +
          `Total ${session.items.length} barang. Kirim lagi atau ketik "selesai".`
        ).catch(() => {});
        return;
      }
    }

    bot.sendMessage(chatId,
      'Format salah. Gunakan: Nama Barang - Harga\n' +
      'Contoh: Indomie Goreng - 5000\n' +
      'Atau ketik "selesai" jika sudah cukup.'
    ).catch(() => {});
    return;
  }

  if (session.step === 'awaiting_amount') {
    const amount = parseFloat(text.replace(/[^0-9,]/g, '').replace(',', '.'));
    if (isNaN(amount) || amount <= 0) {
      bot.sendMessage(chatId, '❌ Nominal tidak valid. Kirim angka saja, contoh: 50000').catch(() => {});
      return;
    }

    session.step = 'awaiting_type';
    session.amount = amount;
    bot.sendMessage(chatId,
      '📝 Pilih tipe:\n' +
      'Ketik "1" untuk Pengeluaran\n' +
      'Ketik "2" untuk Pemasukan'
    ).catch(() => {});
    return;
  }

  if (session.step === 'awaiting_type') {
    if (text === '1') {
      session.type = 'expense';
    } else if (text === '2') {
      session.type = 'income';
    } else {
      bot.sendMessage(chatId, '❌ Ketik "1" (Pengeluaran) atau "2" (Pemasukan)').catch(() => {});
      return;
    }

    session.step = 'awaiting_category';
    const catList = [
      '1. Makanan & Minuman',
      '2. Transportasi',
      '3. Belanja',
      '4. Tagihan',
      '5. Hiburan',
      '6. Kesehatan',
      '7. Pendidikan',
      '8. Lainnya',
    ];
    bot.sendMessage(chatId,
      '📂 Pilih kategori:\n' + catList.join('\n') + '\n\nKetik nomor (1-8):'
    ).catch(() => {});
    return;
  }

  if (session.step === 'awaiting_category') {
    const categories = [
      'Makanan & Minuman', 'Transportasi', 'Belanja', 'Tagihan',
      'Hiburan', 'Kesehatan', 'Pendidikan', 'Lainnya (Pengeluaran)',
    ];
    const idx = parseInt(text, 10) - 1;
    if (isNaN(idx) || idx < 0 || idx >= categories.length) {
      bot.sendMessage(chatId, '❌ Ketik nomor 1-8.').catch(() => {});
      return;
    }

    session.category = categories[idx];
    const desc = session.items.map(i => i.name).join(', ');

    const itemsJson = JSON.stringify(session.items);

    const id = db.addTransaction({
      amount: session.amount,
      description: desc || session.category,
      category: session.category,
      type: session.type,
      photo_path: '',
      ocr_text: '',
      transaction_date: new Date().toISOString().split('T')[0],
      items: itemsJson,
    });

    delete addSessions[chatId];

    const lines = [
      '✅ Transaksi berhasil disimpan!',
      '',
      `💰 Total: Rp${new Intl.NumberFormat('id-ID').format(session.amount)}`,
      `📂 Kategori: ${session.category}`,
      `📝 Tipe: ${session.type === 'expense' ? 'Pengeluaran' : 'Pemasukan'}`,
      `🆔 ID: ${id}`,
    ];

    if (session.items.length > 0) {
      lines.push('');
      lines.push('🛒 Barang:');
      for (const item of session.items) {
        lines.push(`  • ${item.name} x${item.quantity} = Rp${new Intl.NumberFormat('id-ID').format(item.price)}`);
      }
    }

    await bot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'Markdown' });
  }
}

async function handlePhotoMessage(chatId, photo) {
  try {
    await bot.sendMessage(chatId, '⏳ Memproses foto struk...');

    const fileId = photo[photo.length - 1].file_id;
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const tempPath = await bot.downloadFile(fileId, uploadsDir);
    const ext = path.extname(tempPath) || '.jpg';
    const newPath = path.join(uploadsDir, `telegram_${Date.now()}${ext}`);
    fs.renameSync(tempPath, newPath);

    console.log('Processing receipt image:', newPath);
    const receipt = await ai.processReceiptImage(newPath);

    if (!receipt) {
      await bot.sendMessage(chatId,
        '❌ Maaf, AI tidak bisa membaca struk ini.\n\n' +
        '💡 Coba foto ulang dengan pencahayaan lebih terang.\n' +
        'Atau gunakan /tambah untuk input manual.'
      );
      return;
    }

    if (receipt.error === 'no_model') {
      await bot.sendMessage(chatId,
        '❌ Fitur AI tidak tersedia. GEMINI_API_KEY belum diatur.'
      );
      return;
    }

    const itemsJson = receipt.items && receipt.items.length > 0
      ? JSON.stringify(receipt.items.map(name => ({ name, quantity: 1, price: 0 })))
      : '[]';

    const id = db.addTransaction({
      amount: receipt.total,
      description: receipt.items ? receipt.items.join(', ') : receipt.store || '',
      category: receipt.category || 'Lainnya (Pengeluaran)',
      type: receipt.type || 'expense',
      photo_path: `/uploads/${path.basename(newPath)}`,
      ocr_text: JSON.stringify(receipt),
      transaction_date: receipt.date || new Date().toISOString().split('T')[0],
      items: itemsJson,
    });

    const totalFormatted = new Intl.NumberFormat('id-ID').format(receipt.total);
    const lines = [
      '✅ Struk Berhasil Diproses!',
      '',
      `🏪 Toko: ${receipt.store || '-'}`,
      `📅 Tanggal: ${receipt.date || '-'}`,
      `💰 Total: Rp${totalFormatted}`,
      `📂 Kategori: ${receipt.category || 'Lainnya (Pengeluaran)'}`,
      `📝 Tipe: ${receipt.type === 'expense' ? 'Pengeluaran' : 'Pemasukan'}`,
    ];

    if (receipt.items && receipt.items.length > 0) {
      lines.push('');
      lines.push('🛒 Barang:');
      for (const item of receipt.items) {
        lines.push(`  • ${item}`);
      }
    }

    lines.push('');
    lines.push(`🆔 ID: ${id}`);
    lines.push('');
    lines.push(`💡 Gunakan /items ${id} untuk lihat detail barang.`);

    await bot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'Markdown' });
  } catch (err) {
    console.error('Photo handler error:', err.message);
    await bot.sendMessage(chatId, '❌ Gagal memproses foto. Coba lagi.');
  }
}

async function sendMessage(chatId, message) {
  if (!bot) return;
  try {
    await bot.sendMessage(chatId, message, { parse_mode: 'HTML' });
  } catch (err) {
    console.error('Failed to send Telegram message:', err.message);
  }
}

function formatCurrency(amount) {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR' }).format(amount);
}

async function sendTodayReport(chatId) {
  const summary = db.getTodaySummary();
  const message = [
    '<b>📊 LAPORAN HARIAN</b>',
    `Tanggal: <b>${new Date().toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</b>`,
    '',
    `💰 Pemasukan: <b>${formatCurrency(summary.income)}</b>`,
    `💸 Pengeluaran: <b>${formatCurrency(summary.expense)}</b>`,
    `📊 Saldo: <b>${formatCurrency(summary.balance)}</b>`,
    '',
    summary.balance >= 0 ? '✅ Keuangan hari ini sehat!' : '⚠️ Pengeluaran melebihi pemasukan!',
  ].join('\n');
  await sendMessage(chatId, message);
}

async function sendWeeklyReport(chatId) {
  const summary = db.getWeeklySummary();
  const message = [
    '<b>📊 LAPORAN MINGGUAN</b>',
    `Periode: ${new Date(summary.start_date).toLocaleDateString('id-ID')} - ${new Date(summary.end_date).toLocaleDateString('id-ID')}`,
    '',
    `💰 Total Pemasukan: <b>${formatCurrency(summary.income)}</b>`,
    `💸 Total Pengeluaran: <b>${formatCurrency(summary.expense)}</b>`,
    `📊 Saldo: <b>${formatCurrency(summary.balance)}</b>`,
  ].join('\n');
  await sendMessage(chatId, message);
}

async function sendMonthlyReport(chatId) {
  const summary = db.getMonthlySummary();
  const lines = [
    '<b>📊 LAPORAN BULANAN</b>',
    `Periode: ${new Date(summary.start_date).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}`,
    '',
    `💰 Total Pemasukan: <b>${formatCurrency(summary.income)}</b>`,
    `💸 Total Pengeluaran: <b>${formatCurrency(summary.expense)}</b>`,
    `📊 Saldo: <b>${formatCurrency(summary.balance)}</b>`,
    `📝 Total Transaksi: ${summary.total_transactions}`,
    '',
  ];

  if (summary.expense_by_category.length > 0) {
    lines.push('<b>📂 Pengeluaran per Kategori:</b>');
    for (const cat of summary.expense_by_category) {
      const pct = summary.expense > 0 ? (cat.total / summary.expense * 100) : 0;
      lines.push(`  • ${cat.category}: ${formatCurrency(cat.total)} (${pct.toFixed(1)}%)`);
    }
    lines.push('');
  }

  if (summary.income_by_category.length > 0) {
    lines.push('<b>📂 Pemasukan per Kategori:</b>');
    for (const cat of summary.income_by_category) {
      const pct = summary.income > 0 ? (cat.total / summary.income * 100) : 0;
      lines.push(`  • ${cat.category}: ${formatCurrency(cat.total)} (${pct.toFixed(1)}%)`);
    }
  }

  await sendMessage(chatId, lines.join('\n'));
}

async function sendDailyReport() {
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!chatId || chatId === 'your_chat_id_here') {
    console.warn('TELEGRAM_CHAT_ID not configured. Cannot send daily report.');
    return;
  }
  await sendTodayReport(chatId);
}

async function sendWeeklySummary() {
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!chatId || chatId === 'your_chat_id_here') {
    console.warn('TELEGRAM_CHAT_ID not configured. Cannot send weekly report.');
    return;
  }
  await sendWeeklyReport(chatId);
}

async function handleEditStep(chatId, text) {
  const session = editSessions[chatId];

  if (session.step === 'awaiting_amount') {
    const amount = parseFloat(text.replace(/[^0-9,]/g, '').replace(',', '.'));
    if (isNaN(amount) || amount <= 0) {
      bot.sendMessage(chatId, '❌ Nominal tidak valid. Kirim angka, contoh: 50000').catch(() => {});
      return;
    }

    try {
      const success = db.updateTransaction(session.transactionId, { amount });
      if (success) {
        const formatted = new Intl.NumberFormat('id-ID').format(amount);
        bot.sendMessage(chatId,
          `✅ Transaksi #${session.transactionId} berhasil diperbarui!\n\n💰 Nominal baru: Rp${formatted}`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      } else {
        bot.sendMessage(chatId, '❌ Gagal memperbarui transaksi.').catch(() => {});
      }
    } catch (err) {
      bot.sendMessage(chatId, `❌ Error: ${err.message}`).catch(() => {});
    }

    delete editSessions[chatId];
  }
}

async function sendAllTimeSummary(chatId) {
  const summary = db.getAllTimeSummary();
  const count = db.getAllTransactions().length;

  const message = [
    '<b>📊 LAPORAN SELURUH WAKTU</b>',
    `Total transaksi: <b>${count}</b>`,
    '',
    `💰 Total Pemasukan: <b>${formatCurrency(summary.income)}</b>`,
    `💸 Total Pengeluaran: <b>${formatCurrency(summary.expense)}</b>`,
    `📊 Saldo Akhir: <b>${formatCurrency(summary.balance)}</b>`,
    '',
    summary.balance >= 0 ? '✅ Keuangan Anda sehat!' : '⚠️ Pengeluaran melebihi pemasukan secara total!',
  ].join('\n');

  await sendMessage(chatId, message);
}

module.exports = {
  initTelegram,
  sendMessage,
  sendDailyReport,
  sendWeeklySummary,
  sendMonthlyReport,
};
