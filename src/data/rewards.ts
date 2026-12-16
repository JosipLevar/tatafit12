import { XpReward } from '../types/workout';

export const XP_REWARDS: XpReward[] = [
  {
    id: 'reward_streak_freeze',
    title: 'Noćna Straža (Streak Freeze)',
    description: 'Beba je imala tešku noć u inkubatoru ili grčeve? Aktiviraj zamrzavanje niza – tvoj streak ostaje netaknut!',
    xpCost: 500,
    icon: 'Moon',
    category: 'recovery',
    tag: 'Zaštita niza'
  },
  {
    id: 'reward_coffee_break',
    title: 'Tata Kava u Miru (30 min)',
    description: 'Kupon za 30 minuta neometanog ispijanja kave ili čaja dok mama drži bebu. Potpuni mentalni reset.',
    xpCost: 300,
    icon: 'Coffee',
    category: 'dad',
    tag: 'Mentalni reset'
  },
  {
    id: 'reward_power_nap',
    title: 'Zlatni Popodnevni Drijemež (45 min)',
    description: 'Zasluženi neprekinuti popodnevni san. Obnova živčanog sustava i smanjenje upale kod spondiloartritisa.',
    xpCost: 450,
    icon: 'BedDouble',
    category: 'recovery',
    tag: 'Regeneracija'
  },
  {
    id: 'reward_cheat_meal',
    title: 'Zaslužena Pizza & Pivo s Mamom',
    description: 'Slavljenički obrok nakon 5-6 odrađenih punih treninga. Bez grižnje savjesti, metabolizam gori!',
    xpCost: 650,
    icon: 'Pizza',
    category: 'lifestyle',
    tag: 'Nagrada za trud'
  },
  {
    id: 'reward_movie_night',
    title: 'Filmska Večer bez Telefona',
    description: 'Filmski maraton ili omiljena serija uz grickalice dok beba mirno spava.',
    xpCost: 700,
    icon: 'Film',
    category: 'lifestyle',
    tag: 'Opuštanje'
  },
  {
    id: 'reward_gaming_session',
    title: 'Gejming Sat / Solo Hobi',
    description: '1 sat neometanog igranja omiljene igre na konzoli ili računalu. Potpuni odmak od obaveza.',
    xpCost: 550,
    icon: 'Gamepad2',
    category: 'lifestyle',
    tag: 'Solo vrijeme'
  }
];
