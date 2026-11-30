import fs from 'node:fs';
import path from 'node:path';
import chalk from 'chalk';
import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { PabalClient } from './src/pabalClient.mjs';

dotenv.config({ quiet: true });

const args = new Set(process.argv.slice(2));
const MODE_LOOP = args.has('--loop');
const MODE_STATUS = args.has('--status');
const MODE_PUSH_ONLY = args.has('--push-only');
const FORCE_PUSH = args.has('--force-push');

const EXPLORER = 'https://sepolia-explorer.giwa.io';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const shortAddr = addr => `${addr.slice(0, 6)}...${addr.slice(-4)}`;

function fmtWait(unixSec) {
  const diff = Math.max(0, Number(unixSec) - Math.floor(Date.now() / 1000));
  const h = Math.floor(diff / 3600);
  const m = Math.ceil((diff % 3600) / 60);
  return h ? `${h}j ${m}m` : `${m}m`;
}

function loadAccounts() {
  const accountsPath = path.resolve('accounts.json');
  if (fs.existsSync(accountsPath)) {
    const raw = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error('accounts.json harus berupa array JSON yang tidak kosong.');
    }
    return raw;
  }

  const pk = process.env.PRIVATE_KEY?.trim();
  if (!pk || pk === '0xYOUR_PRIVATE_KEY_HERE') {
    throw new Error(
      'Wallet belum dikonfigurasi. Buat accounts.json (dari accounts.example.json) atau isi PRIVATE_KEY di .env.'
    );
  }

  return [
    {
      name: 'Default',
      privateKey: pk,
      xHandle: process.env.X_HANDLE?.trim() || '',
      refCode: process.env.REF_CODE?.trim() || '',
      postUrl: process.env.POST_URL?.trim() || '',
      horseName: process.env.HORSE_NAME?.trim() || 'PabalRider',
      horseCoat: Number(process.env.HORSE_COAT || 0),
      spurCount: Number(process.env.SPUR_COUNT || 1),
    },
  ];
}

async function processAccount(acc, idx, total, state) {
  const label = acc.name || acc.xHandle || `Wallet-${idx + 1}`;
  const client = new PabalClient({
    rpcUrl: process.env.RPC_URL || state.network?.rpc || 'https://sepolia-rpc.giwa.io',
    chainId: state.network?.chainId || 91342,
  });

  const summary = {
    label,
    address: '',
    points: 0,
    eth: '0',
    feeEth: 0,
    status: 'ok',
    error: null,
  };

  const { wallet, session } = await client.login(acc.privateKey);
  summary.address = wallet.address;

  console.log(
    `\n${chalk.bold.cyan(`[${idx + 1}/${total}]`)} ${chalk.bold.white(label)} ${chalk.gray(`(${shortAddr(wallet.address)})`)}`
  );

  let farmData = await client.getFarm();
  let farm = farmData.farm;
  const horse = farmData.horse;

  if (!farm) {
    if (MODE_STATUS) {
      console.log(`   ${chalk.yellow('⚠️  Belum join farm.')}`);
      return summary;
    }
    const ref = acc.refCode || '';
    const joined = await client.joinFarm(ref);
    farm = joined.farm;
    console.log(`   ${chalk.green('✅ Join Farm')} ${chalk.gray(`(ref: ${ref || 'none'})`)}`);
  }

  const pts = Number(horse?.exists ? horse.totalPoints : farm.points || 0);
  const bal = await client.getBalance(wallet.address);
  const ethStr = Number(ethers.formatEther(bal)).toFixed(6);
  summary.points = pts;
  summary.eth = ethStr;

  console.log(
    `   📊 Points: ${chalk.bold.yellow(`${pts} PT`)} | Rank: ${chalk.cyan(farmData.rank ? `#${farmData.rank}` : '—')} | Saldo: ${chalk.green(`${ethStr} GIWA`)} | X: ${farm.handle ? chalk.blue(`@${farm.handle}`) : chalk.gray('skip')}`
  );

  if (MODE_STATUS) {
    const questStr = (farm.quests || [])
      .filter(q => q.key !== 'referral' && q.key !== 'waitlist')
      .map(q => (q.done ? chalk.green(`${q.key}:✓`) : chalk.yellow(`${q.key}:open`)))
      .join(' · ');
    console.log(`   📋 Quests: ${questStr}`);
    if (horse?.exists) {
      console.log(
        `   🐎 Horse: ${chalk.magenta(horse.name)} | Stage ${horse.stage} | Spurs: ${horse.spursThisRound}`
      );
    }
    return summary;
  }

  if (!MODE_PUSH_ONLY) {
    // 1. Link X handle (jika tidak skipX)
    if (!farm.handle && acc.xHandle && !acc.skipX) {
      try {
        const res = await client.linkHandle(acc.xHandle);
        farm = res.farm;
        console.log(`   ${chalk.green('✅ Link X:')} @${res.profile?.handle || acc.xHandle}`);
      } catch (err) {
        console.log(`   ${chalk.yellow('⏭️  Skip X handle:')} ${chalk.gray(err.message)}`);
      }
    }

    // 2. Claim Check-in & Social Quests
    const quests = farm.quests || [];
    const byKey = Object.fromEntries(quests.map(q => [q.key, q]));

    for (const qKey of ['checkin', 'follow', 'repost', 'like']) {
      const q = byKey[qKey];
      if (!q) continue;
      if (q.done) {
        if (qKey === 'checkin') {
          console.log(
            `   ${chalk.green('✅ Check-in:')} sudah diklaim ${chalk.gray(`(reset ${fmtWait(q.resetsAt)})`)}`
          );
        }
        continue;
      }
      if (qKey !== 'checkin' && !farm.handle) continue;

      try {
        const res = await client.claimQuest(qKey);
        farm = res.farm || farm;
        summary.points += Number(res.points || 0);
        console.log(
          `   ${chalk.green(`✅ Quest ${qKey}:`)} ${chalk.yellow(`+${res.points || 0} PT`)}`
        );
        if (res.account) {
          session.account = res.account;
          console.log(`   ${chalk.magenta(`🎟️  Admitted to Race! Rider #${res.account.riderNumber ?? ''}`)}`);
        }
      } catch (err) {
        console.log(`   ${chalk.red(`❌ Quest ${qKey}:`)} ${err.message}`);
      }
      await sleep(600);
    }

    // 3. Verify X Post (jika tidak skipX)
    const postQuest = byKey.post;
    if (postQuest && !postQuest.done && farm.handle && acc.postUrl && !acc.skipX) {
      try {
        const res = await client.verifyPost(acc.postUrl);
        farm = res.farm || farm;
        summary.points += Number(res.points || 0);
        console.log(`   ${chalk.green('✅ Post X:')} ${chalk.yellow(`+${res.points || 0} PT`)}`);
        if (res.account) {
          session.account = res.account;
          console.log(`   ${chalk.magenta(`🎟️  Admitted to Race! Rider #${res.account.riderNumber ?? ''}`)}`);
        }
      } catch (err) {
        console.log(`   ${chalk.yellow('⏭️  Skip Post X:')} ${chalk.gray(err.message)}`);
      }
    }

    // 4. Claim Race Invitation if ready
    if (farm.invitation?.status === 'ready') {
      try {
        const res = await client.claimInvitation();
        session.account = res.account;
        farm = res.farm;
        console.log(`   ${chalk.magenta(`🎟️  Race Invitation claimed:`)} ${farm.invitation?.code || 'OK'}`);
      } catch (err) {
        console.log(`   ${chalk.red('❌ Invitation:')} ${err.message}`);
      }
    }

    // 5. Market Quests: Claim 10 PUSD (+100 PT/hari) & 1x Buy+Sell Trade (+40 PT/hari, tanpa X)
    if (bal > 0n) {
      try {
        const mq = await client.getMarketQuests();
        const faucetQuest = (mq?.quests || []).find(q => q.id === 'faucet');
        const tradeQuest = (mq?.quests || []).find(q => q.id === 'trade');

        if (faucetQuest?.done) {
          console.log(
            `   ${chalk.green('✅ PUSD Faucet:')} sudah diklaim hari ini ${chalk.gray(`(reset ${fmtWait(mq.resetsAt)})`)}`
          );
        } else if (mq?.questGate?.met) {
          const res = await client.claimPusdFaucet(wallet);
          if (res.skipped) {
            console.log(`   ${chalk.yellow('⏳ PUSD Faucet:')} ${res.reason}`);
          } else {
            summary.feeEth += Number(res.feeEth || 0);
            console.log(`   ${chalk.green('📤 Claim 10 PUSD (+100 PT):')} ${chalk.cyan(`${EXPLORER}/tx/${res.hash}`)}`);
            console.log(`      ${chalk.gray('Gas fee:')} ${chalk.yellow(`${res.feeEth} GIWA`)}`);
          }
        }

        if (mq?.questGate?.met && tradeQuest) {
          const targetPairs = Math.max(0, Number(acc.tradePairs ?? process.env.TRADE_PAIRS ?? 0));
          const targetTrades = targetPairs * 2;
          if (targetPairs === 0) {
            console.log(`   ${chalk.gray('⏭️  Market Trade: dimatikan (hemat ETH)')}`);
          } else if (tradeQuest.count >= targetTrades) {
            console.log(
              `   ${chalk.green('✅ Market Trade:')} sudah ${tradeQuest.count}/${tradeQuest.max} hari ini`
            );
          } else {
            const neededPairs = Math.ceil((targetTrades - tradeQuest.count) / 2);
            for (let p = 0; p < neededPairs; p++) {
              const tr = await client.tradeOnCurve(wallet, { quoteAmount: '5.2' });
              if (tr.skipped) {
                console.log(`   ${chalk.yellow('⏭️  Market Trade:')} ${tr.reason}`);
                break;
              }
              summary.feeEth += Number(tr.feeEth || 0);
              console.log(
                `   ${chalk.green(`🔄 Trade ${p + 1}/${neededPairs} (5.2 PUSD):`)} ${chalk.cyan(`${EXPLORER}/tx/${tr.buyHash}`)}`
              );
              if (tr.sellHash) {
                console.log(`      ${chalk.gray('Sell tx:')} ${chalk.cyan(`${EXPLORER}/tx/${tr.sellHash}`)}`);
              }
              console.log(`      ${chalk.gray('Gas fee:')} ${chalk.yellow(`${tr.feeEth} GIWA`)}`);
              if (p + 1 < neededPairs) await sleep(800);
            }
          }
        }
      } catch (err) {
        console.log(`   ${chalk.red('❌ Market Quests:')} ${err.message}`);
        summary.status = 'partial';
      }
    } else {
      console.log(`   ${chalk.yellow('⚠️  Saldo GIWA 0 — skip transaksi on-chain (klaim manual di https://faucet.giwa.io)')}`);
    }
  }

  // 6. On-chain Race (hanya jika sudah unlock /race)
  if (!session.account) {
    console.log(`   ${chalk.gray('⏭️  Race: terkunci (butuh quest X)')}`);
    return summary;
  }

  if (bal === 0n) {
    console.log(`   ${chalk.yellow('⚠️  Race: saldo GIWA 0, tidak bisa kirim tx.')}`);
    return summary;
  }

  let raceMe = await client.getRaceMe();
  const contractAddress = state.address;

  if (!raceMe.horse?.exists) {
    const hName = (acc.horseName || `Rider${wallet.address.slice(2, 6)}`).slice(0, 20);
    const hCoat = Number.isInteger(acc.horseCoat) ? acc.horseCoat : 0;
    console.log(`   ${chalk.cyan(`🐎 Membuat horse "${hName}"...`)}`);
    const { hash, feeEth } = await client.enterHorse(wallet, contractAddress, hName, hCoat);
    summary.feeEth += Number(feeEth || 0);
    console.log(`   ${chalk.green('✅ Horse dibuat:')} ${chalk.cyan(`${EXPLORER}/tx/${hash}`)} (${chalk.yellow(`${feeEth} GIWA`)})`);
    await sleep(2500);
    raceMe = await client.getRaceMe();
  }

  if (raceMe.horse?.exists) {
    if (raceMe.horse.spursThisRound > 0 && !FORCE_PUSH) {
      console.log(
        `   ${chalk.yellow(`⏭️  Push Horse: sudah push ${raceMe.horse.spursThisRound}x di ronde ini (hemat ETH)`)}`
      );
      return summary;
    }
    const count = Math.max(1, Number(acc.spurCount || 1));
    for (let i = 0; i < count; i++) {
      const { hash, feeEth } = await client.spurHorse(wallet, contractAddress);
      summary.feeEth += Number(feeEth || 0);
      console.log(
        `   ${chalk.green(`⚡ Push Horse (${i + 1}/${count}):`)} ${chalk.cyan(`${EXPLORER}/tx/${hash}`)} (${chalk.yellow(`${feeEth} GIWA`)})`
      );
      if (i + 1 < count) await sleep(1500);
    }
  }

  return summary;
}

async function runCycle() {
  const accounts = loadAccounts();
  const probe = new PabalClient();
  const state = await probe.getState();

  const roundNum = state.round ? `#${state.round.number + 1}` : 'N/A';
  const modeLabel = MODE_STATUS ? 'STATUS' : MODE_PUSH_ONLY ? 'PUSH ONLY' : MODE_LOOP ? 'LOOP' : 'DAILY';

  console.log(chalk.bold.cyan('\n============================================================'));
  console.log(
    chalk.bold.white(`  🐴 PABAL TESTNET AUTO `) +
      chalk.gray(`| Mode: `) +
      chalk.bold.yellow(modeLabel) +
      chalk.gray(` | Round: `) +
      chalk.bold.green(roundNum)
  );
  console.log(chalk.gray(`  Contract: ${state.address} (GIWA Sepolia)`));
  console.log(chalk.bold.cyan('============================================================'));

  const results = [];
  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    try {
      const res = await processAccount(acc, i, accounts.length, state);
      results.push(res);
    } catch (err) {
      console.log(
        `\n${chalk.bold.red(`[${i + 1}/${accounts.length}] ${acc.name || 'Wallet'} ❌ ERROR:`)} ${err.message}`
      );
      results.push({
        label: acc.name || `Wallet-${i + 1}`,
        points: 0,
        feeEth: 0,
        status: 'failed',
        error: err.message,
      });
    }
    if (i + 1 < accounts.length) await sleep(1200);
  }

  const okCount = results.filter(r => r.status === 'ok').length;
  const partialCount = results.filter(r => r.status === 'partial').length;
  const failCount = results.filter(r => r.status === 'failed').length;
  const totalPts = results.reduce((s, r) => s + (r.points || 0), 0);
  const totalFee = results.reduce((s, r) => s + (r.feeEth || 0), 0);

  console.log(chalk.bold.cyan('\n------------------------------------------------------------'));
  console.log(
    `  ${chalk.bold.white('RINGKASAN:')} ${chalk.green(`${okCount} Sukses`)}` +
      (partialCount ? ` | ${chalk.yellow(`${partialCount} Partial`)}` : '') +
      (failCount ? ` | ${chalk.red(`${failCount} Gagal`)}` : '') +
      ` | Total Poin: ${chalk.bold.yellow(`${totalPts} PT`)}` +
      ` | Total Gas: ${chalk.yellow(`${totalFee.toFixed(8)} GIWA`)}`
  );
  console.log(chalk.bold.cyan('------------------------------------------------------------\n'));

  return failCount === 0 ? 0 : 1;
}

async function main() {
  if (MODE_LOOP) {
    const intervalSec = Math.max(60, Number(process.env.LOOP_INTERVAL_SEC || 610));
    console.log(chalk.cyan(`Memulai mode loop (interval: ${intervalSec} detik)...`));
    while (true) {
      await runCycle().catch(err => console.error(chalk.red('Cycle error:'), err.message));
      console.log(chalk.gray(`Tidur ${intervalSec} detik sebelum siklus berikutnya...`));
      await sleep(intervalSec * 1000);
    }
  } else {
    const code = await runCycle();
    process.exit(code);
  }
}

main().catch(err => {
  console.error(chalk.bold.red('Fatal error:'), err.message);
  process.exit(1);
});
