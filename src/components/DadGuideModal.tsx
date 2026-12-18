import React from 'react';
import { X, Baby, ShieldAlert, Heart, Sparkles } from 'lucide-react';
import { ProfileId } from '../types/workout';

interface DadGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  profileId?: ProfileId;
}

export const DadGuideModal: React.FC<DadGuideModalProps> = ({
  isOpen,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-xl bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Baby className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-white">
                Vodič za Tate & Oporavak Leđa
              </h2>
              <p className="text-xs text-slate-400">
                Inkubator, Remisija & Pametni Raspored
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="py-5 space-y-6 overflow-y-auto text-xs text-slate-300 leading-relaxed">
          {/* Section 1 */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-amber-400 font-bold text-sm">
              <Heart className="w-4 h-4 text-amber-400" />
              <span>Dolazak sina iz inkubatora & Tata Mode</span>
            </div>
            <p className="text-slate-300">
              Tvoj primarni fokus je na obitelji i sinu.{' '}
              <strong>Ne vrši pritisak na sebe da treniraš sat vremena u komadu!</strong> Jutarnja procjena spremnosti automatski bira pravi režim za taj dan:
            </p>
            <ul className="list-disc list-inside space-y-1 text-slate-400 pt-1">
              <li><strong>Micro / Standard / Full Mode:</strong> Kad imaš malo vremena ili sna biraj 5–8 min (Micro — broji se kao puni trening za niz i tjedni zbroj!), redovni trening (Standard ~20 min) ili prošireni blok (Full ~35+ min).</li>
              <li><strong>Sekcije kroz dan:</strong> Podijeli trening u manje blokove između mijenjanja pelena i uspavljivanja.</li>
              <li><strong>XP Bodovi & Trgovina Nagrada:</strong> Zarađuj XP za potvrđene treninge, Tata Mode sesije i tjedne bonuse, napreduj kroz levele i troši dostupne bodove u XP Shopu.</li>
            </ul>
          </div>

          {/* Section 2 */}
          <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-2xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
              <ShieldAlert className="w-4 h-4" />
              <span>Spine & Hip Resilience + Gornja leđa bez sprava</span>
            </div>
            <p className="text-emerald-200/90">
              Protokol je prilagođen očuvanju kukova, stopala i neutralne kralježnice (remisija bez akutne upale), uz pojačan rad na gornjim leđima:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
              <div className="bg-slate-950/80 p-2.5 rounded-xl border border-emerald-500/20">
                <strong className="text-emerald-300 block">Dead Bug, Bird Dog & Side Plank:</strong>
                Neutralna kralježnica i stabilnost SI zglobova bez aksijalnog stresa.
              </div>
              <div className="bg-slate-950/80 p-2.5 rounded-xl border border-emerald-500/20">
                <strong className="text-emerald-300 block">Wall Angels, Y-W & Veslanje ručnikom:</strong>
                Jačaju romboide, srednji/donji trapez i stražnje rame bez zgibova i sprava.
              </div>
              <div className="bg-slate-950/80 p-2.5 rounded-xl border border-emerald-500/20">
                <strong className="text-emerald-300 block">Prilagođeni Split Squat & Step-up:</strong>
                Kontrola koljena i kvadricepsa uz neutralan kut desnog kuka i oslonac na zid.
              </div>
              <div className="bg-slate-950/80 p-2.5 rounded-xl border border-emerald-500/20">
                <strong className="text-emerald-300 block">Tibialis Raise & Glute Bridge:</strong>
                Snaga prednje potkoljenice, kontrola stopala i rasterećenje donjih leđa.
              </div>
            </div>
          </div>

          {/* Section 3: Schedule Engine & Automatski Mjesečni Benchmark */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2">
            <div className="flex items-center gap-2 text-sky-400 font-bold text-sm">
              <Sparkles className="w-4 h-4" />
              <span>Dvotjedni raspored & Mjesečni Benchmark (Zelena zona)</span>
            </div>
            <p className="text-slate-300">
              Schedule Engine u ponoć po <strong>Zagrebačkom vremenu (Europe/Zagreb)</strong> balansira snagu (guranje + gornja leđa), kardio i mobilnost, a jednom mjesečno automatski ubacuje Benchmark test (isključivo na Zeleni dan):
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <span className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg text-amber-300 font-semibold">
                EMOM 16 min & Piramida Snage
              </span>
              <span className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg text-emerald-300 font-semibold">
                Spine & Hip Resilience
              </span>
              <span className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg text-sky-300 font-semibold">
                Izometrija (Ručnik & Zid)
              </span>
              <span className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg text-purple-300 font-semibold">
                Animal Flow & Shadow Boxing
              </span>
              <span className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg text-rose-300 font-semibold">
                Izazovi (10k koraka / Dead Bug)
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-slate-800 shrink-0">
          <button
            onClick={onClose}
            className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors"
          >
            Razumijem, spreman sam za trening! 💪
          </button>
        </div>
      </div>
    </div>
  );
};
