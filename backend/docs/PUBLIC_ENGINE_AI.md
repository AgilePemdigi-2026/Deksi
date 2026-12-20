# Penjelasan Economic Engine melalui Gemini

## Alur yang tersedia

Dashboard publik menampilkan **Lihat penjelasan AI** di bagian Struktur ekonomi. Halaman yang dibuka atau dimuat ulang tidak mengirim permintaan generasi. Klik melakukan POST ber-CSRF untuk mengajukan versi data saat ini. Pengunjung lain dengan konteks yang sama mendapat identitas permintaan tersimpan yang sama, bukan panggilan Gemini baru. Narasi tersimpan berstatus `ready` dan snapshot yang masih cocok langsung tampil dengan disclaimer belum ditinjau ahli; approval Admin bukan prasyarat publikasi. `approved` lama tetap dapat tampil tetapi bukan bukti review ahli tanpa metadata ahli yang valid.

Worker terpisah `public-engine-ai-worker` mengklaim antrean secara atomik. Ia menggunakan host Gemini tetap, model yang dikonfigurasi operator dan `GEMINI_API_KEY` hanya di environment worker. Tidak ada key pada frontend, bundle JavaScript, request browser ke Google atau repository. Worker tidak memegang transaksi database saat HTTP. Request running yang terputus ditandai unknown setelah tiga menit; tidak ada retry inference otomatis atau fallback model.

Hanya metrik backend yang memenuhi syarat dikirim. PMTB saja dapat dijelaskan ketika konsumsi rumah tangga belum tersedia; nilai yang hilang bukan nol. Paket memuat periode, formula, hasil, sumber dan batasannya. Validator membatasi struktur serta teks. Ini bukan bukti kebenaran semantik atau pengganti review.

Antrean review berisi hasil `ready` dan `approved` yang masih current di **Admin → Peninjauan Analisis** (`/admin/analisis`). URL lama `/admin/public-engine-ai` membuka halaman yang sama; tidak ada menu review AI kedua. Bagian Economic Engine memerlukan sesi staff aktif dan permission `indicators.review_publicengineairequest` (atau superuser yang sah). Tidak ada penambahan hak otomatis. Admin mencatat tinjauan ekonom yang sudah dilakukan, bukan menjadi approval prerequisite publik. Approval baru menyimpan nama ekonom, tanggal tinjauan dan konfirmasi eksplisit; identitas Admin pencatat tetap terpisah. Detail teknis dan JSON asli tetap dapat dibuka. Publik memperoleh narasi dan metadata ahli yang valid, bukan catatan internal. Simulasi reviewer dalam tes bukan keputusan manusia pada produksi.

Panel **Narasi AI — draft dan review** untuk penjelasan PDB tetap tersedia pada halaman ini dengan izin dan lifecycle lamanya. Riwayat, keputusan dan pembuatan revisi tidak dihapus. Persetujuan draft PDB tetap **belum tampil publik**; lifecycle ini berbeda dari pencatatan tinjauan ahli Economic Engine. Kandidat angka tetap ditinjau di Kelola Sumber; persetujuan narasi tidak menerbitkan angka.

Keputusan Economic Engine diperiksa kembali melalui GET Admin per ID: ID, digest konten/hasil dan audit keputusan harus cocok sebelum UI menyatakan tersimpan. Respons POST hilang, timeout, 5xx, atau konflik 409 bukan bukti gagal ataupun sukses. Selama hasil belum pasti, UI mempertahankan penanda identitas minimum dalam sessionStorage dan menyediakan **Periksa keputusan lagi** (hanya GET), termasuk setelah reload pada tab yang sama. Ketiadaan item di antrean atau GET yang masih ready tidak membuka pengiriman ulang otomatis. Keputusan historis tetap terbaca saat data terkini berubah; itu bukan bukti narasi sedang tampil publik. Penanda ini tidak menyimpan narasi, catatan reviewer atau secret, dan bukan kunci lintas tab/perangkat. Jika penyimpanan sesi tidak dapat dipastikan, pengiriman diblokir sebelum POST. Pemulihan keputusan review tidak membuat generasi baru, mereset kuota, atau menghapus riwayat.

Pembacaan publik mengecek snapshot sumber terkini lagi dan mengembalikan identitas tiap metrik. Untuk hasil `ready`/`approved` current, response berisi `contentDigest` dan narasi; `expertReview` null sebelum metadata ahli valid tercatat. Expert review terikat ke content/result digest dan nama/tanggal yang disimpan. Frontend menolak konten dengan periode/input/result yang tidak cocok. Ketika data berubah, narasi lama tidak dipasangkan pada hasil baru. Status gagal, rejected, unknown dan stale ditampilkan tanpa mengarang penjelasan. Tidak ada regenerasi otomatis untuk request gagal/unknown; rekonsiliasi operator memerlukan keputusan terpisah, jangan menghapus riwayat untuk memaksa retry.

## Aktivasi di Coolify

Key telah dimasukkan pengguna di Coolify, tetapi penyimpanannya bukan bukti validitas key atau keberhasilan koneksi ke Gemini. Compose meneruskan key hanya ke worker. Tambahkan tiga environment variable runtime berikut ketika siap mengaktifkan:

| Name | Value awal |
|---|---|
| `DEKSI_PUBLIC_ENGINE_AI_ENABLED` | `true` |
| `DEKSI_ENGINE_AI_DAILY_LIMIT` | `1` |
| `DEKSI_PUBLIC_ENGINE_AI_MODEL` | `gemini-3.5-flash-lite` |

Defaults tetap **false / 0 / kosong** agar deploy tanpa konfigurasi tidak mengirim inference. Tidak perlu menyalin key ke `VITE_...`, Compose literal, Git, log atau chat. Gunakan nilai key yang sudah disimpan sebagai `GEMINI_API_KEY`. Runtime dan buildtime adalah pengaturan yang berbeda; key tidak dibutuhkan saat build.

Pengguna mengonfirmasi project Gemini free tier tanpa billing aktif. Model tersebut tercantum di dokumentasi resmi Google saat diperiksa pada 26 November 2026: [model](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) dan [pilihan model](https://ai.google.dev/gemini-api/docs/choosing-a-model). Ini bukan inspeksi billing project atau jaminan kuota akun. Jangan aktifkan billing, model/fallback berbayar, tool grounding atau retry untuk mengatasi limit. Ketersediaan aktual tetap harus dibuktikan oleh respons akun.

Limit adalah jumlah **pengajuan baru per hari** (timezone aplikasi), direservasi dengan transaksi dan pembaruan bersyarat lintas worker; dibatasi maksimal 100 oleh kode, defaults 0. Reuse konteks tidak menambah hitungan. Ini bukan pembatas tagihan moneter atau jaminan jumlah dispatch pada satu tanggal jika antrean hari sebelumnya baru diproses kemudian. Awali 1; jangan menaikkan limit tanpa izin pengguna. Request tanpa hasil juga dapat menghabiskan satu reservasi, secara konservatif.

Sesudah kode/variabel siap, deploy menggunakan alur Coolify tim. Startup backend yang sudah ada menjalankan `migrate`; migrasi `0027_public_engine_ai` sebelumnya menambah tiga tabel, sementara `0028_public_engine_ai_expert_review` mengubah riwayat audit menjadi append-only dan menambah metadata ekonom tanpa menghapus audit lama. Ini bukan bukti upgrade produksi aman. User melanjutkan setelah risiko auto-deploy/migrasi dan backup belum terverifikasi disampaikan; hal itu bukan bukti backup tersedia atau deploy sukses. Periksa backup dan rollback operasional sebelum migrasi bila kebijakan tim mensyaratkan. Agent tidak menjalankan migrasi pada database produksi secara langsung.

Setelah deployment, periksa health/log backend dan worker tanpa menampilkan nilai environment; gunakan tombol publik hanya untuk satu percobaan yang diizinkan, lalu review di Admin. Jika disabled/limit/model/key belum siap, jangan menyebut inference berhasil. Jika 403 di Admin, periksa izin akun, jangan melemahkan proteksi. Jika status unknown, jangan mengulang dengan identitas baru.

## Percobaan baru setelah request gagal

Request gagal tetap disimpan. Klik biasa memakai percobaan terbaru untuk konteks yang sama; tidak ada retry provider otomatis. Field `attempt` membedakan pengajuan baru yang secara eksplisit diizinkan operator, bukan mengubah UUID atau status request lama. Request lama hasil upgrade mendapat `attempt=1`.

Di direktori backend, `python manage.py retry_public_engine_ai --request-id <ID>` hanya memeriksa dan membaca request, tanpa reservasi kuota atau panggilan provider. Preview bukan jaminan kuota masih tersedia saat konfirmasi.

**Jangan menambahkan `--confirm` tanpa izin satu inferensi baru.** Dengan flag persis itu, command membuat satu request baru dan mereservasi kuota harian existing. Worker aktif dapat segera memprosesnya; `providerCalledByCommand=false` tidak berarti worker tidak mengirim permintaan. UUID baru dicetak untuk readback. Setelah ada percobaan baru, konfirmasi ulang ID lama ditolak, bukan membuat percobaan tambahan. Muat ulang halaman publik agar klik baru dapat mengambil identitas percobaan terbaru; GET dengan UUID lama tetap mengembalikan riwayat lama.

Hanya kegagalan yang diketahui (`stale_input`, `provider_error`, `invalid_output` beserta subalasan allowlist, atau `unconfigured`) yang memenuhi syarat. `unknown`, request aktif, data/prompt yang berubah, kuota habis, atau percobaan yang sudah digantikan ditolak. Gangguan 503 tidak diperbaiki oleh mekanisme ini; keberhasilan Gemini tetap memerlukan uji nyata yang diizinkan. Tidak ada penggantian model, refund kuota, reset marker dispatch, atau penghapusan riwayat.

Migrasi `0028` juga memperluas unique constraint ke `(period_end, input_digest, attempt)`. **Jangan rollback otomatis ke `0027` setelah ada beberapa percobaan atau review untuk request yang sama:** constraint lama tidak dapat mewakili riwayat tersebut. Rencana backup/rollback produksi harus disepakati operator; jangan menghapus audit agar downgrade terlihat berhasil.

## Endpoint

- POST `/api/public-engine-ai/requests/`: `requestKey` UUID dan `quarter` tanggal akhir triwulan. Ber-CSRF; hanya enqueue atau reuse. Respons metadata dapat memakai UUID bersama yang berbeda dari UUID pengunjung.
- GET `/api/public-engine-ai/requests/<uuid>/`: status; narasi `ready` atau `approved`, `contentDigest`, serta `metricsBinding` tersedia bila snapshot cocok. `expertReview` null atau metadata ahli valid terikat digest.
- GET `/api/admin/public-engine-ai/`: hasil `ready`/`approved` current untuk reviewer berizin, bersama status dan metadata ahli (null jika belum valid).
- GET `/api/admin/public-engine-ai/<id>/`: pemeriksaan exact request, digest konten/hasil, status, kesesuaian data terkini, dan audit keputusan bila ada; permission sama dengan review, `no-store`. Tidak menjalankan provider atau menulis keputusan.
- POST `/api/admin/public-engine-ai/<id>/review/`: `{contentDigest, decision, notes, expertReview}`. Approval wajib `expertReview: {expertName, reviewedOn, confirmed: true}`; rejection/withdrawal wajib `expertReview: null`. Sesi/permission/CSRF dan digest diperiksa. Approval terhadap `approved` historis tanpa metadata ahli valid dapat dicatat sekali; approval ulang setelah ahli valid konflik. Withdrawal tetap append-only.

## Pemeriksaan awal — bukti historis sebelum penyatuan halaman

- Backend: 176 tes SQLite hermetik lulus; termasuk satu jalur POST → worker dengan transport Gemini palsu → draft tersembunyi → review simulasi → GET publik, dengan hanya PMTB tersedia. Tidak ada panggilan provider nyata.
- Frontend: 10 tes client publik/review, 19 tes Economic Engine dan 100 regresi Sprint 1 lulus pada pemeriksaan terkait; angka tersebut bukan seluruh suite repository.
- Browser: enam skenario menggunakan Chrome disposable dan komponen React yang sebenarnya, dengan API **sintetis**: tidak ada request saat mount; klik enqueue; reuse UUID bersama; draft tersembunyi; approved teks escaped; mismatch identitas ditolak. Ini bukan browser-ke-Django atau pembuktian produksi.
- TypeScript dan production build lulus. Warning bundle >500 kB tetap ada; lint terarah memiliki warning set-state-in-effect pada halaman Admin yang baru, bukan dianggap nol warning.
- Uji upgrade SQLite memori 0026 → 0027, schema drift dan apply ulang lulus; tabel lama serta satu sentinel auth sintetis tidak berubah. Tidak membuktikan upgrade/konkurensi PostgreSQL produksi atau backup nyata.

Perintah dari root, interpreter/dependency existing:

```text
<backend-python> -B backend/indicators/tests/run_engine_ai_tests.py --scratch <absolute-existing-scratch>
```

Dari `frontend`: `npm run test:public-engine-ai`, `npm run test:economic-engine`, `npm run test:sprint-1`, dan `npm run build`. Browser memerlukan Chrome existing dan `HERMES_TEST_SCRATCH` absolut: `node tests/public-engine-ai.browser.mjs`. Tidak ada install dependency di fase ini.

Push kode, status CI, deploy, respons Gemini nyata dan review manusia adalah bukti terpisah. Jangan mengklaim seluruhnya selesai berdasarkan tes di atas.

## Pemeriksaan penyatuan halaman — 2 Desember 2026

- Backend: runner Economic Engine AI lulus **178 tes**, termasuk GET keputusan exact, izin, record tidak ada, metode tidak diizinkan dan keputusan historis saat kalkulasi terkini tidak tersedia. Runner narasi PDB lulus **123 tes**. Kedua suite memakai SQLite disposable; cakupannya dapat saling tumpang tindih dan tidak dijumlahkan sebagai tes unik.
- Frontend: **18 tes** client/penanda review Economic Engine AI, **7 tes** client narasi PDB, **19 tes** Economic Engine dan **100 tes** regresi Sprint 1 lulus. Deadline mencakup CSRF, pengiriman dan konsumsi body; timeout sebelum CSRF selesai tidak mengirim POST terlambat.
- Chrome terisolasi: **10 kelompok pemeriksaan** halaman gabungan dengan API sintetis lulus, memakai input pointer browser. Mencakup dua URL/satu menu, dua workflow, metrik parsial, metadata rilis yang hilang, teks escaped, lebar 390/720/1280 tanpa overflow horizontal, approve/reject/revisi, izin independen, respons hilang dan pemulihan setelah reload, keputusan berbeda, 403 serta kegagalan penyimpanan. Jumlah POST diperiksa agar pemulihan tidak diam-diam mengirim ulang. Tidak ada request kandidat angka atau jaringan di luar origin tes.
- Browser publik: **6 kelompok pemeriksaan** API sintetis lulus; publikasi draft tetap dilindungi identitas metrik. Provider nyata tidak dipanggil.
- Integrasi browser → Django → database/RAW disposable untuk **workflow PDB lama** lulus: antrean, respons model sintetis, review exact, reload, revisi, respons review hilang dan navigasi terkunci. Fixture Docker existing dihapus setelah run; database/RAW hanya tmpfs. Ini bukan integrasi Gemini nyata atau pembuktian penuh workflow Economic Engine AI melalui browser-ke-Django.
- Production build/TypeScript dan lint lulus. Lint masih mempunyai **4 warning set-state-in-effect**, termasuk satu pada panel Economic Engine; warning bundle di atas 500 kB tetap ada. Tidak ada dependency, schema, permission grant atau konfigurasi provider baru.
- Run awal menangkap regresi hilangnya panel lama dan belum adanya reader exact. Run integrasi pertama juga menangkap hilangnya wrapper navigasi inert; wrapper dipulihkan, bukan assertion dilemahkan. Kegagalan pointer awal ditelusuri ke smooth scrolling pada driver; driver memakai scroll instan dan memeriksa target sebelum input pointer.

Perintah tambahan dari `frontend`: `npm run test:admin-analysis:browser`, dengan `HERMES_TEST_SCRATCH` absolut dan Chrome existing. Skrip menyimpan screenshot di scratch, bukan memerlukan folder `.hermes` dalam checkout. Tidak ada instalasi atau inference dalam pemeriksaan ini. PostgreSQL concurrency, hasil Gemini produksi, deployment terbaru dan penerimaan visual/bahasa oleh manusia belum dibuktikan oleh hasil lokal tersebut.

## Diagnostik penolakan respons — perbaikan lokal setelah pemeriksaan di atas

Kategori exception tetap `invalid_output` agar kontrak error lama tidak berubah. Pada workflow Economic Engine, worker menyimpan subalasan yang telah diizinkan dalam kolom `error_code` existing, misalnya `invalid_output.model_mismatch`; seluruh nilai muat dalam batas kolom 40 karakter. Tidak ada migrasi. Log command worker kini mencetak kode tersebut bersama ID request dan status. Tidak ada respons mentah, API key, nama model balasan, header atau teks exception bebas dalam diagnostik baru ini. Endpoint publik tetap hanya menampilkan status aman, bukan subalasan internal.

| Akhiran kode setelah `invalid_output.` | Arti pemeriksaan yang gagal |
|---|---|
| `model_mismatch` | Nama model balasan tidak cocok persis dengan konfigurasi; model tidak otomatis diganti |
| `envelope_json`, `envelope_shape` | JSON luar atau struktur response completion tidak sesuai |
| `incomplete_completion` | `finish_reason` tidak bernilai `stop` |
| `message_shape`, `content_type` | Bentuk pesan, role/tool call atau tipe konten tidak diizinkan |
| `content_json` | Konten bukan satu JSON valid, termasuk pagar kode atau kunci duplikat |
| `response_too_large`, `content_too_large` | Ukuran respons atau narasi melampaui batas existing |
| `narrative_fields`, `comparison_shape`, `fact_refs` | Field, keberadaan pembanding atau referensi fakta tidak cocok |
| `text_missing`, `text_length` | Teks kosong, tipe salah atau panjang teks melewati batas |
| `text_digits`, `text_markup`, `text_url`, `text_controls` | Teks mengandung angka, tanda HTML, URL atau karakter kontrol yang dilarang |

Label berasal dari daftar tetap dalam kode, bukan string provider. Alasan tidak dikenal tetap disimpan sebagai `invalid_output` generik. Filter internal yang membutuhkan kategori dapat membandingkan bagian sebelum titik; handler exception lama tetap memakai `.code == 'invalid_output'`. Tidak ada pelonggaran validator, perubahan prompt/model/kuota, fallback, retry, reset atau penghapusan permintaan lama.

Respons permintaan produksi #1 yang gagal tidak tersimpan, sehingga subalasan historisnya tidak dapat dipulihkan oleh patch ini. Jangan mengisi ulang alasan dengan tebakan atau menghapus record untuk memaksa inferensi. Mengklik ulang pada konteks yang sama dapat memakai kembali record gagal; penerapan diagnostik bukan izin mengulangnya. Pengiriman ke GitHub, deployment dan satu percobaan provider baru memerlukan izin terpisah.

Verifikasi lokal: runner `run_engine_ai_tests.py` lulus **185 tes** dengan SQLite disposable dan larangan koneksi jaringan. Regresi baru membedakan alasan penolakan, mempertahankan strict JSON serta batas teks, menolak label diagnostik bebas, memeriksa seluruh kode muat dalam field existing, dan menjalankan command worker → adapter nyata → transport palsu → penyimpanan kode → stdout aman. Pemanggilan worker kedua tidak mengulang pengiriman; sentinel record gagal lama dan riwayat review tetap tidak berubah. AST seluruh 8 file Python yang diubah serta `git diff --check` lulus. Bukti browser/build sebelumnya bersifat historis dan tidak dijalankan ulang untuk patch backend-only ini; tidak ada klaim inference atau acceptance produksi baru.

## Perbaikan prompt referensi fakta — bukti tahap lokal

Dasar: hasil satu diagnostik langsung yang dikirim pengguna menunjukkan `invalid_output.fact_refs` dan `requestUnchanged: true`. Ini bukti respons percobaan diagnostik ditolak pada referensi fakta, bukan pemulihan penyebab historis request #1. Isi `factRefs` respons yang ditolak tidak disimpan, jadi bentuk kesalahannya belum diketahui. Prompt sebelumnya hanya meminta daftar referensi yang tersedia tanpa memberikan nilai literal; larangan ID juga belum dibatasi pada teks narasi.

- `engine_system_prompt(package)` memvalidasi paket existing lalu membentuk daftar literal referensi dari metrik yang benar-benar tersedia, dengan urutan stabil. PMTB saja, konsumsi saja, atau keduanya memperoleh daftar yang sesuai; tidak ada metrik pengisi atau perbaikan diam-diam terhadap respons model.
- Prompt memperjelas bahwa larangan angka/ID berlaku pada teks narasi; `factRefs` harus menyalin ID yang disediakan. Aturan domain, larangan angka dalam narasi, pembanding null, referensi lengkap/unik dan batas keamanan lain tetap berlaku. Fungsi validator tidak diubah.
- Runtime dan CLI `run_engine_gemini_pilot.py` menggunakan pembentuk prompt yang sama. Request yang disimpan saat prepare harus tetap sama dengan request yang benar-benar dikirim. Artefak request yang disetujui sebelumnya tidak diwariskan ke request baru.
- Versi prompt menjadi `gdp-shares-plain-id.v2`. Versi sudah merupakan bagian dari digest paket dan identitas input request publik existing, sehingga angka/result digest dapat sama sementara identitas narasinya berbeda. Tidak ada migrasi atau penulisan ulang record lama. UUID lama tetap merujuk record lama; pembacaan publik menandainya stale bila identitas terkini berbeda.
- Setelah deployment terpisah yang disetujui, klik publik memakai UUID baru dapat membuat pengajuan v2 terpisah, tetap tunduk kuota dan review; itu bukan retry otomatis request lama. Memuat halaman, memperbarui kode, atau membaca status tidak membuat pengajuan baru. Patch ini tidak mengizinkan klik/panggilan produksi baru atau penghapusan penanda diagnostik.

Verifikasi lokal pada branch `fix/engine-ai-explicit-fact-refs`, base `6e07237cb408c7fd568ab9078caefdb3a124fc16`: **189 tes** runner Economic Engine/AI lulus dengan transport sintetis, database/RAW disposable dan larangan koneksi jaringan. Regresi memeriksa prompt HTTP aktual untuk tiap kombinasi metrik dan urutan input, aturan domain tetap terkirim, keluaran palsu yang menyalin daftar eksplisit diterima, serta referensi kosong/hilang/duplikat/salah/nested dan teks terlarang tetap ditolak tanpa retry. Tes CLI memastikan request prepare cocok dengan pengiriman palsu; tes identitas membedakan prompt v1/v2 tanpa mengubah angka, record gagal lama atau mewariskan persetujuan. Reader preview arsip tetap memakai artefak historisnya, bukan memutakhirkan riwayat.

RED pertama: 186 tes dengan empat subtest gagal karena daftar literal belum terkirim; RED versi: 188 tes dengan dua kegagalan versi. Run setelah bump versi menemukan kesalahan fixture DateField bertipe string; diperbaiki dengan membaca ulang fixture dari database, bukan mengubah assertion atau kode produk. Run akhir 189 tes lulus. AST empat file Python berubah dan `git diff --check` lulus. Log disimpan di scratch sebagai `deksi-fact-refs-*.log`; bukti ini bukan keberhasilan Gemini nyata, pemeriksaan PostgreSQL, build/browser baru, atau persetujuan publikasi.

Review independen read-only oleh worker terkonfigurasi `gpt-6-luna` selesai dengan hasil tidak ada bug konkret dalam lingkup prompt/digest/CLI/runtime/validator/reuse/stale. Reviewer tidak menjalankan tes atau menyetujui produksi. Parent mencocokkan ulang hash empat file kode/test dengan kandidat yang lulus 189 tes; tidak ada perubahan kode setelah run tersebut hingga checkpoint review. Dokumentasi dirapikan secara paralel dengan review. Pada checkpoint itu patch masih lokal dan belum di-commit/push/deploy; tidak ada inferensi tambahan atau perubahan database produksi. Riwayat publikasi selanjutnya mengikuti commit Git; laporan tahap lokal ini bukan status deployment terkini.

### Evaluasi lanjutan dan perbaikan antrean usang

Evaluasi lanjutan parent menemukan kasus di luar bukti sebelumnya: request yang masih queued dengan identitas prompt v1 dapat diproses worker baru dengan prompt v2, mengonsumsi panggilan provider meskipun hasilnya tidak lagi cocok dengan identitas yang bisa direview. Reproduksi offline menjalankan 190 tes dan menangkap satu kegagalan karena provider spy dipanggil pada antrean usang. Ini mempersempit hasil review awal; 189 tes dan scoped no-findings sebelumnya bukan bukti bahwa antrean lintas-deployment aman.

Perbaikan minimum: setelah klaim atomik dan sebelum panggilan provider, worker menghitung snapshot terkini lalu mencocokkan input/result digest dengan request. Identitas berbeda atau input yang tidak tersedia menghasilkan `failed` dengan kode tetap `stale_input`, tanpa provider call atau retry. Snapshot, digest, record selesai sebelumnya, keputusan dan penghitung kuota tidak ditulis ulang atau di-refund. Status queued yang ditolak boleh bertransisi normal ke failed; ini bukan penghapusan/perubahan konten riwayat. Status publik tetap memakai pemeriksaan freshness existing. Tidak ada migrasi, perubahan model, kuota atau izin.

Pemeriksaan ini mencegah dispatch bila ketidakcocokan sudah teramati sebelum pengiriman; bukan jaminan data tidak berubah selama HTTP. Pemeriksaan digest saat review/pembacaan publik tetap wajib. Diagnostik operator yang secara eksplisit memakai snapshot historis bukan worker queue dan tidak dijalankan ulang oleh evaluasi ini.

Run akhir: **191 tes backend** lulus dengan provider sintetis, SQLite/RAW disposable, dan koneksi jaringan diblokir. Kasus baru mencakup antrean prompt v1, input digest berubah, result digest berubah, dan sumber tidak tersedia: semuanya nol provider call, tanpa replay. Kontrol alur current queue → worker → review → publik dan diagnostik alasan aman tetap lulus. Fixture diagnostik diperbarui agar input/current digest-nya cocok, bukan melewati guard. AST lima file Python berubah dan `git diff --check` lulus; log final `deksi-prompt-audit-final.log`, RED `deksi-prompt-audit-stale-red.log` berada di scratch. Tidak ada build/browser/Gemini/PostgreSQL produksi baru atau publikasi dalam evaluasi ini.

Hash SHA-256 source/test pada run 191 tes (dokumentasi bukan input executable suite):
- `backend/indicators/ai_engine_pilot.py`: `8c38b825f555c3cb09d7267377e179becc5e17bd03e5f945d4e0e1ff7d14121c`
- `backend/indicators/public_engine_ai.py`: `b2549ad163eba4beb7567da6781152677f4843ca5b46eeced5ec0d19cbaca491`
- `backend/indicators/tests/test_ai_engine_pilot.py`: `5426685176fc7fc78426aef75bd80aedefbb5c9c7ff6740387a597273ef58955`
- `backend/indicators/tests/test_public_engine_ai.py`: `6c436fa7d80cd33e064032d44436ee627261fcbffc253315640063cd8e7b6910`
- `backend/tools/run_engine_gemini_pilot.py`: `2d74309da0ff5c80abd90f638cc048b2ce17eb9da03517146e07d63ae86e3282`

Audit independen kedua oleh `gpt-6-luna` selesai secara read-only: tidak ditemukan counterexample konkret yang melewati guard pada CLI prepare/send, validasi referensi, atau pembacaan arsip preview. Reviewer menegaskan reader arsip sengaja memverifikasi binding historis tanpa memaksakan versi prompt baru. Audit ini tidak menjalankan tes dan tidak mencakup perbaikan lifecycle worker; bukti worker adalah reproduksi dan run 191 tes parent di atas. Tidak ada approval produksi, inference tambahan, commit/push/deploy atau perubahan database produksi dari kedua jalur evaluasi.
