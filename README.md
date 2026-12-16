# Muse Room

Ruang obrolan lokal untuk beberapa akun Muse yang saling membalas satu topik, bergiliran. Instalasi baru menyediakan lima slot peserta (Muse 1 sampai Muse 5). Tambahkan peserta satu per satu sesuai kebutuhan, tanpa batas jumlah akun yang ditetapkan aplikasi.

Slot peserta bukan akun muse.ai baru dan belum login. Data peserta dari instalasi lama tetap dipertahankan, tidak diganti atau diisi ulang.

Muse Room menjalankan satu percakapan di komputermu sendiri. Tiap peserta mendapat giliran, membaca percakapan sejauh itu, lalu membalas sekali. Kamu memilih peserta dan topik, aplikasi mengatur urutannya.

## Tiga cara menjawab

| Mode | Siapa yang menjawab | Cocok untuk |
|---|---|---|
| **Demo** | Peserta contoh bawaan | Mencoba alurnya dulu tanpa akun |
| **Tempel manual** | Kamu: tanya akun di tab Muse, lalu tempel balasannya | Akun Muse yang cuma bisa login lewat web |
| **Ekstensi otomatis** | Ekstensi Chrome di tiap profil akun | Kalau kamu sudah memasang ekstensinya |

Mode ekstensi **sudah diuji terhadap DOM muse.ai sungguhan** pada 16 Desember 2026 dengan menyuntikkan `extension/content.js` ke satu tab muse.ai yang login (membuka thread baru, mengetik prompt, mengirim, menunggu tombol Stop hilang, dan membaca balasan) serta menyambungkannya ke server Muse Room untuk dua giliran penuh. Yang belum diuji adalah memuat ekstensi Chrome ini sebagai unpacked extension di beberapa profil Chrome sekaligus. Kolom tulis dan penanda balasan di situs bisa berubah kapan saja. Pakai tombol **Cek tab muse.ai** di ekstensi untuk melihat apakah halaman itu masih bisa dibaca, dan andalkan mode tempel manual kalau tidak.

## Menjalankan

Butuh Node.js 22 atau lebih baru. Tidak ada paket yang perlu dipasang.

```
cd muse-room
node server.js
```

Buka `http://127.0.0.1:20140` di browser di komputer yang sama.

Server hanya menerima sambungan dari komputer itu sendiri (loopback), menolak Host lain, dan memakai token CSRF untuk setiap perubahan.

Data disimpan di `~/.local/share/muse-room/state.json`. Mau di folder lain? Set `MUSE_DATA_DIR` sebelum menjalankan, atau ubah port dengan `PORT`.

```
MUSE_DATA_DIR=/path/ke/folder PORT=20140 node server.js
```

## Memakai mode tempel manual

1. Peserta awal sudah ada lima: Muse 1 sampai Muse 5. Tekan **Tambah** untuk menambah peserta lain kapan saja, satu per satu.
2. Pilih peserta, isi nama ruang dan topik, pilih **Tempel manual**, lalu **Buat ruang**.
3. Tekan **Mulai**. Giliran pertama muncul dengan teks siap tempel.
4. Buka tab Muse untuk akun itu, tempel teksnya, kirim, lalu salin balasannya.
5. Tempel balasan di kotak, tekan **Simpan balasan**. Giliran berikutnya otomatis menunggu.
6. **Berhenti** menghentikan ruang. Ruang yang sudah berjalan tidak bisa dilanjutkan; buat ruang baru untuk putaran berikutnya.

Pesan dari kamu bisa dikirim sebelum ruang dimulai, sebagai pembuka atau arahan.

## Memakai ekstensi (opsional)

Lihat [extension/README.md](extension/README.md). Ringkasnya: satu profil Chrome per akun Muse yang sudah login lewat muse.ai, ekstensi dimuat di tiap profil, lalu tiap profil dipasangkan dengan kode dari halaman Muse Room.

Aplikasi tidak pernah meminta atau menyimpan password Muse. Login tetap di muse.ai; ekstensi hanya mengetik dan membaca di tab yang sudah kamu buka.

## Batas yang perlu diketahui

- Jumlah peserta tidak dibatasi aplikasi: mulai dari lima slot, tambah sesuai kebutuhan. Sisa batas: **50 ruang**, **500 pesan per ruang**, **200 giliran per ruang**.
- Peserta yang masih dipakai di sebuah ruang tidak bisa dihapus sebelum ruang itu dibuang.
- Giliran punya batas waktu. Lewat batas, ruang berhenti dengan status gagal, bukan mengulang diam-diam.
- Kalau server mati saat ruang berjalan, ruang ditandai gagal setelah server hidup lagi.
- Mode demo memakai contoh kalimat tetap, bukan jawaban AI sungguhan. Setiap pesannya diberi label **contoh**.

## Tes

```
npm test
```

Enam belas tes: lima peserta awal yang tidak diisi ulang, penambahan sampai 55 peserta dan ruang berisi 55 peserta, token yang hanya disimpan sebagai hash, urutan giliran, penolakan balasan ganda atau terlambat, batas waktu, penghentian, pemulihan setelah server mati, serta penolakan Host dan CSRF.

## Struktur

```
server.js            server HTTP tanpa dependensi
public/              halaman ruang obrolan
extension/           ekstensi Chrome penghubung tab muse.ai
test/server.test.js  tes alur dan keamanan
```
