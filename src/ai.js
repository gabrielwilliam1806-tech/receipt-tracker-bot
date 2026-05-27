const { GoogleGenerativeAI } = require('@google/generative-ai');

let genAI;
let models = [];

const PER_MODEL_TIMEOUT = 15000;
const OVERALL_TIMEOUT = 30000;

function initAI() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    console.warn('⚠️  GEMINI_API_KEY not configured. AI features disabled.');
    console.warn('   Get a free API key at https://aistudio.google.com/apikey');
    return null;
  }

  genAI = new GoogleGenerativeAI(apiKey);

  const modelNames = ['gemini-2.0-flash'];
  for (const name of modelNames) {
    try {
      const m = genAI.getGenerativeModel({ model: name });
      models.push({ name, model: m });
    } catch (e) {
      console.warn(`⚠️  Failed to load model ${name}: ${e.message}`);
    }
  }

  if (models.length === 0) {
    console.error('❌ No AI models available');
    return null;
  }

  console.log(`🤖 Google Gemini AI initialized (${models.map(m => m.name).join(', ')})`);
  return models[0].model;
}

function callWithTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMEOUT after ${ms}ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

async function tryModelOnce(modelObj, contents) {
  console.log(`Processing with model: ${modelObj.name} (timeout ${PER_MODEL_TIMEOUT}ms)`);
  const result = await callWithTimeout(modelObj.model.generateContent(contents), PER_MODEL_TIMEOUT);
  const response = await result.response;
  return response;
}

async function generateResponse(userMessage) {
  if (models.length === 0) return null;

  const prompt = [
    'Kamu adalah asisten keuangan pribadi yang membantu mencatat pengeluaran dan pemasukan.',
    'Jawab pertanyaan user dengan ramah dan informatif dalam Bahasa Indonesia.',
    'Jika user ingin mencatat transaksi, arahkan mereka untuk menggunakan aplikasi.',
    'Balas dengan singkat dan jelas (maks 3-4 kalimat).',
    '',
    `User: ${userMessage}`,
    'Asisten:',
  ].join('\n');

  // Coba model secara paralel, siapa cepat dia dapat
  const attempts = models.map(m => tryModelOnce(m, prompt).then(r => r.text()));
  try {
    return await callWithTimeout(Promise.race(attempts), OVERALL_TIMEOUT);
  } catch (err) {
    console.error('AI generate error (all models):', err.message);
  }
  return 'Maaf, saya sedang mengalami gangguan. Silakan coba lagi nanti.';
}

async function processReceiptImage(imagePath) {
  if (models.length === 0) {
    console.error('AI model not initialized');
    return { error: 'no_model' };
  }

  const startTime = Date.now();

  try {
    const fs = require('fs');

    if (!fs.existsSync(imagePath)) {
      console.error('Image file not found:', imagePath);
      return null;
    }
    const stat = fs.statSync(imagePath);
    if (stat.size === 0) {
      console.error('Image file is empty:', imagePath);
      return null;
    }
    const maxSize = 20 * 1024 * 1024;
    if (stat.size > maxSize) {
      console.error('Image file too large:', stat.size, 'bytes');
      return null;
    }

    const imageData = fs.readFileSync(imagePath);
    const base64Image = imageData.toString('base64');
    const mimeType = imagePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';

    const prompt = [
      'Kamu adalah asisten yang membaca struk belanja (receipt) dari foto.',
      'Analisis gambar struk ini dan berikan informasi DALAM FORMAT JSON SAJA.',
      '',
      'PENTING: HANYA keluarkan JSON. TANPA markdown, TANPA ```, TANPA teks lain, TANPA komentar.',
      'Keluarkan JSON MURNI yang bisa langsung di-parse.',
      '',
      'Format JSON yang diharapkan:',
      '{',
      '  "store": "nama toko atau perusahaan",',
      '  "date": "YYYY-MM-DD",',
      '  "items": ["nama barang 1", "nama barang 2"],',
      '  "total": 0,',
      '  "category": "salah satu dari: Makanan & Minuman, Transportasi, Belanja, Tagihan, Hiburan, Kesehatan, Pendidikan, Lainnya (Pengeluaran)",',
      '  "type": "expense"',
      '}',
      '',
      'Petunjuk detail:',
      '- Baca struk dengan SANGAT TELITI.',
      '- Cari TOTAL AKHIR yang harus dibayar — ini adalah angka yang PALING PENTING.',
      '- Total adalah angka saja tanpa Rp, titik, atau koma sebagai pemisah ribuan (contoh: 50000).',
      '- Jika total menggunakan titik sebagai pemisah desimal, gunakan titik (contoh: 50000.50).',
      '- Jika ada diskon, cari total SETELAH diskon (grand total / total akhir).',
      '- Items: daftar nama barang yang dibeli (setidaknya 1 item, maksimal 10 item teratas jika terlalu banyak).',
      '- Category: pilih kategori yang PALING SESUAI dari daftar yang diberikan.',
      '- Type: hampir selalu "expense". Gunakan "income" hanya jika jelas-jelas struk pemasukan.',
      '- Jika struk tidak terbaca sama sekali (blur/gelap), tetap usahakan ekstrak informasi sebanyak mungkin.',
      '- JANGAN mengarang data. Jika suatu field tidak dapat dibaca, isi dengan string kosong atau 0.',
    ].join('\n');

    const contents = [prompt, {
      inlineData: {
        mimeType,
        data: base64Image,
      },
    }];

    // Coba semua model secara paralel
    const modelAttempts = models.map(modelObj =>
      tryModelOnce(modelObj, contents).then(response => ({ modelObj, response }))
    );

    let winner;
    try {
      winner = await callWithTimeout(Promise.race(modelAttempts), OVERALL_TIMEOUT);
    } catch (raceErr) {
      // Semua timeout / error — tunggu sisa yang mungkin sukses
      console.log('All models timed out in race, waiting for remaining...');
      const settled = await Promise.allSettled(modelAttempts);
      for (const s of settled) {
        if (s.status === 'fulfilled') {
          winner = s.value;
          break;
        }
      }
      if (!winner) {
        console.log('All models exhausted, receipt processing failed');
        return null;
      }
    }

    console.log(`Winner: ${winner.modelObj.name} (${Date.now() - startTime}ms)`);
    const text = winner.response.text().trim();

    console.log(`AI raw response (${winner.modelObj.name}, length=${text.length}):`, text.substring(0, 800));
    if (text.length > 800) {
      console.log(`AI raw response tail (${winner.modelObj.name}):`, text.substring(text.length - 200));
    }

    // Coba parse JSON
    const parsed = tryParseJson(text);
    if (parsed) {
      if (parsed.error) {
        console.log(`AI on ${winner.modelObj.name} reported error:`, parsed.error);
        return null;
      }
      if (parsed.total === undefined || parsed.total === null || parsed.total === '') {
        console.log(`AI on ${winner.modelObj.name} response missing/invalid total field`);
        return null;
      }
      if (typeof parsed.total === 'string') {
        parsed.total = parseFloat(parsed.total.replace(/[^0-9.,]/g, '').replace(/\./g, '').replace(',', '.'));
      }
      if (isNaN(parsed.total) || parsed.total < 0) {
        console.log(`AI on ${winner.modelObj.name} response has invalid total value:`, parsed.total);
        return null;
      }
      return parsed;
    }

    // Fallback regex
    console.log(`JSON parsing failed for ${winner.modelObj.name}, trying regex fallback...`);
    const fallback = tryRegexFallback(text);
    if (fallback) {
      console.log(`Regex fallback succeeded:`, JSON.stringify(fallback));
      return fallback;
    }

    console.log('All processing failed');
    return null;
  } catch (err) {
    console.error('Receipt AI processing error:', err.message);
    return null;
  }
}

function tryParseJson(text) {
  if (!text) return null;
  
  // Coba langsung parse
  try {
    return JSON.parse(text);
  } catch (e) { /* lanjut */ }

  // Cari ```json ... ``` block
  let cleanText = text;
  const jsonBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonBlockMatch) {
    cleanText = jsonBlockMatch[1].trim();
    try {
      return JSON.parse(cleanText);
    } catch (e) { /* lanjut */ }
  }

  // Cari { ... } terluar
  const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    // Coba beberapa variasi sanitasi
    const variations = [
      jsonMatch[0],
      jsonMatch[0].replace(/\\n/g, ' '),
      jsonMatch[0].replace(/[\r\n\t]+/g, ' '),
      jsonMatch[0].replace(/,\s*([}\]])/g, '$1'), // trailing comma
      jsonMatch[0].replace(/(['"])?([a-zA-Z_][a-zA-Z0-9_]*)(['"])?\s*:/g, '"$2":'), // unquoted keys
    ];
    for (const v of variations) {
      try {
        return JSON.parse(v);
      } catch (e) { /* lanjut */ }
    }
  }

  return null;
}

function tryRegexFallback(text) {
  // Ekstrak angka yang mungkin merupakan total (angka terbesar yang cocok pattern harga)
  const amountPatterns = [
    /(?:total|grand total|jumlah|bayar|dibayar|rp|rp\.|rp)\s*[:=]?\s*([0-9.,]+)/gi,
    /([0-9]{1,3}(?:[.,][0-9]{3})*(?:[.,][0-9]{1,2})?)\s*(?:,-|\.-|$)/g,
  ];

  let bestAmount = null;
  let highestMatch = 0;

  for (const pattern of amountPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const numStr = match[1] || match[0];
      const clean = numStr.replace(/\./g, '').replace(',', '.');
      const num = parseFloat(clean);
      if (!isNaN(num) && num > highestMatch && num < 999999999) {
        highestMatch = num;
        bestAmount = num;
      }
    }
  }

  // Ekstrak tanggal
  let date = '';
  const dateMatch = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (dateMatch) {
    date = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
  } else {
    const dateMatch2 = text.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
    if (dateMatch2) {
      let y = dateMatch2[3];
      if (y.length === 2) y = '20' + y;
      date = `${y}-${dateMatch2[2].padStart(2, '0')}-${dateMatch2[1].padStart(2, '0')}`;
    }
  }

  // Ekstrak nama toko (ambil baris pertama yang mengandung kata umum)
  let store = '';
  const storePatterns = [
    /(?:toko|warung|store|shop|market|supermarket|minimarket|cafe|resto|restoran|kedai)\s*[:=]?\s*([^\n,.]+)/i,
    /^([A-Z][A-Z\s&.]+)(?:\n|$)/m,
  ];
  for (const p of storePatterns) {
    const m = text.match(p);
    if (m) { store = m[1].trim(); break; }
  }

  // Ekstrak items (ambil baris yang mengandung nama produk)
  const items = [];
  const lines = text.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 3 && trimmed.length < 100 && !/^\d/.test(trimmed) && !/^(total|grand|jumlah|rp|terima|kembali)/i.test(trimmed)) {
      items.push(trimmed);
    }
    if (items.length >= 5) break;
  }

  if (bestAmount) {
    return {
      store: store || '',
      date: date || new Date().toISOString().split('T')[0],
      items: items.length > 0 ? items : [],
      total: bestAmount,
      category: 'Lainnya (Pengeluaran)',
      type: 'expense',
    };
  }

  return null;
}

module.exports = { initAI, generateResponse, processReceiptImage };
