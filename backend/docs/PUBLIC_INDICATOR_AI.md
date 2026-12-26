# Public indicator AI backend

Fitur ini menyimpan request terpisah dari `PublicEngineAIRequest` agar identitas, prompt, dan histori Economic Engine tetap utuh. Endpoint POST baru hanya mengantrikan penjelasan setelah klik eksplisit; GET hanya membaca dan tidak pernah memanggil provider. Hasil `ready` yang masih current tersedia untuk publik sebelum review ahli.

## API

- `POST /api/public-indicator-ai/requests/`: `{requestKey,indicatorCode,binding}`; enam kode `pdb`, `inflasi`, `fiskal`, `investasi`, `birate`, `tpt`.
- `GET /api/public-indicator-ai/requests/<uuid>/`: status/binding/digest; narasi hanya disertakan untuk hasil current `ready` atau `approved`.
- `GET /api/admin/indicator-ai/`, `GET /api/admin/indicator-ai/<id>/`, dan `POST /api/admin/indicator-ai/<id>/review/` memerlukan staff aktif, session, permission baru, dan CSRF untuk mutasi.

Binding harus cocok persis dengan satu observasi published/reviewed dan pasangan indikator, sumber, frekuensi, tipe, serta satuan yang dikunci. RAW terikat wajib berhasil diperiksa checksum/ukuran sebelum enqueue dan worker. Tidak memilih baris terbaru sebagai pengganti binding. Angka berasal dari backend; nilai client hanya selector untuk pemeriksaan kesamaan, tidak masuk sebagai fakta tersendiri. `officialVerification` selalu `unassessed`.

Worker `process_public_engine_ai --once` mempertahankan prioritas antrean Economic Engine lama, lalu mencoba satu antrean indikator. Kedua jalur memakai tabel `PublicEngineAIDailyUsage` dan `DEKSI_ENGINE_AI_DAILY_LIMIT`. Dedupe dilakukan sebelum reservasi kuota. Klaim `running` berumur lebih dari tiga menit diubah ke terminal `unknown`; worker tidak mengirim ulang failed/unknown. Tidak ada fallback provider atau retry.

Narasi harus tepat berisi `summary`, `meaning`, `impact`, `limitations`, `factRefs`; teks dibatasi panjangnya, angka/HTML/URL ditolak. Referensi wajib `facts.current`, ditambah `facts.comparison` hanya jika pembanding published/reviewed memiliki RAW utuh dan pengukuran yang cocok. Selisih/perubahan memakai `views.delta_summary` existing, bukan hitungan AI. Dampak adalah mekanisme potensial bersyarat, bukan sebab, ramalan, atau saran investasi. URL/source labels tidak dikirim sebagai instruksi provider. Review/withdrawal menambah audit baru dan tidak menghapus audit terdahulu. Penjelasan dan snapshot diperiksa ulang terhadap digest sebelum ditampilkan; teks yang berubah tidak mewarisi tinjauan ahli lama.

Permission baru `indicators.review_publicindicatorairequest` harus diberikan melalui pengelolaan hak akses tim kepada staf yang memang ditugaskan. Permission Economic Engine lama tidak otomatis diperluas. Migrasi 0029 menambah tabel, bukan mengubah request Economic Engine yang sudah tersimpan. Tidak ada inferensi pada mount, refresh status, atau pembacaan ulang hasil; POST eksplisit mencari hasil current yang sama sebelum mereservasi kuota bersama. Status failed/unknown tidak dicoba ulang otomatis.

## Batasan verifikasi

Migrasi 0029 menambah tabel terpisah; upgrade/graph harus dijalankan hanya pada fixture SQLite disposable. Tes offline memakai transport palsu dan fixture RAW lokal; tidak menguji kualitas semantik provider nyata, PostgreSQL race, deployment, atau keamanan produksi. Source trace dan observasi tidak diubah oleh fitur ini.
