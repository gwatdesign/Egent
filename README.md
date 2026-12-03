# Egent — ایجنت هوشمند یاسین خودرو

یک ایجنت هوش مصنوعی کامل که روی کامپیوتر خودت اجرا می‌شه و برای سایت **yasinkhodro.com** تنظیم شده.
مثل یک کارمند حرفه‌ای کار رو از اول تا آخر انجام می‌ده: فکر می‌کنه، برنامه می‌ریزه، ابزار استفاده می‌کنه، نتیجه رو چک می‌کنه و آخرش لینک می‌ده.

**بدون هیچ پکیج اضافه** — فقط Node.js لازمه.

## چی کار می‌کنه
| بخش | کارها |
|---|---|
| 🚗 سایت زنده | اضافه / ویرایش / حذف ماشین، آپلود عکس، محو کردن پلاک و لوگو، وبلاگ، تنظیمات، درخواست مشتری‌ها، بک‌آپ و برگرداندن |
| 💻 کد سایت | خواندن و ویرایش سورس، رعایت قانون‌های پروژه (مهاجرت `_fixNNN`، `site.min.html`)، `php -l`، ساخت زیپ آپدیت و نصب روی سایت |
| 🌐 وب | جستجو، خواندن صفحه‌ها (دوبیزل و…)، دانلود عکس و فایل |
| 🖥️ کامپیوتر | خواندن عکس و PDF، اجرای دستور (ffmpeg، python، git…)، ساخت فایل |
| 🧠 هوش | برنامهٔ کار (todo)، حافظهٔ بلندمدت، زیر-ایجنت برای کارهای موازی، خلاصه‌سازی خودکار گفتگوهای طولانی |

هر تغییر روی سایت زنده قبلش یک بک‌آپ در پوشهٔ `backups/` می‌گیره، پس همیشه قابل برگشته.

## تست روی گیت‌هاب — بدون API، بدون نصب
GitHub Codespaces یک کامپیوتر ابری رایگان می‌ده (ماهانه چند ده ساعت). Egent اونجا با یک مدل هوش مصنوعی **محلی** (Ollama) اجرا می‌شه — هیچ کلید API لازم نیست.
1. توی صفحهٔ مخزن: **Code → Codespaces → ⋯ → New with options** → Machine type: **4-core / 16GB** → Create.
2. صبر کن تا نصب تموم بشه (بار اول ۵ تا ۱۰ دقیقه — Ollama و مدل `qwen3:4b` دانلود می‌شن).
3. پنل خودش باز می‌شه؛ اگه نشد: تب **PORTS** پایین صفحه → روی 🌐 کنار پورت **3737** بزن.
> روی Codespaces کارت گرافیک نیست، پس جواب‌ها کند هستن (برای تست کافیه). برای سرعت واقعی روی یک سیستم با کارت گرافیک اجرا کن 👇
> بعد از تست، Codespace رو از github.com/codespaces متوقف کن تا ساعت رایگانت مصرف نشه.

## اجرا روی سیستم قوی — آفلاین، بدون API
1. [Ollama](https://ollama.com/download) رو نصب کن و یک مدل بگیر (هرچی کارت گرافیک قوی‌تر، مدل بزرگ‌تر):
   ```bash
   ollama pull qwen3:32b        # کارت ۲۴ گیگ (RTX 3090/4090) یا مک M با رم ۳۲ گیگ به بالا
   ollama pull qwen3:14b        # کارت ۱۲ تا ۱۶ گیگ
   ollama pull qwen3:8b         # کارت ۸ گیگ
   ```
2. در `.env` بنویس:
   ```
   PROVIDER=openai
   BASE_URL=http://localhost:11434/v1
   API_KEY=ollama
   MODEL=qwen3:32b
   CONTEXT_LIMIT=30000
   ```
   و قبل از اجرای Ollama متغیر `OLLAMA_CONTEXT_LENGTH=32768` رو بذار تا حافظهٔ مدل کافی باشه.
3. `node bin/egent.js web`

## نصب (یک بار)
1. **Node.js** نسخهٔ ۲۲ یا بالاتر رو از [nodejs.org](https://nodejs.org) نصب کن.
2. این مخزن رو دانلود کن (Code → Download ZIP) یا:
   ```bash
   git clone https://github.com/gwatdesign/Egent.git
   cd Egent
   ```
3. تنظیمات رو وارد کن (کلید API، رمز پنل سایت — فقط روی کامپیوتر خودت ذخیره می‌شه):
   ```bash
   node bin/egent.js setup
   ```
4. بررسی کن همه‌چیز وصله:
   ```bash
   node bin/egent.js doctor
   ```

## اجرا
- **پنل وب (پیشنهادی):** `node bin/egent.js web` → خودش مرورگر رو باز می‌کنه: `http://127.0.0.1:3737`
  - مک: روی `start-mac.command` دوبار کلیک کن · ویندوز: `start-windows.bat`
- **ترمینال:** `node bin/egent.js`
- **یک کار سریع:** `node bin/egent.js run "قیمت همهٔ هایلوکس‌ها رو ۱۰۰۰ درهم بیشتر کن"`

اگه می‌خوای همه‌جا فقط بنویسی `egent`: داخل پوشه یک بار بزن `npm link`.

## کدوم مدل؟
| انتخاب | تنظیم در `.env` |
|---|---|
| **Claude (بهترین)** | `PROVIDER=anthropic` · `MODEL=claude-opus-5-5` (یا `claude-sonnet-5-5` ارزون‌تر) |
| OpenRouter (همهٔ مدل‌ها با یک کلید) | `PROVIDER=openai` · `BASE_URL=https://openrouter.ai/api/v1` · `MODEL=anthropic/claude-opus-5-5` |
| OpenAI | `PROVIDER=openai` · `MODEL=gpt-4.1` |
| DeepSeek | `PROVIDER=openai` · `BASE_URL=https://api.deepseek.com/v1` · `MODEL=deepseek-chat` |
| Gemini | `PROVIDER=openai` · `BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai` · `MODEL=gemini-2.5-pro` |
| **آفلاین روی خود سیستم (Ollama)** | `PROVIDER=openai` · `BASE_URL=http://localhost:11434/v1` · `MODEL=qwen3:14b` · `API_KEY=ollama` |

> از ایران برای Claude / OpenAI / Gemini فیلترشکن لازمه. اگه پورت پروکسی داری (v2ray / XHTTP) بذارش در `HTTPS_PROXY=http://127.0.0.1:پورت`؛ یا فیلترشکن رو روی حالت TUN (کل سیستم) بذار.

## سطح اجازه
بالای پنل قابل عوض کردنه:
- 🛡️ **اول بپرس** — قبل از تغییر فایل، اجرای دستور یا تغییر سایت ازت اجازه می‌گیره (پیش‌فرض)
- ✏️ **فایل‌ها آزاد** — فایل‌ها رو خودش عوض می‌کنه، برای دستور و سایت می‌پرسه
- ⚡ **همه‌چیز خودکار** — بدون پرسیدن (با احتیاط)

## فایل‌ها
```
bin/egent.js            دستورها (web / run / setup / doctor / چت ترمینال)
src/agent.js            مغز ایجنت: حلقهٔ فکر ↔ ابزار، اجازه‌ها، حافظه، زیر-ایجنت، خلاصه‌سازی
src/prompt.js           دستورالعمل اصلی ایجنت
src/providers/          اتصال به Claude و همهٔ APIهای سازگار با OpenAI
src/tools/              ابزارها: files, shell, web, site (سایت زنده), project (زیپ آپدیت)
src/server.js + ui/     پنل وب فارسی
profiles/yasin-khodro.md  دانستنی‌های کسب‌وکار و قانون‌های سایت ← هر وقت قانون جدیدی داشتی اینجا اضافه کن
memory/MEMORY.md        حافظهٔ ایجنت (خودش می‌نویسه، روی گیت‌هاب نمی‌ره)
```
`.env`، `sessions/`، `backups/`، `workspace/` و حافظه هیچ‌وقت روی گیت‌هاب آپلود نمی‌شن.

## تست
```bash
npm test
```
