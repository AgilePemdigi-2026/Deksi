# Penjelasan ekonomi Indonesia — fase kedua, 26 Desember 2026

Prasyarat dipenuhi: enam tombol indikator, tes dan publikasi main sudah terverifikasi pada `cbebcfc3d508b45626b1e4ad192a5437d049b506`. Kerjakan di branch `feat/ai-indonesia-overview` dari commit tersebut. Izin pengguna mencakup implementasi, tes lokal/disposable dan direct push main setelah selesai. Tidak ada izin provider nyata, instalasi, perubahan kuota/model/provider/billing, data produksi atau deploy manual. Rencana optimasi prompt Economic Engine lama tetap ditunda; jangan mengubah ai_engine_pilot.py atau public_engine_ai.py.

## Dua item

1. Susun snapshot gabungan dari seluruh enam indikator dashboard terbaru, pembanding yang qualified, dan metrik Economic Engine PDB yang qualified. Perdagangan yang masih provisional/tidak memenuhi kualifikasi ditandai unavailable, jangan dipakai sebagai fakta narasi. Unknown bukan nol. Gunakan nilai/perhitungan backend, periode masing-masing, sumber dan status keutuhan RAW. Tidak menganggap semua observasi terjadi hari ini, tidak menjumlahkan satuan berbeda, tidak memberi skor/verdict sehat/krisis, sebab faktual, ramalan atau nasihat investasi. Ini gambaran terbatas dari data publik aplikasi, bukan semua aspek ekonomi nasional.
2. Satu tombol di dashboard, terpisah dari filter kategori/tahun: Penjelasan ekonomi Indonesia. Satu klik dapat membaca context lalu mengantrekan SATU penjelasan gabungan. Mount, baca context/status dan buka ulang hasil tidak memanggil model. Render ringkasan, keterkaitan data, potensi dampak, batas kesimpulan, daftar data/periode dan disclaimer. Pertahankan tinjauan ahli terikat digest melalui panel yang sama dan kuota bersama; bukan enam panggilan AI baru.

## Kontrak frontend/backend

- Reuse PublicIndicatorAIRequest/Review, permission dan worker existing. Jenis request baru `indicator_code='overview'`; jangan mendaftarkannya sebagai indikator numerik palsu. Tidak ada angka/nilai agregat buatan, table/model/budget baru, atau formula frontend.
- OverviewBinding persis `{period:string,selectionDigest:string}`. period label backend `Data publik terbaru (periode beragam)`; digest 64 lowercase hex. Digest mengikat semua bagian available/unavailable, data, periode, sumber, perhitungan dan versi metode; jangan masukkan current clock sehingga snapshot yang sama tidak berubah tiap hari.
- GET `/api/public-indicator-ai/overview/` -> `{available:boolean,binding:OverviewBinding,entries:OverviewEntry[],metrics:OverviewMetric[]}`. Tidak generate/reserve. entries selalu enam, urutan kode existing; item persis `{code,name,available,value,unit,period,sourceId,reason}`. Yang unavailable memiliki value null dan reason aman, tidak boleh mengirim nilai unqualified ke model. Tipe value/unit/period/sourceId/reason string|null, code/name string. Semua value numerik string backend. metrics item persis `{id,name,available,value,unit,period,reason}` dengan field nullable serupa; paling sedikit dua GDP share, serta penanda perdagangan provisional yang tidak dipakai sebagai fakta. DTO ini harus dibuat dari snapshot/fakta yang sama dengan inputDigest, bukan paket lain.
- POST endpoint existing `/api/public-indicator-ai/requests/`, exact `{requestKey,indicatorCode:'overview',binding}`. Rebuild server context dan cocokkan selectionDigest; perubahan apa pun sebelum enqueue harus menolak tanpa reservasi. Response dan GET UUID existing masih `{request:DTO}`. DTO overview memakai OverviewBinding, period sama, semua field/status/digest/narrative/expertReview seperti enam kartu.
- Exports backend baru `indicators.indicator_overview`: `overview_context()` untuk DTO GET; `calculate_overview_snapshot(binding)` untuk lifecycle; `OVERVIEW_PROMPT` yang menjelaskan Indonesia lintas aktivitas/harga/APBN/investasi/suku bunga/pekerjaan dengan bahasa awam dan hubungan BERSYARAT. Snapshot berisi facts.current paket gabungan dan facts.comparison null, comparison null; factRefs tepat ['facts.current']. Narasi shape existing summary,meaning,impact,limitations,factRefs, batas 600 tiap teks dan larangan angka/markup/URL tetap utuh.
- public_indicator_ai.calculate_snapshot dispatch overview secara eksplisit; _prompt dispatch prompt baru. create_request, _is_current, worker, validator, hash isi, append-only review tetap dipakai; validasi input tidak dilonggarkan untuk enam kode sebelumnya.
- Admin queue/detail juga memuat overview dengan binding khusus, bukan scalar palsu. current stale/content integrity dan full expert/audit metadata tetap utuh. Frontend mengadopsi union binding dan penampilan konteks berbeda, tanpa merusak marker/keputusan enam indikator.

## Pembagian

Worker backend: indicator_overview.py, public_indicator_ai.py dispatch minimal, public_indicator_ai_views.py handler GET, urls.py route, backend tes overview baru + runner label, backend docs. Dilarang edit frontend atau parent fixture `backend/indicators/tests/indicator_ai_browser_server.py`.
Parent: frontend client/parser/komponen umum/rangkuman/Admin/marker/tests, fixture browser opt-in overview seeding, integrasi, review, receipt dan publikasi. Jangan edit file backend worker selagi aktif.

## Acceptance

- Full/partial/empty data; known zero; periode campuran; perubahan satu data maupun metadata/unavailable->available membatalkan konteks lama; publikasi/reviewer/RAW wajib; nilai client bukan sumber kebenaran.
- GET dan mount tidak mereservasi kuota. Satu POST/worker bersama, cache dan ahli/withdrawal tetap version-bound, terminal unknown tidak diulang. No production mutation, no real provider.
- Pertahankan 215 backend dan 62 frontend/regresi terkait; uji integrated real HTTP/Django/SQLite/RAW dengan transport palsu, termasuk data qualified engine dan pembanding. Build, lint dan responsive/a11y relevan.
- Produksi/hasil model nyata/pemahaman awam bukan dianggap terverifikasi oleh tes sintetis. Jangan klaim seluruh ekonomi Indonesia telah dianalisis secara lengkap.

## Checkpoint kandidat selesai — 26 Desember 2026

225 tes backend isolated SQLite lulus, termasuk empat regresi tambahan hasil review parent: tanggal akhir triwulan yang invalid, minimisasi metadata/URL pada fakta turunan, jenis pengukuran yang unsupported walaupun RAW utuh, dan penolakan konteks sepenuhnya kosong sebelum reservasi kuota. 79 tes frontend/regresi, build, dan lint terarah lulus. Browser: 8 kelompok integrasi rangkuman nasional, 8 kelompok regresi enam kartu, 11 kelompok Admin gabungan. Provider nyata tidak dipanggil; angka/RAW fixture dan riwayat tinjauan dipertahankan; DB/RAW disposable dibersihkan.

Rangkuman penuh menggunakan satu request/completion sintetis; skenario data parsial memakai satu request baru yang memang eksplisit. Perubahan input Economic Engine menolak binding lama, data kosong tidak dapat membentuk request, cache tidak memakai kuota baru, dan penarikan menyembunyikan teks serta badge tanpa menghapus audit. Tes tidak membuktikan kualitas bahasa Gemini nyata, pemahaman pembaca awam, PostgreSQL concurrency, atau deployment produksi.

Verifier bawaan hanya diperiksa dengan detect-only: recipe menawarkan instalasi paket, manage.py dari root yang salah, serta listener semua interface. Recipe itu tidak dijalankan atau diubah untuk mengejar label PASS; bukti aktual berasal dari runner aplikasi terisolasi di atas. Tidak ada migrasi tambahan di fase ini; migrasi 0029 dari fase enam kartu tetap diperlukan pada deployment.
