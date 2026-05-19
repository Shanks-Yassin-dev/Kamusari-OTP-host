const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore
} = require("@whiskeysockets/baileys");
const express = require('express');
const pino = require("pino");

// ========== إعدادات السيرفر ==========
const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.json());

// ========== إعدادات البوت ==========
const BOT_NUMBER = "212656031679";  // رقمك الشخصي الذي سيرسل الأكواد
const SESSION_NAME = "kamusari_session";
const USE_PAIRING_CODE = true;

// ========== تخزين أكواد التحقق ==========
const otpStore = new Map();
const OTP_VALIDITY_MINUTES = 30;

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();
const isOtpValid = (phoneNumber, code) => {
    const record = otpStore.get(phoneNumber);
    if (!record) return false;
    if (Date.now() > record.expiresAt) {
        otpStore.delete(phoneNumber);
        return false;
    }
    return record.code === code;
};

// ========== تشغيل بوت WhatsApp ==========
let sock;
let isConnected = false;

async function startBot() {
    try {
        const { state, saveCreds } = await useMultiFileAuthState(`./${SESSION_NAME}`);
        const { version } = await fetchLatestBaileysVersion();

        sock = makeWASocket({
            version,
            logger: pino({ level: 'silent' }),  // صامت لتجنب الإزعاج
            printQRInTerminal: !USE_PAIRING_CODE,
            browser: ["Ubuntu", "Chrome", "20.0.04"],  // 🔴 هذا هو السر الذي يعمل في الكود الذي أرسلته
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" })),
            },
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect } = update;
            if (connection === 'close') {
                const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
                if (shouldReconnect) {
                    console.log('🔄 إعادة الاتصال...');
                    startBot();
                } else {
                    console.log('🚪 تم تسجيل الخروج. احذف مجلد الجلسة وأعد التشغيل.');
                    isConnected = false;
                }
            } else if (connection === 'open') {
                isConnected = true;
                console.log(`✅ تم ربط الرقم ${BOT_NUMBER} بنجاح! السيرفر جاهز لإرسال الأكواد.`);
            }
        });

        // طلب pairing code بعد 3 ثوانٍ (كما في الكود الناجح)
        if (USE_PAIRING_CODE && !sock.authState.creds.registered) {
            setTimeout(async () => {
                try {
                    let code = await sock.requestPairingCode(BOT_NUMBER);
                    code = code?.match(/.{1,4}/g)?.join("-") || code;
                    console.log('\n' + '='.repeat(30));
                    console.log(`\x1b[42m\x1b[30m رمز الاقتران الخاص بك: \x1b[0m \x1b[1m${code}\x1b[0m`);
                    console.log('='.repeat(30) + '\n');
                    console.log(`🔹 افتح واتساب في هاتفك ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز عبر الرمز`);
                    console.log(`🔹 وأدخل هذا الرمز: ${code}\n`);
                } catch (error) {
                    console.error('❌ فشل في طلب كود الربط:', error);
                }
            }, 3000);
        }

    } catch (err) {
        console.error('⚠️ فشل بدء البوت:', err);
        setTimeout(startBot, 5000);
    }
}

startBot();

// ========== نقاط API ==========

app.post('/send-otp', async (req, res) => {
    const { number } = req.body;
    if (!number) {
        return res.status(400).json({ success: false, message: 'الرجاء إرسال الرقم (number) بصيغة دولية بدون +' });
    }
    if (!sock || !isConnected) {
        return res.status(503).json({ success: false, message: 'الخادم غير متصل بـ WhatsApp. حاول لاحقًا.' });
    }

    const otpCode = generateOtp();
    const expiresAt = Date.now() + OTP_VALIDITY_MINUTES * 60 * 1000;
    otpStore.set(number, { code: otpCode, expiresAt });

    const messageText = `*✉️ Your verification code is ${otpCode} 🔒. For your security, do not share this code 🌹*\n> Ⓚ︎Ⓐ︎Ⓜ︎Ⓤ︎Ⓢ︎Ⓐ︎ⓇⒾ︎`;

    try {
        const whatsappId = number.includes('@s.whatsapp.net') ? number : `${number}@s.whatsapp.net`;
        await sock.sendMessage(whatsappId, { text: messageText });
        console.log(`📨 تم إرسال الكود ${otpCode} إلى ${number}`);
        res.json({ success: true, message: 'تم إرسال رمز التحقق', expiryMinutes: OTP_VALIDITY_MINUTES });
    } catch (error) {
        console.error('❌ فشل الإرسال:', error);
        res.status(500).json({ success: false, message: 'فشل إرسال الرمز. تأكد من أن الرقم صحيح وأن السيرفر متصل.' });
    }
});

app.post('/verify-otp', (req, res) => {
    const { number, code } = req.body;
    if (!number || !code) {
        return res.status(400).json({ success: false, message: 'أرسل number و code' });
    }
    if (isOtpValid(number, code)) {
        otpStore.delete(number);
        res.json({ success: true, message: 'تم التحقق بنجاح' });
    } else {
        res.status(401).json({ success: false, message: 'رمز غير صحيح أو منتهي الصلاحية' });
    }
});

app.get('/status', (req, res) => {
    res.json({ status: 'running', whatsappConnected: isConnected, activeOtps: otpStore.size });
});

app.listen(PORT, () => {
    console.log(`🚀 خادم API يعمل على المنفذ ${PORT}`);
    console.log(`📍 عنوان السيرفر المحلي: http://localhost:${PORT}`);
    console.log(`📌 نقاط النهاية:`);
    console.log(`   POST /send-otp   -> { "number": "212612345678" }`);
    console.log(`   POST /verify-otp -> { "number": "...", "code": "123456" }`);
    console.log(`   GET  /status`);
});