import { ethers } from 'ethers';

const BASE_URL = 'https://pabal.ai';
const DEFAULT_RPC_URL = 'https://sepolia-rpc.giwa.io';
const DEFAULT_CHAIN_ID = 91342;
const DEFAULT_PUSD_ADDRESS = '0x7Fe4A9d12451437119da0Fb1B27Eb499647fD9Fb';
const DEFAULT_CURVE_ADDRESS = '0xAAa4b68458077f153dDc32B4AB3A52e7EcbFdf2C';
const DEFAULT_TRADE_AGENT_ID = 3705;

export const SELECTORS = {
  enter: '0xbab3ec92',
  spur: '0x1272dc25',
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isRetryableHttpError(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.status === 429 || (err.status >= 500 && err.status < 600)) return true;
  return !err.status;
}

function isRetryableRpcError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('-32016') ||
    msg.includes('missing revert data') ||
    msg.includes('timeout') ||
    msg.includes('network') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('502') ||
    msg.includes('503')
  );
}

async function withRetry(fn, isRetryable, { retries = 3, baseDelayMs = 1500 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !isRetryable(err)) throw err;
      const delay = baseDelayMs * (attempt + 1);
      await sleep(delay);
    }
  }
  throw lastErr;
}

function txFeeEth(receipt) {
  if (!receipt) return '0';
  const gasUsed = receipt.gasUsed ?? 0n;
  const gasPrice = receipt.gasPrice ?? receipt.effectiveGasPrice ?? 0n;
  return ethers.formatEther(gasUsed * gasPrice);
}

/**
 * Cookie-jar HTTP client + GIWA Sepolia on-chain runner for Pabal.
 */
export class PabalClient {
  constructor({
    baseUrl = BASE_URL,
    rpcUrl = DEFAULT_RPC_URL,
    chainId = DEFAULT_CHAIN_ID,
  } = {}) {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') {
      throw new Error('baseUrl must use HTTPS');
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.rpcUrl = rpcUrl;
    this.chainId = chainId;
    this.cookies = new Map();
    this.provider = new ethers.JsonRpcProvider(
      this.rpcUrl,
      { chainId: this.chainId, name: 'giwa-sepolia' },
      { staticNetwork: true }
    );
  }

  _storeCookies(response) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : response.headers.get('set-cookie')
          ? [response.headers.get('set-cookie')]
          : [];

    for (const raw of setCookies) {
      if (!raw) continue;
      const [pair] = raw.split(';');
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
  }

  _cookieHeader() {
    if (this.cookies.size === 0) return '';
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(path, body = null, { timeoutMs = 20000 } = {}) {
    return withRetry(
      async () => {
        const headers = {
          Accept: 'application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Origin: this.baseUrl,
          Referer: `${this.baseUrl}/earn`,
        };

        const cookie = this._cookieHeader();
        if (cookie) headers.Cookie = cookie;

        const options = {
          method: body ? 'POST' : 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        };

        if (body !== null) {
          headers['Content-Type'] = 'application/json';
          headers['X-Pabal-Request'] = '1';
          options.body = JSON.stringify(body);
        }

        const res = await fetch(`${this.baseUrl}${path}`, options);
        this._storeCookies(res);

        const data = await res.json().catch(() => null);
        if (!data) {
          const err = new Error(`Invalid JSON response from ${path} (HTTP ${res.status})`);
          err.status = res.status;
          throw err;
        }
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status} on ${path}`);
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return data;
      },
      isRetryableHttpError,
      { retries: 2, baseDelayMs: 1200 }
    );
  }

  // ---------- Auth ----------
  async login(privateKey) {
    if (!privateKey || typeof privateKey !== 'string') {
      throw new Error('Invalid private key');
    }
    const wallet = new ethers.Wallet(privateKey.trim(), this.provider);

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        this.cookies.clear();
        await this.request('/api/me');
        const { message } = await this.request('/api/auth/challenge', { address: wallet.address });
        const signature = await wallet.signMessage(message);
        const verified = await this.request('/api/auth/verify', { signature });
        return { wallet, session: verified };
      } catch (err) {
        if (attempt === 0 && err?.status === 401) {
          await sleep(1200);
          continue;
        }
        throw err;
      }
    }
  }

  // ---------- Farm & Quests ----------
  async getState() {
    return this.request('/api/race/state');
  }

  async getFarm() {
    return this.request('/api/race/farm');
  }

  async joinFarm(ref = '') {
    return this.request('/api/race/farm/join', { ref });
  }

  async linkHandle(handle) {
    const clean = String(handle || '').trim().replace(/^@/, '');
    return this.request('/api/race/farm/handle', { handle: clean });
  }

  async claimQuest(quest) {
    return this.request('/api/race/farm/claim', { quest });
  }

  async verifyPost(url) {
    return this.request('/api/race/farm/post', { url: String(url || '').trim() });
  }

  async claimInvitation() {
    return this.request('/api/race/farm/invitation', {});
  }

  async getMarketQuests() {
    return this.request('/api/race/market-quests');
  }

  // ---------- Race & On-Chain ----------
  async getRaceMe() {
    return this.request('/api/race/me');
  }

  async upgradeStat(stat) {
    return this.request('/api/race/upgrade', { stat });
  }

  async getBalance(address) {
    return withRetry(() => this.provider.getBalance(address), isRetryableRpcError, {
      retries: 3,
      baseDelayMs: 1500,
    });
  }

  encodeEnterCalldata(name, coat = 0) {
    const abiCoder = ethers.AbiCoder.defaultAbiCoder();
    const encodedArgs = abiCoder.encode(['string', 'uint256'], [name, BigInt(coat)]);
    return SELECTORS.enter + encodedArgs.slice(2);
  }

  async enterHorse(wallet, contractAddress, name, coat = 0) {
    if (!ethers.isAddress(contractAddress)) throw new Error('Invalid contract address');
    const data = this.encodeEnterCalldata(name, coat);
    const tx = await withRetry(
      () => wallet.sendTransaction({ to: contractAddress, data }),
      isRetryableRpcError
    );
    const receipt = await withRetry(() => tx.wait(), isRetryableRpcError);
    return { hash: tx.hash, receipt, feeEth: txFeeEth(receipt) };
  }

  async spurHorse(wallet, contractAddress) {
    if (!ethers.isAddress(contractAddress)) throw new Error('Invalid contract address');
    const tx = await withRetry(
      () => wallet.sendTransaction({ to: contractAddress, data: SELECTORS.spur }),
      isRetryableRpcError
    );
    const receipt = await withRetry(() => tx.wait(), isRetryableRpcError);
    return { hash: tx.hash, receipt, feeEth: txFeeEth(receipt) };
  }

  async claimPusdFaucet(wallet, pusdAddress = DEFAULT_PUSD_ADDRESS) {
    if (!ethers.isAddress(pusdAddress)) throw new Error('Invalid PUSD address');
    const pusd = new ethers.Contract(
      pusdAddress,
      [
        'function claim()',
        'function nextClaimAt(address) view returns (uint256)',
        'function faucetPaused() view returns (bool)',
      ],
      wallet
    );

    const [paused, nextClaim] = await withRetry(
      () => Promise.all([pusd.faucetPaused(), pusd.nextClaimAt(wallet.address)]),
      isRetryableRpcError,
      { retries: 3, baseDelayMs: 1500 }
    );

    const now = Math.floor(Date.now() / 1000);
    if (paused) return { skipped: true, reason: 'paused' };
    if (Number(nextClaim) > now) {
      const remSec = Number(nextClaim) - now;
      const h = Math.floor(remSec / 3600);
      const m = Math.ceil((remSec % 3600) / 60);
      return { skipped: true, reason: `cooldown (${h}h ${m}m)` };
    }

    const tx = await withRetry(() => pusd.claim(), isRetryableRpcError);
    const receipt = await withRetry(() => tx.wait(), isRetryableRpcError);
    return { skipped: false, hash: tx.hash, receipt, feeEth: txFeeEth(receipt) };
  }

  async tradeOnCurve(
    wallet,
    {
      agentId = DEFAULT_TRADE_AGENT_ID,
      quoteAmount = '5.2',
      pusdAddress = DEFAULT_PUSD_ADDRESS,
      curveAddress = DEFAULT_CURVE_ADDRESS,
    } = {}
  ) {
    if (!ethers.isAddress(pusdAddress) || !ethers.isAddress(curveAddress)) {
      throw new Error('Invalid PUSD or Curve address');
    }
    const pusd = new ethers.Contract(
      pusdAddress,
      ['function balanceOf(address) view returns (uint256)'],
      wallet
    );
    const curve = new ethers.Contract(
      curveAddress,
      [
        'function curves(uint256) view returns (address token,uint256 totalSupply,uint256 sold,uint256 realQuote,address creator,uint16 holderBps,uint8 status,uint64 exhaustedAt,uint64 sweptAt,address pool)',
        'function quoteBuy(uint256,uint256) view returns (uint256)',
        'function buy(uint256,uint256,uint256) returns (uint256)',
        'function quoteSell(uint256,uint256) view returns (uint256)',
        'function sell(uint256,uint256,uint256) returns (uint256)',
      ],
      wallet
    );

    const quoteIn = ethers.parseEther(String(quoteAmount));
    const [pBal, info] = await withRetry(
      () => Promise.all([pusd.balanceOf(wallet.address), curve.curves(agentId)]),
      isRetryableRpcError
    );

    if (pBal < quoteIn) {
      return { skipped: true, reason: `saldo PUSD kurang (${Number(ethers.formatEther(pBal)).toFixed(2)} PUSD)` };
    }

    const tokensOut = await withRetry(() => curve.quoteBuy(agentId, quoteIn), isRetryableRpcError);
    const buyTx = await withRetry(
      () => curve.buy(agentId, quoteIn, (tokensOut * 95n) / 100n),
      isRetryableRpcError
    );
    const buyReceipt = await withRetry(() => buyTx.wait(), isRetryableRpcError);

    const token = new ethers.Contract(
      info.token,
      ['function balanceOf(address) view returns (uint256)'],
      wallet
    );
    const tBal = await withRetry(() => token.balanceOf(wallet.address), isRetryableRpcError);
    let sellHash = null;
    let sellFee = '0';

    if (tBal > 0n) {
      const qOut = await withRetry(() => curve.quoteSell(agentId, tBal), isRetryableRpcError);
      const sellTx = await withRetry(
        () => curve.sell(agentId, tBal, (qOut * 95n) / 100n),
        isRetryableRpcError
      );
      const sellReceipt = await withRetry(() => sellTx.wait(), isRetryableRpcError);
      sellHash = sellTx.hash;
      sellFee = txFeeEth(sellReceipt);
    }

    return {
      skipped: false,
      buyHash: buyTx.hash,
      sellHash,
      feeEth: (Number(txFeeEth(buyReceipt)) + Number(sellFee)).toFixed(10),
    };
  }
}
