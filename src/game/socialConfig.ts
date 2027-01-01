/**
 * Centralized config for Login, Profiles, Avatars, Banners, Garage Cars, and Friends.
 * Adding a new car, avatar, or banner only requires appending an entry here.
 */

export const SOCIAL_CONFIG = {
  /** Profile name rules: 3–16 chars, letters, numbers, and underscore only. */
  usernameMinLen: 3,
  usernameMaxLen: 16,
  usernameRegex: /^[A-Za-z0-9_]+$/,
  /** Short friend code (excludes confusing 0, O, 1, I). */
  friendCodeLength: 6,
  friendCodeAlphabet: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
  /** How long a room invite stays valid (ms). */
  inviteTtlMs: 90_000,
  /** Presence heartbeat (ms) while signed in. */
  presenceHeartbeatMs: 30_000,
  /** Consider a user offline if lastSeen is older than this when online flag looks stale. */
  offlineStaleMs: 120_000,
  /** Default profile selections for first-time setup. */
  defaultAvatarId: 'helmet',
  defaultBannerId: 'sunset_grid',
  defaultCarId: 'orange-track-special',
} as const;

export interface AvatarDef {
  id: string;
  label: string;
  bg: string;
  accent: string;
  svg: string;
}

/** 16 inline SVG racing avatars (zero external image files needed). */
export const RACING_AVATARS: readonly AvatarDef[] = [
  {
    id: 'helmet',
    label: 'Helmet Driver',
    bg: 'linear-gradient(135deg,#ff6e1a,#7a1d0d)',
    accent: '#24f0ff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M12 40c0-14 9-24 22-24 12 0 20 8 20 20v6c0 3-2 5-5 5H17c-3 0-5-3-5-7Z" fill="#f6f8fc"/><path d="M30 28h22v10H34c-4 0-7-2-7-5s1-5 3-5Z" fill="#0b1322"/><path d="M33 30h16v4H34l-1-4Z" fill="#24f0ff" opacity=".85"/><path d="M18 19c4-3 10-4 17-3" stroke="#ff6e1a" stroke-width="3" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'mask',
    label: 'Racer Mask',
    bg: 'linear-gradient(135deg,#1d2b44,#0a1020)',
    accent: '#ff4252',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M14 28c0-10 8-16 18-16s18 6 18 16v12c0 8-8 14-18 14s-18-6-18-14V28Z" fill="#2b3854" stroke="#f6f8fc" stroke-width="2"/><path d="M18 28c4-3 24-3 28 0l-3 9c-4 2-18 2-22 0l-3-9Z" fill="#09111f"/><path d="M22 31l7 2-2 2-5-2v-2Zm20 0l-7 2 2 2 5-2v-2Z" fill="#ff4252"/><path d="M26 44h12" stroke="#f6f8fc" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'wheel',
    label: 'Steering Wheel',
    bg: 'linear-gradient(135deg,#24f0ff,#0c3c5c)',
    accent: '#0b1322',
    svg: `<svg viewBox="0 0 64 64" fill="none"><circle cx="32" cy="32" r="20" stroke="#f6f8fc" stroke-width="5"/><circle cx="32" cy="32" r="6" fill="#ff6e1a"/><path d="M13 30h13m12 0h13M32 38v14" stroke="#f6f8fc" stroke-width="5" stroke-linecap="round"/><path d="M28 12h8" stroke="#ff4252" stroke-width="4" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'nitro',
    label: 'Nitro Flame',
    bg: 'linear-gradient(135deg,#0b7cff,#081533)',
    accent: '#24f0ff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M33 10c7 11 16 18 16 29a17 17 0 1 1-34 0c0-8 5-14 9-19 0 5 3 8 6 9-1-6 1-13 3-19Z" fill="#24f0ff"/><path d="M33 24c4 6 9 11 9 17a9 9 0 1 1-18 0c0-5 4-9 9-17Z" fill="#f6f8fc"/></svg>`,
  },
  {
    id: 'flag',
    label: 'Checkered Flag',
    bg: 'linear-gradient(135deg,#1f2937,#0b1322)',
    accent: '#f2c21a',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M16 12v40" stroke="#f2c21a" stroke-width="4" stroke-linecap="round"/><path d="M20 14h28v22H20V14Z" fill="#f6f8fc"/><path d="M20 14h7v7h-7v-7Zm14 0h7v7h-7v-7Zm-7 7h7v7h-7v-7Zm14 0h7v7h-7v-7Zm-21 7h7v8h-7v-8Zm14 0h7v8h-7v-8Z" fill="#0b1322"/></svg>`,
  },
  {
    id: 'tyre',
    label: 'Racing Tyre',
    bg: 'linear-gradient(135deg,#334155,#0f172a)',
    accent: '#ff6e1a',
    svg: `<svg viewBox="0 0 64 64" fill="none"><circle cx="32" cy="32" r="21" fill="#111827" stroke="#e2e8f0" stroke-width="3"/><circle cx="32" cy="32" r="12" fill="#334155" stroke="#ff6e1a" stroke-width="3"/><circle cx="32" cy="32" r="4" fill="#f6f8fc"/><path d="M32 20v8m0 8v8M20 32h8m8 0h8M23.5 23.5l5.5 5.5m6 6 5.5 5.5M40.5 23.5 35 29m-6 6-5.5 5.5" stroke="#94a3b8" stroke-width="2"/></svg>`,
  },
  {
    id: 'trophy',
    label: 'Champion Trophy',
    bg: 'linear-gradient(135deg,#f2c21a,#7c4d03)',
    accent: '#fef08a',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M20 14h24v14c0 8-5 14-12 14s-12-6-12-14V14Z" fill="#fef08a" stroke="#78350f" stroke-width="2"/><path d="M20 18h-7c0 8 3 12 8 12M44 18h7c0 8-3 12-8 12" stroke="#fef08a" stroke-width="3.5" stroke-linecap="round"/><path d="M32 42v8m-9 0h18" stroke="#fef08a" stroke-width="4" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'turbo',
    label: 'Turbo Snail',
    bg: 'linear-gradient(135deg,#9b59ff,#1e1b4b)',
    accent: '#24f0ff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><circle cx="30" cy="34" r="16" fill="#e2e8f0" stroke="#0f172a" stroke-width="2.5"/><path d="M38 18h14v12H44" fill="#e2e8f0"/><circle cx="30" cy="34" r="8" fill="#0f172a" stroke="#24f0ff" stroke-width="2.5"/><path d="M30 28v12m-6-6h12" stroke="#24f0ff" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'spark',
    label: 'Spark Plug',
    bg: 'linear-gradient(135deg,#e52b3b,#3b0712)',
    accent: '#fde047',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M26 10h12v10H26V10Z" fill="#f6f8fc"/><path d="M22 20h20v12H22V20Z" fill="#cbd5e1"/><path d="M26 32h12v10H26V32Z" fill="#64748b"/><path d="M32 42v8m-5 4h10l-3-5" stroke="#fde047" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M38 48l7-4-4 7" stroke="#fde047" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'cone',
    label: 'Apex Cone',
    bg: 'linear-gradient(135deg,#ff8c1a,#7c2d12)',
    accent: '#ffffff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M14 50h36l-4 5H18l-4-5Z" fill="#1e293b"/><path d="M32 10l14 40H18L32 10Z" fill="#ff5500" stroke="#fff" stroke-width="2"/><path d="M25 30h14l2 6H23l2-6Zm4-11h6l2 5H27l2-5Z" fill="#f6f8fc"/></svg>`,
  },
  {
    id: 'speedo',
    label: 'Speedometer',
    bg: 'linear-gradient(135deg,#0f766e,#082f49)',
    accent: '#34e886',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M12 44a20 20 0 1 1 40 0" stroke="#f6f8fc" stroke-width="4.5" stroke-linecap="round"/><path d="M32 40l12-14" stroke="#ff4252" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="40" r="4.5" fill="#34e886"/><path d="M18 46h28" stroke="#24f0ff" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'cap',
    label: 'Pit Crew Cap',
    bg: 'linear-gradient(135deg,#1e60d6,#0b1322)',
    accent: '#f2c21a',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M14 38c0-11 8-18 18-18 11 0 18 7 18 18H14Z" fill="#f6f8fc"/><path d="M14 38h40l-4 6H18l-4-6Z" fill="#ff6e1a"/><path d="M28 20h8v18h-8V20Z" fill="#1e60d6"/><circle cx="32" cy="18" r="2.5" fill="#f2c21a"/></svg>`,
  },
  {
    id: 'sunglasses',
    label: 'Shades Driver',
    bg: 'linear-gradient(135deg,#ec4899,#312e81)',
    accent: '#24f0ff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><circle cx="32" cy="32" r="20" fill="#fde68a"/><rect x="14" y="24" width="16" height="11" rx="4" fill="#0b1322" stroke="#24f0ff" stroke-width="2"/><rect x="34" y="24" width="16" height="11" rx="4" fill="#0b1322" stroke="#24f0ff" stroke-width="2"/><path d="M30 28h4" stroke="#24f0ff" stroke-width="2.5"/><path d="M24 44c3 3 13 3 16 0" stroke="#78350f" stroke-width="3" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'rocket',
    label: 'Rocket Car',
    bg: 'linear-gradient(135deg,#34e886,#064e3b)',
    accent: '#fde047',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M12 34c8-10 24-12 38-6l4 6-4 6c-14 6-30 4-38-6Z" fill="#f6f8fc"/><path d="M14 34l-6-4v8l6-4Z" fill="#ff6e1a"/><circle cx="34" cy="34" r="4" fill="#24f0ff"/><circle cx="22" cy="43" r="4.5" fill="#0b1322" stroke="#f6f8fc" stroke-width="2"/><circle cx="42" cy="43" r="4.5" fill="#0b1322" stroke="#f6f8fc" stroke-width="2"/></svg>`,
  },
  {
    id: 'skull',
    label: 'Skull Racer',
    bg: 'linear-gradient(135deg,#111827,#450a0a)',
    accent: '#ff4252',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M16 30c0-10 7-17 16-17s16 7 16 17c0 6-3 10-7 12v6H23v-6c-4-2-7-6-7-12Z" fill="#f6f8fc"/><circle cx="25" cy="30" r="4.5" fill="#ff4252"/><circle cx="39" cy="30" r="4.5" fill="#ff4252"/><path d="M28 43v5m4-5v5m4-5v5" stroke="#0b1322" stroke-width="2.5"/></svg>`,
  },
  {
    id: 'neoncar',
    label: 'Neon Drift Car',
    bg: 'linear-gradient(135deg,#09111f,#1e1b4b)',
    accent: '#24f0ff',
    svg: `<svg viewBox="0 0 64 64" fill="none"><path d="M10 38l6-10h12l8-6h12l6 10v8H10v-2Z" fill="#24f0ff" opacity=".25" stroke="#24f0ff" stroke-width="3" stroke-linejoin="round"/><circle cx="20" cy="42" r="5" fill="#0b1322" stroke="#ff6e1a" stroke-width="2.5"/><circle cx="44" cy="42" r="5" fill="#0b1322" stroke="#ff6e1a" stroke-width="2.5"/><path d="M12 36h6m28 0h6" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
];

export interface BannerDef {
  id: string;
  label: string;
  css: string;
}

/** 8 profile banners using pure CSS gradients & racing patterns. */
export const PROFILE_BANNERS: readonly BannerDef[] = [
  {
    id: 'sunset_grid',
    label: 'Sunset Grid',
    css: 'linear-gradient(125deg, #ff6e1a 0%, #7c1d3e 48%, #0b1322 100%)',
  },
  {
    id: 'neon_drift',
    label: 'Neon Drift',
    css: 'linear-gradient(120deg, #0b1322 0%, #0e7490 50%, #24f0ff 100%)',
  },
  {
    id: 'carbon_checkers',
    label: 'Carbon Checkers',
    css: 'repeating-conic-gradient(#1f2937 0% 25%, #0b1322 0% 50%) 50% / 22px 22px',
  },
  {
    id: 'apex_crimson',
    label: 'Apex Stripes',
    css: 'repeating-linear-gradient(-35deg, #7f1d1d 0px, #7f1d1d 14px, #e52b3b 14px, #e52b3b 22px, #0b1322 22px, #0b1322 36px)',
  },
  {
    id: 'turbo_violet',
    label: 'Turbo Violet',
    css: 'linear-gradient(135deg, #2e1065 0%, #7c3aed 55%, #ec4899 100%)',
  },
  {
    id: 'gold_finish',
    label: 'Gold Podium',
    css: 'linear-gradient(125deg, #1c1917 0%, #a16207 52%, #f2c21a 100%)',
  },
  {
    id: 'cobalt_highway',
    label: 'Cobalt Highway',
    css: 'repeating-linear-gradient(90deg, rgba(36,240,255,0.16) 0px, rgba(36,240,255,0.16) 2px, transparent 2px, transparent 28px), linear-gradient(135deg, #0b1322 0%, #1e3a8a 60%, #1d4ed8 100%)',
  },
  {
    id: 'mint_overdrive',
    label: 'Mint Overdrive',
    css: 'linear-gradient(130deg, #064e3b 0%, #0d9488 55%, #34e886 100%)',
  },
];

export interface GarageCarStats {
  /** 0–100 display ratings for Garage bars. */
  speed: number;
  accel: number;
  handling: number;
  drift: number;
}

export interface GarageCarDef {
  id: string;
  name: string;
  subtitle: string;
  /** Asset path relative to `public/` (matches existing loader). */
  modelPath: string;
  /** Default paint hex used in the garage & as fallback livery. */
  defaultBodyHex: number;
  defaultBodyCss: string;
  accentHex: number;
  stats: GarageCarStats;
  /** 0 means free starter car. */
  price: number;
  unlockRule: string;
  /** Optional physics multiplier hook for future distinct cars. */
  physics?: {
    enginePowerScale?: number;
    frontGripScale?: number;
    rearGripScale?: number;
    massKg?: number;
  };
}

/**
 * Garage vehicle catalog.
 * To add a new car later: append an entry here with its `id`, `name`, `modelPath`, `stats`, and `unlockRule`.
 */
export const GARAGE_CARS: readonly GarageCarDef[] = [
  {
    id: 'orange-track-special',
    name: 'Orange Track Special',
    subtitle: 'GT Track Coupe · RWD/AWD Tunable',
    modelPath: 'models/orange-track-special.glb',
    defaultBodyHex: 0xde4b24,
    defaultBodyCss: '#de4b24',
    accentHex: 0x24f0ff,
    stats: {
      speed: 88,
      accel: 86,
      handling: 90,
      drift: 92,
    },
    price: 0,
    unlockRule: 'Starter car — Unlocked',
  },
];

export function validateProfileName(raw: string): { ok: boolean; clean: string; error?: string } {
  const clean = raw.trim();
  if (clean.length < SOCIAL_CONFIG.usernameMinLen) {
    return { ok: false, clean, error: `Name must be at least ${SOCIAL_CONFIG.usernameMinLen} characters.` };
  }
  if (clean.length > SOCIAL_CONFIG.usernameMaxLen) {
    return { ok: false, clean, error: `Name must be at most ${SOCIAL_CONFIG.usernameMaxLen} characters.` };
  }
  if (!SOCIAL_CONFIG.usernameRegex.test(clean)) {
    return { ok: false, clean, error: 'Use only letters, numbers, and underscore (_).' };
  }
  return { ok: true, clean };
}

export function generateFriendCode(): string {
  const alpha = SOCIAL_CONFIG.friendCodeAlphabet;
  let out = '';
  for (let i = 0; i < SOCIAL_CONFIG.friendCodeLength; i++) {
    out += alpha[Math.floor(Math.random() * alpha.length)];
  }
  return out;
}

export function sanitizeFriendCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, '')
    .slice(0, SOCIAL_CONFIG.friendCodeLength);
}

export function getAvatarById(id: string | undefined): AvatarDef {
  return RACING_AVATARS.find((a) => a.id === id) ?? RACING_AVATARS[0];
}

export function getBannerById(id: string | undefined): BannerDef {
  return PROFILE_BANNERS.find((b) => b.id === id) ?? PROFILE_BANNERS[0];
}

export function getCarById(id: string | undefined): GarageCarDef {
  return GARAGE_CARS.find((c) => c.id === id) ?? GARAGE_CARS[0];
}

export function renderAvatarHtml(avatarId: string | undefined, sizePx = 44, extraClass = ''): string {
  const av = getAvatarById(avatarId);
  return `<span class="sr-avatar ${extraClass}" style="width:${sizePx}px;height:${sizePx}px;background:${av.bg}" title="${av.label}" aria-hidden="true">${av.svg}</span>`;
}
