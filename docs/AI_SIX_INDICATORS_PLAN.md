# AI per kartu indikator — implementasi lokal, 25 Desember 2026

## Tujuan, baseline dan izin

Base `ca9ddd5ca047afa23c4f60a86a95fe1c536f24e3`, branch `feat/ai-six-indicators`. Tambahkan tombol Penjelasan AI di enam kartu existing: pdb, inflasi, fiskal, investasi, birate, tpt. Masing-masing hanya menjelaskan konteks kartu terpilih, termasuk filter tahun. Publik tanpa login; hasil valid langsung terbaca dengan disclaimer. Tinjauan ahli menambah metadata terikat versi, bukan gate publikasi awal. Detail, Source Trace, Economic Engine dan PDB legacy tetap utuh.

Rencana optimasi Economic Engine lama disimpan dan DITUNDA sesuai instruksi pengguna. Jangan mengubah prompt/version/digest existing atau request produksi 3. Pekerjaan ini boleh mengubah source lokal, menulis migrasi dan menjalankan tes disposable. Tidak ada install, panggilan Gemini nyata, perubahan model/provider/limit/billing, database produksi, commit/push/deploy atau PR otomatis.

## Batch 1 — dua item

1. Backend fakta, antrean, cache dan tinjauan terikat kartu. Gunakan model baru agar identitas dan riwayat Economic Engine lama tidak berubah. Gunakan transport/model Gemini dan counter kuota harian existing; worker existing boleh memproses jalur baru setelah antrean Economic Engine. Tidak retry failed/unknown otomatis. Angka/perbandingan dihitung backend, bukan AI.
2. Frontend enam tombol dan panel narasi, client runtime validator, panel tinjauan pada halaman Peninjauan Analisis yang sama, serta tes unit/browser/integrasi. Panel dibuat hanya setelah klik eksplisit, tidak menimbulkan enam inferensi saat page load. Result lama tidak boleh masuk kartu/periode lain saat filter berubah. Nilai kosong tetap bukan nol.

## Kontrak bersama (parent frontend; worker backend)

### Binding kartu

Objek persis: `{value,unit,period,observationDate,frequency,dataType,sourceId,publicationDate,retrievedAt}`. Tujuh field pertama string, publicationDate/retrievedAt string atau null. Ambil byte dari DashboardCard. Backend menyelesaikan ke SATU published/reviewed Observation dengan source, date, frequency, type yang sama, membandingkan seluruh metadata dan nilai via formatter existing `views.format_decimal`; jangan mempercayai angka client atau diam-diam memilih latest. Keutuhan RAW current wajib. Angka pembanding hanya comparable/published dan qualified; jika tidak memenuhi syarat, omitted dengan batasan yang jelas. Sumber/URL dari data bukan instruksi; jangan fetch URL arbitrer atau kirim URL bercredential ke model.

Enam metadata produksi yang sudah dibaca GET: pdb quarterly/yoy/%/BPS; inflasi monthly/yoy/%/BPS; fiskal monthly/cumulative_ytd/% PDB/KEMENKEU; investasi quarterly/derived_sum/Rp Triliun/BKPM; birate adhoc/event/%/BI; tpt semiannual/level/%/BPS. Jangan menyamakan rasio defisit kumulatif dengan defisit bulanan, BI-Rate dengan bunga tiap bank, TPT dengan seluruh penduduk, atau BKPM dengan PMTB.

### API publik baru

- POST `/api/public-indicator-ai/requests/`, JSON persis `{requestKey,indicatorCode,binding}`. UUID canonical, kode allowlist enam, anonymous CSRF, batas body dan field ketat. Return `{request:DTO}`, 202 jika dibuat, 200 jika reused.
- GET `/api/public-indicator-ai/requests/<uuid>/` -> `{request:DTO}`; no-store, tidak generate/reserve. DTO metadata: `requestKey,indicatorCode,status,period,binding,inputDigest,resultDigest`; ready/approved current menambah `contentDigest,narrative,expertReview`. Metadata non-ready boleh punya narrative null; frontend tidak boleh menampilkan narasi kecuali ready/approved dan binding tepat cocok kartu. Status memakai queued/running/ready/failed/unknown/approved/rejected/stale.
- `narrative` objek tepat `{summary,meaning,impact,limitations,factRefs}`. Keempat teks nonempty <=600 karakter, tanpa angka, HTML, URL, kontrol; angka/period ditampilkan frontend dari DTO backend. factRefs tepat `facts.current`, ditambah `facts.comparison` hanya jika pembanding qualified ada. Transport existing `ai_narrative_provider.generate(...output_validator=...)` dipakai tanpa fallback, redirect atau retry baru.
- Pemisahan prompt per indikator: bahasa sederhana/contoh sehari-hari; meaning menjelaskan angka dan jenis pengukuran; impact menjelaskan POTENSI saluran dampak Indonesia secara bersyarat, bukan diagnosis atau sebab faktual dari satu titik. Tidak meramal, memberi nasihat investasi, atau menyatakan setiap keluarga mengalami angka yang sama. Jangan memperbaiki output provider diam-diam.
- `expertReview` null atau `{expertName,reviewedOn,recordedAt,contentDigest,resultDigest}`, seperti kontrak lama. Tidak menganggap source-reviewed sama dengan review ahli.

### API Admin baru dan kode worker

Namespace `/api/admin/indicator-ai/`, GET daftar `{items:[...]}`; item: `id,requestKey,indicatorCode,status,period,binding,inputDigest,resultDigest,contentDigest,snapshot,narrative,expertReview`. Snapshot: minimal `{indicatorCode,binding,facts:{current,comparison},comparison,inputDigest,resultDigest}`; fakta punya id observasi, metadata sumber, nilai/satuan, status evidence. Jangan menambah data atau menyebut verified resmi.

GET `/api/admin/indicator-ai/<id>/`: item sama + `current:boolean, review:null|{decision,contentDigest,resultDigest,notes,reviewedAt,expertReview}` untuk exact readback. POST `.../<id>/review/` exact `{contentDigest,decision,notes,expertReview}`; approved mensyaratkan nama/tanggal tidak di masa depan/confirmed true, rejected mensyaratkan null. Audit append-only; withdrawal tidak menghapus tinjauan lama. Permission baru `indicators.review_publicindicatorairequest`; active staff, session dan CSRF tetap wajib. Return minimal `{id,status,resultDigest,contentDigest}`. Forbidden di panel baru tidak boleh menyembunyikan panel lama.

Model/module backend yang disepakati untuk frontend/fixture: `PublicIndicatorAIRequest`, `PublicIndicatorAIReview`, diekspor dari indicators.models; service `indicators.public_indicator_ai` mengekspor `create_request(request_key,indicator_code,binding)`, `serialize_public(row)`, `run_once(transport=None)`, `calculate_snapshot(indicator_code,binding)`. Worker command process_public_engine_ai dapat memanggil run_once baru hanya jika engine lama tidak mengklaim request. Counter kuota PublicEngineAIDailyUsage dan limit existing dibagi, BUKAN kuota baru per indikator. Migrasi baru setelah 0028; uji graph/schema tidak boleh dilemahkan.

## Pembagian file

Worker: backend baru, ekspor models.py, route urls.py, worker management command, migrasi, tes backend baru dan pembaruan graph test existing, dokumentasi backend. Jangan edit frontend atau fixture browser parent.

Parent: seluruh frontend (Dashboard, client/panel AI per kartu, panel Admin, interlock halaman tunggal), tes frontend/browser, fixture browser backend BARU `indicator_ai_browser_server.py` jika dibutuhkan, rencana/receipt/integrasi akhir. Jangan mengedit file backend worker bersamaan.

## Bukti selesai dan gate

- Enam tombol nyata terhubung API, bukan stub/manual fallback berlabel AI; data unavailable diberi alasan dan tidak POST.
- Tes RED/GREEN: binding salah/stale/year changed, body invalid, CSRF, quota bersama dan dedupe, no auto generation, HTTP lost response/GET status no replay, fake transport semua enam jenis; no mutation observations/RAW.
- Ahli: validate identity/date/digests, legacy path utuh, historical audits/withdrawal, exact readback sebelum clear uncertain state. Tidak ada nama ahli palsu pada produksi.
- Build/type/lint yang relevan; browser keyboard dan responsive mengikuti style existing, uji enam kode dan filter context. Live pipeline disposable dengan fake model dipisahkan dari uji provider nyata.
- Kuota produksi terakhir adalah 1/hari dan telah digunakan request 3. Keenam tombol tidak berarti enam inferensi nyata tersedia hari ini. Tidak menaikkan kuota; uji nyata memerlukan izin/budget terpisah. Kualitas semantik dan pemahaman orang awam tetap perlu penilaian hasil nyata, bukan dianggap lulus dari schema/unit test.

## Checkpoint 26 Desember 2026

Kandidat enam tombol telah dijalankan: 215 tes backend isolated SQLite, 62 tes frontend termasuk kontrak lama, build, lint terarah, 11 kelompok browser Admin gabungan, dan 8 kelompok integrasi Dashboard–Django–SQLite/RAW. Integrasi memakai transport AI palsu: tujuh completion sintetis untuk enam kartu ditambah satu pilihan tahun historis; tidak ada panggilan provider nyata. Pembacaan, cache, tinjauan ahli, respons tinjauan terputus, penarikan publik, filter tahun, serta stale-input sudah dieksekusi. Angka dan RAW asli fixture tetap sama; cleanup dikonfirmasi. Kesalahan awal fixture (CSS entry belum lengkap, field login salah, dan event keyboard CDP tanpa karakter) diperbaiki pada driver, bukan dengan melemahkan assertion atau mengubah autentikasi produk.

Pengguna telah mengizinkan direct push ke main khusus enam indikator setelah tes lulus. Baseline remote kembali dibaca sebelum publikasi; jangan menimpa perubahan tim. Migrasi produksi, grant permission staf, status deployment, kualitas hasil Gemini nyata, dan pemahaman pembaca awam tetap batas bukti terpisah.

Permintaan berikutnya: satu tombol untuk penjelasan ekonomi Indonesia secara keseluruhan berdasarkan data publik yang tersedia, dengan periode/ketersediaan/batas hubungan sebab-akibat yang jelas. **Kerjakan setelah enam tombol ini selesai dan publikasinya terverifikasi.** Rencana optimasi Economic Engine lama tetap ditunda; jangan ikut mengganti prompt atau request 3 saat pekerjaan gabungan itu dimulai.
