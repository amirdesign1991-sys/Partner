# راهنمای راه‌اندازی ساده روی GitHub + Cloudflare + BotFather

پروژه اکنون هم‌زمان هم با **Node.js + SQLite** و هم به صورت **بومی روی Cloudflare Workers + D1 + Static Assets** کار می‌کند و هنگام باز شدن در **Telegram Mini App** نیز به‌صورت خودکار تمام‌صفحه می‌شود.

## ۱) ساخت دیتابیس رایگان در Cloudflare (D1)
1. وارد پنل Cloudflare شوید و از منوی **Storage & Databases → D1 SQL Database** یک دیتابیس به نام `partner-db` بسازید.
2. شناسه (`Database ID`) آن را کپی کنید و در فایل `wrangler.jsonc` جایگزین `REPLACE_WITH_YOUR_D1_DATABASE_ID` کنید.
   *(نکته: ساختار جدول‌ها و داده‌های اولیه به‌صورت خودکار در اولین درخواست ساخته می‌شوند؛ همچنین فایل `cloudflare/schema.sql` برای اجرای دستی در کنسول D1 آماده است.)*

## ۲) آپلود در GitHub و اتصال مستقیم به Cloudflare
1. پروژه را در یک مخزن (Repository) در GitHub پوش کنید (فایل‌های دیتابیس لوکال `data/` به‌صورت خودکار در `.gitignore` مسدود شده‌اند).
2. در Cloudflare به بخش **Compute (Workers) → Workers & Pages → Create → Import a repository** بروید و مخزن GitHub را انتخاب کنید:
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
3. در تنظیمات Worker بخش **Variables and Secrets** متغیرهای زیر را اضافه کنید:
   - `SESSION_SECRET`: یک رشته تصادفی حداقل ۳۲ کاراکتری
   - `ADMIN_PASSCODE`: رمز ورود مدیر (مثلاً یک رمز قوی اختصاصی)
   - `ADMIN_ALLOWLIST_IDS`: ایمیل‌های مجاز مدیر (مثلاً `amirdesign1991@gmail.com`)

## ۳) اتصال به ربات و مینی‌اپ تلگرام (BotFather)
1. پس از دیپلوی، آدرس `https://...workers.dev` (یا دامنه اختصاصی شما) فعال می‌شود.
2. در تلگرام به `@BotFather` بروید و با دستور `/newapp` یا تنظیم Menu Button (`/setmenubutton`) همان آدرس HTTPS را به‌عنوان **Web App URL** ثبت کنید.
