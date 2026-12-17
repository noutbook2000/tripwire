import deployment from '../../../deployments/testnet.json';

/** The testnet demo, as written by scripts/deploy-testnet.sh. */
export const TESTNET = {
  ...deployment,
  friendbot: 'https://friendbot.stellar.org',
  explorer: 'https://stellar.expert/explorer/testnet',
};

export const FEED_NAMES = ['A', 'B', 'C'] as const;

/** Public mainnet RPCs that allow browser requests; tried in order. */
export const MAINNET_RPCS = [
  'https://soroban-rpc.mainnet.stellar.gateway.fm',
  'https://rpc.lightsail.network/',
  'https://mainnet.sorobanrpc.com',
];
export const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

export type OracleKey = 'redstone' | 'reflector' | 'dex';

/** SEP-40 oracles on mainnet that the monitor reads (read-only, by simulation). */
export const ORACLES: Record<OracleKey | 'fiat', { id: string; decimals: number; name: string; maxAge: number; note?: string }> = {
  redstone: {
    id: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
    decimals: 8,
    name: 'RedStone',
    // pushes on a 0.01–0.5% move, or at least once per 24 h heartbeat
    maxAge: 26 * 3600,
  },
  reflector: {
    id: 'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',
    decimals: 14,
    name: 'Reflector',
    maxAge: 30 * 60,
    note: 'exchanges, every 5 min',
  },
  dex: {
    id: 'CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M',
    decimals: 14,
    name: 'Stellar DEX',
    maxAge: 30 * 60,
    note: 'on-chain trades via Reflector, quoted in USDC',
  },
  fiat: {
    id: 'CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC',
    decimals: 14,
    name: 'Reflector FX',
    maxAge: 30 * 60,
  },
};

export type SourceSpec = { oracle: OracleKey; asset: { stellar: string } | { other: string }; label?: string };

export type CoinSpec = {
  sym: string;
  name: string;
  issuer: string;
  sac: string;
  peg: 'USD' | 'EUR';
  color: string;
  sources: SourceSpec[];
  /** Series used for the history chart (5-minute Reflector records). */
  history: SourceSpec;
};

const USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const PYUSD = 'CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2';
const USDT0 = 'CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF';
const USDE = 'CCNOV6XVI2O5BSTA3232GIRUQULDEBV7IWGKM6QKI6II5OIIQTU24JJN';
const EURC = 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV';

export const COINS: CoinSpec[] = [
  {
    sym: 'USDC', name: 'USD Coin', issuer: 'Circle', sac: USDC, peg: 'USD', color: '#2F6FE0',
    sources: [
      { oracle: 'redstone', asset: { stellar: USDC } },
      { oracle: 'reflector', asset: { other: 'USDC' } },
    ],
    history: { oracle: 'reflector', asset: { other: 'USDC' } },
  },
  {
    sym: 'PYUSD', name: 'PayPal USD', issuer: 'PayPal · Paxos', sac: PYUSD, peg: 'USD', color: '#1E8E6E',
    sources: [
      { oracle: 'redstone', asset: { stellar: PYUSD } },
      { oracle: 'dex', asset: { stellar: PYUSD } },
    ],
    history: { oracle: 'dex', asset: { stellar: PYUSD } },
  },
  {
    sym: 'USDT0', name: 'Tether USD₮0', issuer: 'Tether · LayerZero', sac: USDT0, peg: 'USD', color: '#8A5CD8',
    sources: [
      { oracle: 'redstone', asset: { stellar: USDT0 } },
      { oracle: 'reflector', asset: { other: 'USDT' }, label: 'Reflector · USDT' },
      { oracle: 'dex', asset: { stellar: USDT0 } },
    ],
    history: { oracle: 'dex', asset: { stellar: USDT0 } },
  },
  {
    sym: 'USDe', name: 'Ethena USDe', issuer: 'Ethena', sac: USDE, peg: 'USD', color: '#C2410C',
    sources: [{ oracle: 'redstone', asset: { stellar: USDE } }],
    history: { oracle: 'redstone', asset: { stellar: USDE } },
  },
  {
    sym: 'EURC', name: 'Euro Coin', issuer: 'Circle', sac: EURC, peg: 'EUR', color: '#0F766E',
    sources: [
      { oracle: 'redstone', asset: { stellar: EURC } },
      { oracle: 'reflector', asset: { other: 'EURC' } },
      { oracle: 'dex', asset: { stellar: EURC } },
    ],
    history: { oracle: 'reflector', asset: { other: 'EURC' } },
  },
];

/** Same rule as the contract's default market: drop readings more than 2% off the first median. */
export const MAX_DEV_BPS = 200;
