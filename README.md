# Santex-Express

Santex Express uchun POS, omborxona, CRM va xodimlar boshqaruv tizimi (ERP). PWA, ma'lumotlar Supabase bulutida saqlanadi.

## Yangi arxitektura (2-bosqich): internetsiz ishlash + kuchliroq himoya

Bu versiya oldingi (`app_data` + Supabase Auth) arxitekturadan butunlay boshqa, ancha ilg'or tizimga o'tdi:

- **Internetsiz sotish** — internet o'chib qolsa ham POS ishlayveradi (qurilmaning o'zida, IndexedDB'da saqlanadi), internet qaytganda navbatdagi sotuvlar o'zi yuboriladi.
- **Server darajasida himoya** — kassir tannarxni endi hech qachon, hatto to'g'ridan-to'g'ri so'rov yuborsa ham, ko'ra olmaydi (bu avval faqat interfeysda yashiringan edi).
- **CDN'siz** — shriftlar, Excel yozish va boshqa narsalar saytning o'zida, faqat shtrix-kod kamera-skaner uchun bitta tashqi kutubxona (`html5-qrcode`) ishlatiladi.
- Autentifikatsiya endi Supabase Auth orqali emas, dasturning o'z tizimi (`santex_users`/`santex_sessions`, parollar bcrypt bilan) orqali ishlaydi.

### Birinchi marta o'rnatish (yoki eski ma'lumotdan ko'chirish)

1. **`supabase.sql` faylini** Supabase Dashboard → SQL Editor'da to'liq ishga tushiring. Eski `app_data` jadvaliga tegilmaydi, qayta ishga tushirsa ham ma'lumot o'chmaydi.
2. SQL natijasida **"O'RNATISH KODI: XXXXXXXX"** chiqadi — shu kodni saqlab qo'ying (faqat birinchi sozlashda kerak bo'ladi).
3. Saytni oching — birinchi marta "Sozlash" ekrani chiqadi: o'sha kodni, do'kon nomini, o'z ismi/login/parolingizni kiriting.
4. Agar eski ma'lumot (`app_data`) topilsa, **"Eski saytdagi ma'lumotlarni ko'chirib olish"** katagi avtomatik belgilanadi — shuni yoqib qoldiring, barcha mahsulot/mijoz/sotuv tarixi yangi tizimga o'tadi.
5. Shundan keyin xodimlarni **Sozlamalar → Xodimlar**dan qo'shasiz (eski Supabase Auth login/parollari bu yerga ko'chmaydi — har biriga yangi login/parol beriladi).

Rollar avvalgidek: **Admin** — hammasi. **Kassir** — Boshqaruv paneli (ko'rish), Sotish (POS), Omborxona (ko'rish), Mijozlar (qo'shish + to'lov qabul qilish). Endi bu cheklov serverning o'zida ham (Postgres funksiyalarida) majburlanadi, faqat interfeysda emas.

### Parol esdan chiqsa

Supabase Dashboard'dagi "Authentication → Users" endi ishlatilmaydi. Admin akkaunt orqali **Sozlamalar → Xodimlar**dan parolni almashtiring. Agar birorta ham admin hisobiga kira olmay qolsangiz, SQL Editor'da:

```sql
update public.santex_users set hash = crypt('yangi_parol', gen_salt('bf',10)) where login = 'login_nomi';
```

### Eski fayllar

`supabase-security-setup.sql` — eski (Supabase Auth asosidagi) arxitekturaning sozlash fayli, endi ishlatilmaydi, faqat tarix uchun saqlanmoqda.
