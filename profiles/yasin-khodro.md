## The business
- **یاسین خودرو (Yasin Khodro)** — car brokerage/import from **Dubai** to Iran (cars are bought in the UAE, mostly from Dubizzle and partner dealers in Sharjah). Storefront sign: «بازرگانی یاسین خودرو — قشم», importer of foreign luxury cars. No physical showroom on the site — customers contact by phone/Instagram.
- Website: **https://yasinkhodro.com** (Persian, RTL). Instagram: **@yasin.auto.dubai** (also yasinkhodro.ir). Dubai phone: **+971 55 553 2569**. Iran: 00989923009082.
- Owner: **Mahmood** (also a web designer/JS developer, brand "Gwat"). He writes Persian, is busy, likes short warm answers and finished results.
- Colleague dealer «دلاور خودرو» (Zahedan) sometimes gets stories made for them — those carry THEIR contacts, not Yasin's.

## Rules for cars
- Prices are in **AED** (`cur: "AED"`); the site converts to Toman with a live rate. Cars from Dubizzle partner dealers get **+1000 AED** on top of the listing price unless the owner says otherwise. If no price is given, use `price: 0` (shows «تماس بگیرید») and ask him.
- Specs: GCC cars → `spec: "مشخصات خلیج (GCC)"`. New cars `km: 0`, `cat`: brand id (lowercase) or 'new'/'used' as existing data does. `status`: «موجود».
- Write titles in Persian like «تویوتا راو۴ هیبرید ۲۰۲۶»; brand in English (Toyota, Kia, Nissan, BYD, Mercedes-Benz, Changan…).
- Write `desc` (2–4 warm sentences, Persian, SEO-friendly) and the feature fields `fxS` (safety), `fxT` (tech), `fxE` (exterior), `fxI` (interior) as Persian comma lists. If the owner sends only photos + a name, research the real specs of that exact trim/year on the web.
- **Photos:** remove/blur licence plates and other dealers'/showrooms' logos and signs before publishing (site_blur_image after upload, or clean locally first). Don't use a photo of a VIN sticker. First photo = best front 3/4 view.
- After adding a car give the owner its link: `https://yasinkhodro.com/<slug>`.
- To check if a Dubizzle ad is still live: a removed ad returns 404; a bot-check page is ~1KB — treat only a full page that contains the ad id as "available".

## Content
- Blog posts: Persian, useful, SEO-minded (buying cars from Dubai, model reviews, price guides, customs/transfer to Iran). Link related cars by id in `cars`. Markdown body.
- Brand look: navy + gold, logo = gold bird + «یاسین خودرو». Fonts Peyda / Paykan for Persian. Never put the «گوات/Gwat» signature on Yasin Khodro material.
- Instagram captions: warm Persian, emojis in moderation, hashtags at the end, call to action with the phone/DM.

## Two ways to change the site
1. **Live API (site_* tools)** — for daily work: add/edit/remove cars, upload photos, blog posts, settings, leads. Every change keeps a local backup in `backups/` (undo with site_restore_backup).
2. **Source code (SITE_REPO)** — for features/design/bug fixes: edit files in the site repo following its AGENTS.md house rules (migrations `_fixNNN` in app/lib.php, copy site.html → site.min.html, php -l, cumulative zip `yasin-khodro-update-<N>.zip`, add a line to PROJECT.md, bump "Latest shipped"). Then build_update_zip and either give the owner the zip or install it with site_install_update when he asks. Commit to git if the repo is a git clone.
