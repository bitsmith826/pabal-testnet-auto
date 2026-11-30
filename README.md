# Pabal Testnet Auto

> **Disclaimer / Tujuan Edukasi**  
> Proyek ini dibuat semata-mata untuk **tujuan edukasi dan pembelajaran** (otomasi interaksi Web3 EVM, JSON-RPC, EIP-191 `personal_sign`, dan analisis API/kontrak di jaringan testnet GIWA Sepolia). Pengguna bertanggung jawab penuh atas penggunaan skrip ini serta kepatuhan terhadap syarat & ketentuan layanan terkait.

Skrip otomatisasi Node.js untuk berinteraksi dengan testnet **Pabal** di jaringan **GIWA Sepolia** (`chainId: 91342`).

## Fitur
- **Wallet Auth**: Login otomatis menggunakan signature EIP-191 (`personal_sign`)
- **Farm & Daily Check-in**: Join farm (opsional kode referral) dan klaim check-in harian otomatis
- **Market Quests (On-chain)**: Klaim testnet `PUSD` faucet (`0x7Fe4A9d12451437119da0Fb1B27Eb499647fD9Fb`) dan opsi trade `CurveMarket` (`0xAAa4b68458077f153dDc32B4AB3A52e7EcbFdf2C`)
- **Race Automation**: Mendukung pembuatan dan push horse on-chain (jika akun memenuhi syarat `/race`)
- **Multi-Wallet & Error Handling**: Mendukung banyak akun via `accounts.json` (atau single wallet via `.env`), dilengkapi retry otomatis untuk RPC rate limit & HTTP timeout

> **Catatan Faucet (`https://faucet.giwa.io`)**: Website faucet GIWA menggunakan proteksi Cloudflare challenge. Klaim GIWA Sepolia ETH tetap harus dilakukan secara manual melalui browser.

## Instalasi
```bash
npm install
```

## Konfigurasi
Pilih salah satu metode konfigurasi (jangan pernah commit file yang berisi private key):
- **Multi Wallet (`accounts.json`)**: Salin `accounts.example.json` menjadi `accounts.json`, lalu isi daftar wallet.
- **Single Wallet (`.env`)**: Salin `.env.example` menjadi `.env`, lalu isi `PRIVATE_KEY`.

## Cara Menjalankan
```bash
# Cek status poin, quest, dan saldo GIWA ETH
npm run status

# Jalankan 1 siklus harian
npm start

# Hanya push horse on-chain (khusus akun yang sudah unlock /race)
npm run push

# Mode loop otomatis
npm run loop
```

Untuk mengaktifkan trade market harian lewat PowerShell Windows (misal `5` pasang buy+sell):
```powershell
$env:TRADE_PAIRS=5; npm start
```
