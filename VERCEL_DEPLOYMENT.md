# دليل النشر على Vercel — DZ POS PRO v4.6

المشروع جاهز للنشر كتطبيق **Vercel Serverless متكامل** (الواجهة + الـAPI على نفس
النطاق) بدون أي خادم خارجي أو Railway.

## 1) الخطوات

1. ارفع المشروع إلى مستودع GitHub.
2. في Vercel: **Add New → Project** → اختر المستودع → **Deploy** (الإعدادات في
   `vercel.json` جاهزة: `api/index.js` كدالة سيرفرلِس + `frontend/**` كملفات ثابتة).
3. أضف متغيرات البيئة (الخطوة 2) **قبل** أول نشر ناجح، ثم أعد النشر.
4. فعّل التحليلات: **Project → Analytics → Enable** (Web Analytics)، ثم من نفس
   الصفحة **Speed Insights → Enable**. الوسوم مدمجة مسبقاً في الصفحات وتبدأ
   بجمع البيانات فوراً بعد التفعيل.

## 2) متغيرات البيئة (Project → Settings → Environment Variables)

| المتغير | إلزامي | القيمة |
|---|---|---|
| `MONGO_URI` | ✅ | رابط MongoDB Atlas (نسخة مجانية كافية: M0). يجب أن يكون Atlas أو أي MongoDB متاح للإنترنت — لا يمكن استخدام MongoDB محلي. |
| `JWT_SECRET` | ✅ | سلسلة عشوائية طويلة (نفس قيمة الخادم القديم إن أردت بقاء الجلسات). |
| `JWT_EXPIRE` | ➖ | مدة التوكن (افتراضي المشروع). |
| `CORS_ORIGINS` | ➖ | غير ضروري على Vercel (نفس الأصل)؛ اذكره فقط لو فتحت الواجهة من نطاق آخر مفصول. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | ➖ | لتشغيل ميزات الذكاء الاصطناعي (OCR الفواتير، الملخصات، التحليلات). |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | ➖ | لإشعارات Web Push (انقلها من الخادم القديم كي تبقى الاشتراكات صالحة). |
| `BACKUP_CRON` / `BACKUP_KEEP` / `BACKUP_DIR` | ➖ | تهيئة النسخ الاحتياطي (انظر الملاحظات). |
| `LOG_LEVEL` | ➖ | `info` الافتراضي. |
| `PORT` | ❌ | يتجاهله Vercel تلقائياً. |

قاعدة البيانات: انقل نفس `MONGO_URI` المستخدم سابقاً (البيانات كاملة تبقى كما
هي) — أو أنشئ قاعدة Atlas جديدة وشغّل `npm run seed` محلياً بضبط `MONGO_URI`
عليها لتهيئة حساب البداية.

## 3) ما يعمل مباشرة على Vercel

- كل الـAPI (`/api/*`)، الواجهة كاملة، تسجيل الدخول، المبيعات، المنتجات مع
  صورها (GridFS)، الباركود، التقارير، الذكاء الاصطناعي، Web Push، الاشتراكات،
  النسخ الاحتياطي اليدوي (إنشاء + تنزيل فوري)، PageSpeed/Analytics بعد التفعيل.
- الاتصال بالواجهة نفس-الأصل: لا CORS، لا روابط مكتوبة مسبقاً — `config.js`
  يختار نفس الأصل تلقائياً ويتحول للتجاوز اليدوي عند الحاجة.

## 4) فروق سيرفرلِس معروفة (مقابَلة بالتصميم)

| الميزة | محلياً / standalone | على Vercel |
|---|---|---|
| Socket.io (إشعارات لحظية) | ✅ يعمل | ❌ لا جلسات دائمة — الإشعارات عبر مركز الإشعارات + Web Push |
| node-cron (نسخ أسبوعي، تنبيهات ذكية كل ساعة) | ✅ يعمل | ❌ استخدم **Vercel Cron**: أضف في `vercel.json` مفتاح `"crons"` يستدعي نقطة API موجودة بمصادقة، أو مشغلاً خارجياً (cron-job.org) ينفّذ `POST /api/backups` بتوكن مدير. |
| ملفات النسخ الاحتياطي | محفوظة في مجلد `backups/` | مؤقتة في `/tmp` لكل طلب — نزّل النسخة فور إنشائها، أو اضبط `BACKUP_UPLOAD_URL` لرفعها خارجياً |
| صور المنتجات | قرص `/uploads` | MongoDB GridFS (نفس الروابط `/uploads/<name>`) |
| ملفات logs | `logs/*.log` | console فقط (Stream Logs في لوحة Vercel) |
| المدة القصوى للدالة | — | مضبوطة 60 ثانية في `vercel.json` (Hobby) — ارفعها من إعدادات المشروع على Pro إن لزم |

## 5) التشغيل المحلي بعد الترحيل (بلا تغيير)

```bash
npm install
npm run dev        # أو ./start.sh — server.js يعمل standalone: منفذ + Socket.io + crons
```

الوضع السيرفرلِس يتفعل تلقائياً على Vercel (بيئة `VERCEL`)؛ لا حاجة لأي إعداد.

## 6) استكشاف أخطاء الاتصال بقاعدة البيانات (v4.6.1)

من v4.6.1 طبقة الاتصال تتحمل واقع السيرفرلِس: تنتظر الاستعلامات الاتصال البارد
(حتى 25 ثانية بدل فشل بعد ثانيتين)، وتُعاد محاولة الاتصال عند كل طلب إذا فشل
أو انقطع. لكن إن ظل `MONGO_URI` نفسه غير قابل للوصول فلن يعمل شيء — افحص بالترتيب:

| العَرَض في Vercel → Runtime Logs | السبب | الحل |
|---|---|---|
| `MongoDB connected: ...` ثم يعمل الدخول | — | كل شيء سليم |
| `Failed to connect to MongoDB: ... Server selection timed out ...` | Atlas يحجب خوادم Vercel (عناوين IP متغيرة) | **Atlas → Network Access → Add IP Address → `0.0.0.0/0` (Allow access from anywhere)** — إلزامي على الخطة المجانية |
| `Failed to connect ... Authentication failed` | كلمة المرور أو اسم المستخدم خطأ | صحّح الرابط؛ **إن كانت كلمة المرور فيها رموز خاصة (`@ # % &`) صِفّرها URL** (`@` → `%40`) |
| `Failed to connect ... querySrv ETIMEOUT / ENOTFOUND` | الرابط لا يشير لـAtlas خارجي | استخدم رابط **Atlas** أو MongoDB سحابي متاح للإنترنت — رابط `railway.internal` أو أي عنوان داخلي لن يعمل أبداً من Vercel |
| `MONGO_URI is not set` | المتغير غير مضاف | Project → Settings → Environment Variables → أضفه → **Redeploy** (النشر لا يلتقط متغيراً جديداً تلقائياً) |

بعد أي تعديل على متغيرات البيئة: **Deployments → آخر نشر → ⋯ → Redeploy**.

اختبار سريع لصحة الرابط من جهازك قبل النشر:
```bash
node -e "require('mongoose').connect(process.env.MONGO_URI).then(()=>{console.log('OK');process.exit(0)}).catch(e=>{console.log('FAIL',e.message);process.exit(1)})"
```

ضبط اختياري: `MONGO_SERVER_SELECTION_MS` (افتراضي 10000 على Vercel) لمهلة
انتظار اختيار الخادم.

