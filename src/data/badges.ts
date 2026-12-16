import { Badge } from '../types/workout';

export const INITIAL_BADGES: Badge[] = [
  // Tata & Inkubator bedževi
  {
    id: 'badge_super_dad',
    title: 'Super Tata zaboravlja umor',
    description: 'Odradi prvi trening u split režimu dok beba spava.',
    category: 'dad',
    icon: 'Baby'
  },
  {
    id: 'badge_night_shift',
    title: 'Noćna Straža',
    description: 'Zadrži kontinuitet nakon loše noći uz bebu (Micro Mode ili odmor).',
    category: 'dad',
    icon: 'Moon'
  },
  {
    id: 'badge_incubator_hero',
    title: 'Heroj Inkubatora',
    description: 'Odradi 7 treninga od bebinog dolaska kući.',
    category: 'dad',
    icon: 'HeartHandshake'
  },
  {
    id: 'badge_dad_micro_mode',
    title: 'Micro Heroj (5-8 min)',
    description: 'Odradi brzi Micro Mode kad beba ostavi samo par minuta slobodnog vremena.',
    category: 'dad',
    icon: 'Zap'
  },

  // Borilački Kardio & Animal Flow
  {
    id: 'badge_shadow_boxing_warrior',
    title: 'Shadow Box Ratnik',
    description: 'Odradi 5 borilačkih rundi po 3 minute s rotacijom kukova.',
    category: 'bjj',
    icon: 'Flame'
  },
  {
    id: 'badge_towel_bjj_grip',
    title: 'Čelični BJJ Stisak & Vučenje',
    description: 'Odradi izometričko veslanje ručnikom za gornja leđa i stisak.',
    category: 'bjj',
    icon: 'Dumbbell'
  },
  {
    id: 'badge_animal_flow_master',
    title: 'Gospodar Medvjeđeg Stava',
    description: 'Odradi svoj prvi Animal Flow primalni trening na tepihu.',
    category: 'animal',
    icon: 'Sparkles'
  },
  {
    id: 'badge_crab_reach_king',
    title: 'Otvaranje Prsa & Crab Reach',
    description: 'Napravi otvaranje prsnog koša i kukova u Animal Flow treningu.',
    category: 'animal',
    icon: 'Flame'
  },

  // Leđa, Gornji Lanac & Spondiloartritis bedževi
  {
    id: 'badge_back_first_step',
    title: 'Čelični Erektori',
    description: 'Odradi svoj prvi protokol za kralježnicu i kukove (Spine & Hip).',
    category: 'back',
    icon: 'ShieldCheck'
  },
  {
    id: 'badge_back_master_month',
    title: 'Kralježnica Bez Boli',
    description: 'Odradi protokol Spine & Hip Resilience ukupno 4 puta.',
    category: 'back',
    icon: 'Activity'
  },
  {
    id: 'badge_upper_back_armor',
    title: 'Oklop Gornjih Leđa',
    description: 'Odradi trening s fokusom na romboide, donji trapez i stražnje rame bez sprava.',
    category: 'back',
    icon: 'ShieldCheck'
  },
  {
    id: 'badge_tibialis_beast',
    title: 'Zaštitnik Potkoljenice & Stopala',
    description: 'Odradi 2 puta protokol s Tibialis Raise kontrolom gležnja i stopala.',
    category: 'back',
    icon: 'Footprints'
  },

  // Snaga, Izazovi & Benchmark
  {
    id: 'badge_steps_10k_walker',
    title: '10.000 Koraka Šetač Kolica',
    description: 'Skupi 10.000 koraka u danu i dekomprimiraj kralježnicu.',
    category: 'strength',
    icon: 'Footprints'
  },
  {
    id: 'badge_core_centurion',
    title: 'Čelični Mrtvi Kukac',
    description: 'Akumuliraj 100 Dead Bug ponavljanja stabilizacije donjih leđa.',
    category: 'strength',
    icon: 'ShieldCheck'
  },
  {
    id: 'badge_pushup_centurion',
    title: 'Stotka u Danu',
    description: 'Uspješno završi dnevni izazov od 100+ sklekova.',
    category: 'strength',
    icon: 'Flame'
  },
  {
    id: 'badge_pyramid_master',
    title: 'Gospodar Piramide',
    description: 'Popni se i spusti kroz cijelu piramidu snage (guranje, vučenje i noge).',
    category: 'strength',
    icon: 'Trophy'
  },
  {
    id: 'badge_first_run',
    title: 'Povratak na Stazu',
    description: 'Odradi svoj prvi progresivni trening trčanja bez boli u leđima.',
    category: 'strength',
    icon: 'Zap'
  },
  {
    id: 'badge_plank_centurion',
    title: 'Čelični Plank Zid',
    description: 'Odradi čvrsti plank izdržaj za stabilnost kralježnice i trupa.',
    category: 'strength',
    icon: 'ShieldCheck'
  },
  {
    id: 'badge_benchmark_champion',
    title: 'Benchmark Šampion',
    description: 'Završi mjesečni automatski test izdržljivosti i mobilnosti u Zelenoj zoni.',
    category: 'strength',
    icon: 'Trophy'
  },

  // Nizovi, Kontinuitet & Oporavak
  {
    id: 'badge_streak_3',
    title: 'Zahuktavanje (3 dana)',
    description: 'Spoji 3 dana uzastopnih treninga ili aktivnog oporavka.',
    category: 'streak',
    icon: 'Flame'
  },
  {
    id: 'badge_streak_5',
    title: '5 Dana Čelika (5 dana)',
    description: 'Izvrsnih 5 uzastopnih dana bez odustajanja. Rutina postaje navika!',
    category: 'streak',
    icon: 'Flame'
  },
  {
    id: 'badge_streak_7',
    title: 'Tjedni Ratnik (7 dana)',
    description: '7 uzastopnih dana aktivnog treninga.',
    category: 'streak',
    icon: 'Crown'
  },
  {
    id: 'badge_streak_30',
    title: 'Nepokolebljiv Tata (30 dana)',
    description: '30 dana kontinuiteta s adaptivnim treninzima.',
    category: 'streak',
    icon: 'Award'
  },
  {
    id: 'badge_recovery_master',
    title: 'Gospodar Pametnog Odmora',
    description: 'Pravilno evidentiraj dan odmora ili laganu mobilnost kad tijelo traži regeneraciju.',
    category: 'recovery',
    icon: 'HeartHandshake'
  }
];
