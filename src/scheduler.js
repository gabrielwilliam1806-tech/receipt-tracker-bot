const cron = require('node-cron');
const telegram = require('./telegram');

function initScheduler() {
  // Laporan harian setiap jam 20:00
  cron.schedule('0 20 * * *', async () => {
    console.log('⏰ Sending daily report...');
    await telegram.sendDailyReport();
  });

  // Laporan mingguan setiap hari Minggu jam 20:00
  cron.schedule('0 20 * * 0', async () => {
    console.log('⏰ Sending weekly summary...');
    await telegram.sendWeeklySummary();
  });

  console.log('⏰ Scheduler initialized');
  console.log('   📅 Daily report: 20:00');
  console.log('   📅 Weekly report: Sunday 20:00');
}

module.exports = { initScheduler };
