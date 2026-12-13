import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Coins,
  Flame,
  Home,
  Keyboard,
  Lock,
  MousePointerClick,
  Pause,
  Play,
  RotateCcw,
  ShoppingBag,
  Timer,
  Trophy,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { GameEngine, GamePhase, GameStats } from "./game/engine";
import {
  LeaderboardRow,
  YandexPlayer,
  YandexSDK,
  gameplayStart,
  gameplayStop,
  getYandexLang,
  getYandexPlayer,
  initYandex,
  isPlayerAuthorized,
  loadCloudBest,
  loadLeaderboardTop,
  notifyGameReady,
  saveCloudBest,
  saveScore,
  showInterstitial,
  showRewardedVideo,
} from "./game/yandex";
import { Lang, fmtNum, translations } from "./i18n";
import { COLORS, SHIPS, ShipId, ShopState, TRAILS, TrailId, isOwned, loadShop, saveShop } from "./shop";

const RETRY_AD_KEY = "neon-overdrive-retry-clicks";

const fmtTime = (t: number) => {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const ysdkRef = useRef<YandexSDK | null>(null);
  const playerRef = useRef<YandexPlayer | null>(null);
  const authorizedRef = useRef(false);
  const retryClicksMemRef = useRef(0);
  const watchdogRef = useRef<number | null>(null);
  const adRequestSeqRef = useRef(0);
  const adBusyRef = useRef(false);
  const adPausedRef = useRef(false);
  const countdownRef = useRef(0);
  const shopOpenRef = useRef(false);

  const [lang, setLang] = useState<Lang>("ru");
  const t = translations[lang];
  const fmt = (n: number) => fmtNum(n, lang);

  const [phase, setPhase] = useState<GamePhase>("menu");
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [mult, setMult] = useState(1);
  const [level, setLevel] = useState(1);
  const [best, setBest] = useState(0);
  const [stats, setStats] = useState<GameStats | null>(null);
  const [muted, setMuted] = useState(false);
  const [banner, setBanner] = useState<number | null>(null);
  const [hint, setHint] = useState(false);
  const [adBusy, setAdBusy] = useState(false);
  const [adPaused, setAdPaused] = useState(false);
  const [countdown, setCountdown] = useState(0);

  const [coins, setCoins] = useState(0);
  const [shop, setShopState] = useState<ShopState>(() => loadShop());
  const [shopOpen, setShopOpen] = useState(false);
  const [shopTab, setShopTab] = useState<"ship" | "trail" | "color">("ship");
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);

  useEffect(() => {
    shopOpenRef.current = shopOpen;
  }, [shopOpen]);

  const applyShop = useCallback((next: ShopState) => {
    setShopState(next);
    saveShop(next);
    engineRef.current?.setCosmetics({
      ship: next.ship,
      trail: next.trail,
      shipColor: next.shipColor,
      trailColor: next.trailColor,
    });
  }, []);

  /* ---------- инициализация движка ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new GameEngine(canvas, {
      onPhase: setPhase,
      onScore: (s, c, m) => {
        setScore(s);
        setCombo(c);
        setMult(m);
      },
      onLevel: (l) => {
        setLevel(l);
        if (l > 1) setBanner(l);
      },
      onGameOver: (st) => {
        setStats(st);
        setBest(st.best);
      },
      onCoins: setCoins,
      onCountdown: (n) => {
        countdownRef.current = n;
        setCountdown(n);
      },
    });
    engineRef.current = engine;
    setBest(engine.getBest());
    setCoins(engine.getCoins());
    setMuted(engine.audio.isMuted);
    const savedShop = loadShop();
    engine.setCosmetics({
      ship: savedShop.ship,
      trail: savedShop.trail,
      shipColor: savedShop.shipColor,
      trailColor: savedShop.trailColor,
    });
    initYandex().then(async (sdk) => {
      ysdkRef.current = sdk;

      // GRA (п.1.19): сигналим готовность только после того, как браузер
      // реально отрисовал кадр с интерфейсом (меню уже на экране и
      // доступно для взаимодействия) — двойной rAF гарантирует, что
      // как минимум один paint уже прошёл, независимо от того, когда
      // именно ответил SDK.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => notifyGameReady(sdk));
      });

      const l = getYandexLang(sdk);
      setLang(l);
      engine.setLang(l);

      void loadLeaderboardTop(sdk).then(setLeaderboard);

      const player = await getYandexPlayer(sdk);
      playerRef.current = player;
      const authorized = isPlayerAuthorized(player);
      authorizedRef.current = authorized;

      if (authorized) {
        const cloudBest = await loadCloudBest(player);
        const localBest = engine.getBest();
        const merged = Math.max(cloudBest ?? 0, localBest);
        engine.setBest(merged);
        setBest(merged);
        // если в облаке значение отставало от локального — подтягиваем его туда
        if ((cloudBest ?? 0) < merged) void saveCloudBest(player, merged);
      }
    });
    return () => {
      adRequestSeqRef.current += 1;
      if (watchdogRef.current !== null) {
        window.clearTimeout(watchdogRef.current);
        watchdogRef.current = null;
      }
      engine.dispose();
    };
  }, []);

  /* ---------- авто-скрытие баннера ---------- */
  useEffect(() => {
    if (banner === null) return;
    const id = setTimeout(() => setBanner(null), 1700);
    return () => clearTimeout(id);
  }, [banner]);

  /* ---------- подсказка в начале забега ---------- */
  useEffect(() => {
    if (phase === "playing") {
      setHint(true);
      const id = setTimeout(() => setHint(false), 4200);
      return () => clearTimeout(id);
    }
    setHint(false);
    return undefined;
  }, [phase]);

  /* ---------- Яндекс: gameplay API + лидерборды (без автопоказа рекламы) ---------- */
  useEffect(() => {
    if (phase === "playing") {
      gameplayStart(ysdkRef.current);
    }
    if (phase === "paused" || phase === "countdown" || phase === "gameover") {
      gameplayStop(ysdkRef.current);
    }
    if (phase === "gameover" && stats) {
      void saveScore(ysdkRef.current, stats.best).then(() => {
        void loadLeaderboardTop(ysdkRef.current).then(setLeaderboard);
      });
      if (stats.isNewBest && authorizedRef.current) {
        void saveCloudBest(playerRef.current, stats.best);
      }
    }
  }, [phase, stats]);

  /* ---------- Блокировка контекстного меню браузера ---------- */
  useEffect(() => {
    const block = (e: Event) => e.preventDefault();
    document.addEventListener("contextmenu", block);
    return () => document.removeEventListener("contextmenu", block);
  }, []);

  /* ---------- действия ---------- */
  const play = useCallback(() => engineRef.current?.startGame(), []);
  const resume = useCallback(() => engineRef.current?.resume(), []);
  const toMenu = useCallback(() => engineRef.current?.toMenu(), []);
  const toggleMute = useCallback(() => {
    const e = engineRef.current;
    if (!e) return;
    const v = !e.audio.isMuted;
    e.audio.start();
    e.audio.setMuted(v);
    setMuted(v);
  }, []);
  const clickUi = useCallback(() => engineRef.current?.audio.ui(), []);

  const nextRetryClickCount = useCallback(() => {
    let next = retryClicksMemRef.current;
    try {
      const saved = Number(localStorage.getItem(RETRY_AD_KEY) || "0");
      if (Number.isFinite(saved) && saved >= 0) next = Math.max(next, saved);
    } catch {
      /* ignore */
    }
    next += 1;
    retryClicksMemRef.current = next;
    try {
      localStorage.setItem(RETRY_AD_KEY, String(next));
    } catch {
      /* ignore */
    }
    return next;
  }, []);

  const handleTryAgainClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (adBusyRef.current || adPausedRef.current || countdownRef.current > 0) return;
      const engine = engineRef.current;
      if (!engine) return;

      // Клавиатурная активация (Space/Enter по кнопке в фокусе) не увеличивает счётчик и не вызывает рекламу
      if (e.detail === 0) {
        clickUi();
        engine.startGame();
        return;
      }

      const clickNumber = nextRetryClickCount();
      if (clickNumber % 3 !== 0) {
        clickUi();
        engine.startGame();
        return;
      }

      // На каждое 3-е прямое нажатие «Ещё раз»: стопаем звук и игру до запроса рекламы
      const reqId = ++adRequestSeqRef.current;
      adBusyRef.current = true;
      setAdBusy(true);
      adPausedRef.current = true;
      setAdPaused(true);
      engine.setAdPaused(true);
      gameplayStop(ysdkRef.current);

      let opened = false;
      let timedOut = false;
      let settled = false;

      const clearWatchdog = () => {
        if (watchdogRef.current !== null) {
          window.clearTimeout(watchdogRef.current);
          watchdogRef.current = null;
        }
      };

      const clearAdFlags = () => {
        adBusyRef.current = false;
        setAdBusy(false);
        adPausedRef.current = false;
        setAdPaused(false);
        engine.setAdPaused(false);
      };

      // Таймаут 2 сек действует, только пока opened === false
      watchdogRef.current = window.setTimeout(() => {
        watchdogRef.current = null;
        if (reqId !== adRequestSeqRef.current || opened || settled) return;
        timedOut = true;
        settled = true;
        clearAdFlags();
        engine.startPaused();
      }, 2000);

      const finishAd = () => {
        if (reqId !== adRequestSeqRef.current) return;
        clearWatchdog();
        clearAdFlags();
        if (settled) return;
        settled = true;
        if (opened) {
          engine.startPaused();
        } else if (!timedOut) {
          engine.startGame();
        }
      };

      showInterstitial(ysdkRef.current, {
        onOpen: () => {
          if (reqId !== adRequestSeqRef.current) return;
          clearWatchdog();
          opened = true;
          adPausedRef.current = true;
          setAdPaused(true);
          engine.setAdPaused(true);
          if (engine.phase === "playing" || engine.phase === "countdown" || engine.phase === "paused") {
            gameplayStop(ysdkRef.current);
          }
        },
        onClose: () => finishAd(),
        onError: () => finishAd(),
        onOffline: () => finishAd(),
      });
    },
    [clickUi, nextRetryClickCount],
  );

  /* ---------- клавиатура (по event.code, независимо от раскладки) ---------- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
      }
      if (adBusyRef.current || adPausedRef.current || countdownRef.current > 0) {
        if (e.code === "ArrowUp") e.preventDefault();
        return;
      }
      const eng = engineRef.current;
      if (!eng) return;

      if (e.code === "Space" || e.code === "ArrowUp") {
        e.preventDefault();
        if (e.repeat || shopOpenRef.current) return;
        if (eng.phase === "menu") eng.startGame();
        else if (eng.phase === "playing") eng.flip();
        else if (eng.phase === "paused") eng.resume();
        else if (eng.phase === "gameover") eng.startGame();
      }
      if (e.code === "KeyR" && !e.repeat && !shopOpenRef.current && (eng.phase === "gameover" || eng.phase === "playing")) {
        eng.startGame();
      }
      if ((e.code === "KeyP" || e.code === "Escape") && !e.repeat) {
        if (shopOpenRef.current && e.code === "Escape") {
          setShopOpen(false);
        } else if (eng.phase === "playing") {
          eng.pause();
        } else if (eng.phase === "paused") {
          eng.resume();
        }
      }
      if (e.code === "KeyM" && !e.repeat) toggleMute();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [toggleMute]);

  const shipLabel = (id: ShipId) =>
    id === "circle" ? t.shipCircle : id === "star" ? t.shipStar : id === "diamond" ? t.shipDiamond : id === "smile" ? t.shipSmile : t.shipClassic;
  const trailLabel = (id: TrailId) =>
    id === "fade" ? t.trailFade : id === "dash" ? t.trailDash : id === "dotted" ? t.trailDotted : id === "ribbon" ? t.trailRibbon : t.trailGlow;

  const selectOrBuy = (category: "ship" | "trail", id: string, price: number) => {
    const key = `${category}:${id}`;
    clickUi();
    if (isOwned(shop, key)) {
      applyShop({ ...shop, [category]: id } as ShopState);
      return;
    }
    if (coins >= price && engineRef.current?.spendCoins(price)) {
      applyShop({ ...shop, owned: [...shop.owned, key], [category]: id } as ShopState);
    }
  };

  const unlockViaAd = (category: "ship" | "trail", id: string) => {
    clickUi();
    showRewardedVideo(ysdkRef.current, (rewarded) => {
      if (!rewarded) return;
      const key = `${category}:${id}`;
      applyShop({ ...shop, owned: [...shop.owned, key], [category]: id } as ShopState);
    });
  };

  const setColor = (target: "ship" | "trail", hue: number | null) => {
    clickUi();
    applyShop({ ...shop, [target === "ship" ? "shipColor" : "trailColor"]: hue } as ShopState);
  };

  const inRun = phase === "playing" || phase === "countdown" || phase === "dying" || phase === "paused";
  const inputLocked = adBusy || adPaused || countdown > 0;

  const leaderboardPanel = (
    <div className="fade-up panel w-full max-w-md shrink-0 rounded-2xl p-4 text-left xl:w-52">
      <div className="flex items-center gap-2 text-xs font-bold tracking-widest text-white/70">
        <Trophy size={14} className="text-neon-yellow" /> {t.leaders}
      </div>
      {leaderboard.length === 0 ? (
        <div className="mt-3 text-xs text-white/40">{t.leadersEmpty}</div>
      ) : (
        <div className="mt-3 flex flex-col gap-1.5">
          {leaderboard.slice(0, 10).map((row) => (
            <div key={row.rank} className="flex items-center justify-between gap-2 text-xs text-white/80">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="w-4 shrink-0 text-white/45">{row.rank}</span>
                <span className="truncate">{row.name}</span>
              </span>
              <span className="shrink-0 font-bold tabular-nums text-neon-cyan">{fmt(row.score)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#05010d] font-display">
      {/* КАНВАС */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 block h-full w-full"
        style={{ touchAction: "none" }}
        onPointerDown={(e) => {
          e.preventDefault();
          if (adBusyRef.current || adPausedRef.current || countdownRef.current > 0) return;
          engineRef.current?.flip();
        }}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* пост-эффекты */}
      <div className="vignette pointer-events-none absolute inset-0" />
      <div className="scanlines pointer-events-none absolute inset-0 opacity-70" />

      {/* ============ HUD ============ */}
      {inRun && (
        <div className="pointer-events-none absolute inset-0 z-10">
          {/* верхняя панель */}
          <div className="safe-area-hud flex items-start justify-between gap-2 sm:gap-4 sm:p-6">
            <div className="fade-up min-w-0 shrink">
              <div className="text-[10px] tracking-[0.3em] text-white/50">{t.score}</div>
              <div className="text-glow-pink text-2xl font-extrabold tabular-nums sm:text-4xl">
                {fmt(score)}
              </div>
              <div className="mt-1 flex items-center gap-1 text-[11px] text-white/45">
                <Trophy size={12} className="shrink-0 text-neon-yellow" />
                <span className="tabular-nums">{fmt(Math.max(best, score))}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-[11px] text-white/45">
                <Coins size={12} className="shrink-0 text-neon-yellow" />
                <span className="tabular-nums">{fmt(coins)}</span>
              </div>
            </div>

            {/* комбо */}
            <div className="flex shrink-0 flex-col items-center pt-1">
              {combo >= 2 && (
                <div key={combo} className="hud-pop flex flex-col items-center">
                  <div
                    className={`flex items-center gap-1.5 text-xl font-black sm:text-3xl ${mult >= 4 ? "text-neon-yellow" : "text-neon-cyan"
                      }`}
                    style={{
                      textShadow: `0 0 18px ${mult >= 4 ? "rgba(255,209,102,.8)" : "rgba(33,230,247,.8)"}`,
                    }}
                  >
                    {mult >= 3 && <Flame size={20} className={mult >= 4 ? "text-neon-yellow" : "text-neon-cyan"} />}
                    ×{mult}
                  </div>
                  <div className="text-[10px] tracking-[0.25em] text-white/50">{t.combo(combo)}</div>
                </div>
              )}
            </div>

            <div className="pointer-events-auto flex shrink-0 flex-col items-end gap-2">
              <div className="fade-up flex items-center gap-1.5 sm:gap-2">
                <div className="panel rounded-xl px-2.5 py-1.5 text-[11px] font-bold tracking-widest text-white/80 sm:px-3 sm:text-xs">
                  {t.lvl(level)}
                </div>
                <button
                  disabled={inputLocked}
                  onClick={() => {
                    if (inputLocked) return;
                    clickUi();
                    phase === "playing" ? engineRef.current?.pause() : engineRef.current?.resume();
                  }}
                  className="neon-btn neon-btn-ghost rounded-xl p-2.5 text-white/85 disabled:pointer-events-none disabled:opacity-50"
                  aria-label={t.pause}
                >
                  {phase === "paused" ? <Play size={18} /> : <Pause size={18} />}
                </button>
                <button
                  disabled={inputLocked}
                  onClick={toggleMute}
                  className="neon-btn neon-btn-ghost rounded-xl p-2.5 text-white/85 disabled:pointer-events-none disabled:opacity-50"
                  aria-label={t.sound}
                >
                  {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
              </div>
            </div>
          </div>

          {/* подсказка */}
          {hint && phase === "playing" && (
            <div className="safe-area-hint absolute inset-x-0 flex justify-center">
              <div className="flex max-w-full items-center gap-2.5 rounded-full border border-white/15 bg-black/40 px-4 py-2 text-center text-xs text-white/80 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-2.5 sm:text-sm">
                <MousePointerClick size={16} className="shrink-0 text-neon-cyan" />
                <span>{t.hint}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* баннер уровня */}
      {banner !== null && inRun && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4">
          <div key={banner} className="banner-anim text-center">
            <div className="text-3xl font-black tracking-widest text-white sm:text-6xl" style={{ textShadow: "0 0 30px rgba(255,255,255,.7), 0 0 80px rgba(123,46,255,.6)" }}>
              {t.levelBanner(banner)}
            </div>
            <div className="mt-2 text-xs tracking-[0.35em] text-neon-cyan text-glow-cyan sm:text-sm">{t.speedRising}</div>
          </div>
        </div>
      )}

      {/* ============ МЕНЮ ============ */}
      {phase === "menu" && (
        <>
          {/* затемнение за контентом меню для читаемости */}
          <div
            className="pointer-events-none absolute inset-0 z-20"
            style={{
              background:
                "radial-gradient(ellipse 75% 70% at 50% 50%, rgba(3,0,10,0.72) 0%, rgba(3,0,10,0.35) 55%, transparent 100%)",
            }}
          />
          <div className="safe-area-pad absolute inset-0 z-20 overflow-x-hidden overflow-y-auto overscroll-contain">
            <div className="relative mx-auto flex min-h-full w-full max-w-6xl flex-col items-center justify-center gap-6 py-2 xl:flex-row xl:items-center xl:gap-8">
              <div className="order-2 w-full max-w-md xl:order-1 xl:w-52 xl:shrink-0">
                {leaderboardPanel}
              </div>

              <div className="float-slow order-1 relative flex w-full max-w-xl flex-col items-center text-center xl:order-2">
                <div className="fade-up mb-2 max-w-full rounded-full border border-white/10 bg-black/40 px-4 py-1 text-[10px] font-medium tracking-[0.35em] text-white/75 backdrop-blur-md sm:mb-3 sm:px-5 sm:py-1.5 sm:text-[11px] sm:tracking-[0.5em]">
                  {t.menuTag}
                </div>
                <h1
                  className="fade-up title-grad max-w-full text-[clamp(1.25rem,min(9.5vw,8.5vh),4.5rem)] leading-[1.04] font-black tracking-tight"
                  style={{ animationDelay: "0.08s" }}
                >
                  {t.titleLine1}
                  <br />
                  {t.titleLine2}
                </h1>
              <p
                className="fade-up mt-3 max-w-md rounded-2xl border border-white/10 bg-black/45 px-4 py-2.5 text-xs leading-relaxed text-white/85 backdrop-blur-md sm:mt-5 sm:px-6 sm:py-3.5 sm:text-sm"
                style={{ animationDelay: "0.16s" }}
              >
                {t.description}
              </p>

              <div className="fade-up mt-3 flex flex-wrap items-center justify-center gap-2 sm:mt-4" style={{ animationDelay: "0.22s" }}>
                {best > 0 && (
                  <div className="flex items-center gap-1.5 rounded-full border border-neon-yellow/30 bg-black/45 px-3.5 py-1.5 text-xs text-white/85 backdrop-blur-md sm:gap-2 sm:px-5 sm:py-2 sm:text-sm">
                    <Trophy size={15} className="text-neon-yellow" />
                    {t.bestLabel} <span className="font-bold text-neon-yellow tabular-nums">{fmt(best)}</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-3.5 py-1.5 text-xs text-white/85 backdrop-blur-md sm:gap-2 sm:px-5 sm:py-2 sm:text-sm">
                  <Coins size={15} className="text-neon-yellow" />
                  <span className="font-bold tabular-nums">{fmt(coins)}</span>
                </div>
                <button
                  disabled={inputLocked}
                  onClick={() => {
                    if (inputLocked) return;
                    clickUi();
                    setShopOpen(true);
                  }}
                  className="neon-btn neon-btn-ghost flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold text-white/85 disabled:pointer-events-none disabled:opacity-50 sm:gap-2 sm:px-5 sm:py-2 sm:text-sm"
                >
                  <ShoppingBag size={15} /> {t.shop}
                </button>
              </div>

              <button
                disabled={inputLocked}
                onClick={() => {
                  if (inputLocked) return;
                  play();
                }}
                className="neon-btn neon-btn-pink fade-up mt-4 rounded-2xl px-10 py-3.5 text-lg font-black tracking-[0.2em] text-white disabled:pointer-events-none disabled:opacity-50 sm:mt-8 sm:px-20 sm:py-5 sm:text-2xl"
                style={{ animationDelay: "0.3s" }}
              >
                {t.play}
              </button>

              <div className="fade-up mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 rounded-2xl border border-white/10 bg-black/40 px-4 py-2 text-[11px] text-white/70 backdrop-blur-md sm:mt-8 sm:gap-x-6 sm:gap-y-2 sm:px-6 sm:py-3" style={{ animationDelay: "0.38s" }}>
                <span className="flex items-center gap-1.5">
                  <MousePointerClick size={14} className="text-neon-pink" /> {t.controlTap}
                </span>
                <span className="hidden items-center gap-1.5 sm:flex">
                  <Keyboard size={14} className="text-neon-cyan" /> {t.controlSpace}
                </span>
                <span className="hidden items-center gap-1.5 sm:flex">
                  <ArrowUp size={14} className="text-neon-cyan" /> {t.controlArrowUp}
                </span>
                <span className="hidden items-center gap-1.5 sm:flex">
                  <RotateCcw size={14} className="text-neon-violet" /> {t.controlRestart}
                </span>
                <span className="hidden items-center gap-1.5 sm:flex">
                  <Keyboard size={14} className="text-neon-yellow" /> {t.controlMute}
                </span>
              </div>

              <button
                disabled={inputLocked}
                onClick={toggleMute}
                className="neon-btn neon-btn-ghost fade-up mt-3 flex items-center gap-2 rounded-full px-5 py-2 text-[11px] font-bold tracking-widest text-white/85 disabled:pointer-events-none disabled:opacity-50 sm:mt-5 sm:px-6 sm:py-2.5 sm:text-[12px]"
                style={{ animationDelay: "0.44s" }}
                aria-label={t.sound}
              >
                {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                {muted ? t.soundOff : t.soundOn}
              </button>
            </div>

            <div className="hidden xl:order-3 xl:block xl:w-52 xl:shrink-0" aria-hidden="true" />
            </div>
          </div>
        </>
      )}

      {/* ============ ПАУЗА ============ */}
      {phase === "paused" && (
        <div className="safe-area-pad absolute inset-0 z-30 overflow-x-hidden overflow-y-auto overscroll-contain bg-black/50 backdrop-blur-sm">
          <div className="mx-auto flex min-h-full w-full items-center justify-center py-2">
            <div className="panel hud-pop my-auto flex w-full max-w-sm flex-col items-center rounded-3xl p-6 text-center sm:p-8">
              <div className="text-2xl font-black tracking-[0.25em] text-white sm:text-3xl">{t.paused}</div>
              <div className="mt-2 text-xs text-white/50">{t.pausedHint}</div>
              <button
                disabled={inputLocked}
                onClick={() => {
                  if (inputLocked) return;
                  clickUi();
                  resume();
                }}
                className="neon-btn neon-btn-cyan mt-6 flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-4 text-lg font-bold disabled:pointer-events-none disabled:opacity-50 sm:mt-7"
              >
                <Play size={20} /> {t.resume}
              </button>
              <button
                disabled={inputLocked}
                onClick={() => {
                  if (inputLocked) return;
                  clickUi();
                  setShopOpen(true);
                }}
                className="neon-btn neon-btn-ghost mt-3 flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-3.5 text-sm font-bold text-white/80 disabled:pointer-events-none disabled:opacity-50"
              >
                <ShoppingBag size={18} /> {t.shop}
              </button>
              <button
                disabled={inputLocked}
                onClick={() => {
                  if (inputLocked) return;
                  clickUi();
                  toMenu();
                }}
                className="neon-btn neon-btn-ghost mt-3 flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-3.5 text-sm font-bold text-white/80 disabled:pointer-events-none disabled:opacity-50"
              >
                <Home size={18} /> {t.toMenu}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============ ОТСЧЁТ 3-2-1 ============ */}
      {phase === "countdown" && countdown > 0 && (
        <div
          className="safe-area-pad pointer-events-auto absolute inset-0 z-30 flex items-center justify-center bg-black/35 backdrop-blur-[2px]"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <div
            key={countdown}
            className="countdown-pop text-glow-cyan text-7xl font-black tabular-nums text-neon-cyan sm:text-8xl"
          >
            {countdown}
          </div>
        </div>
      )}

      {/* ============ GAME OVER ============ */}
      {phase === "gameover" && stats && (
        <div className="safe-area-pad absolute inset-0 z-30 overflow-x-hidden overflow-y-auto overscroll-contain bg-black/40">
          <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col items-center justify-center gap-5 py-2 xl:flex-row xl:items-center xl:gap-8">
            <div className="order-2 w-full max-w-md xl:order-1 xl:w-52 xl:shrink-0">
              {leaderboardPanel}
            </div>

            <div className="panel hud-pop order-1 flex w-full max-w-md flex-col items-center rounded-3xl p-4 text-center sm:p-9 xl:order-2">
              <div className="glitch text-2xl font-black tracking-wider text-[#ff2e5c] sm:text-5xl">
                {t.boom}
              </div>
              <div className="mt-0.5 text-[11px] tracking-[0.28em] text-white/45 sm:mt-2 sm:text-xs sm:tracking-[0.3em]">{t.orbitLost}</div>

              {stats.isNewBest && (
                <div className="rec-pulse mt-2 flex items-center gap-1.5 rounded-full border border-neon-yellow/50 bg-neon-yellow/10 px-3.5 py-1 text-xs font-bold text-neon-yellow sm:mt-5 sm:gap-2 sm:px-5 sm:py-2 sm:text-sm">
                  <Trophy size={14} /> {t.newBest}
                </div>
              )}

              <div className="mt-2.5 w-full sm:mt-6">
                <div className="text-[10px] tracking-[0.3em] text-white/45">{t.finalScore}</div>
                <div className="text-glow-pink text-3xl font-black tabular-nums sm:text-5xl">{fmt(stats.score)}</div>
              </div>

              <div className="mt-2.5 grid w-full grid-cols-2 gap-1.5 text-left sm:mt-6 sm:gap-2.5">
                {[
                  { icon: Trophy, label: t.statBest, value: fmt(stats.best), color: "text-neon-yellow" },
                  { icon: Flame, label: t.statMaxCombo, value: `×${stats.maxCombo}`, color: "text-neon-cyan" },
                  { icon: Zap, label: t.statEnergy, value: String(stats.orbs), color: "text-neon-cyan" },
                  { icon: Timer, label: t.statTime, value: fmtTime(stats.time), color: "text-neon-violet" },
                ].map(({ icon: Icon, label, value, color }) => (
                  <div key={label} className="rounded-xl border border-white/10 bg-white/[0.04] p-2 sm:rounded-2xl sm:p-3">
                    <div className="flex items-center gap-1.5 text-[10px] tracking-widest text-white/40">
                      <Icon size={12} className={`shrink-0 ${color}`} />
                      <span className="truncate">{label}</span>
                    </div>
                    <div className="mt-0.5 text-sm font-bold tabular-nums sm:mt-1 sm:text-lg">{value}</div>
                  </div>
                ))}
              </div>

              <div className="mt-1.5 w-full rounded-xl border border-white/10 bg-white/[0.04] p-2 text-left sm:mt-3 sm:rounded-2xl sm:p-3">
                <div className="text-[10px] tracking-widest text-white/40">{t.closeCalls}</div>
                <div className="mt-0.5 text-sm font-bold sm:mt-1 sm:text-lg">{t.grazes(stats.grazes, stats.level)}</div>
              </div>

              <button
                disabled={inputLocked}
                onClick={handleTryAgainClick}
                className="neon-btn neon-btn-pink mt-3 flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-black tracking-widest disabled:pointer-events-none disabled:opacity-50 sm:mt-7 sm:px-6 sm:py-4 sm:text-lg"
              >
                <RotateCcw size={18} /> {t.tryAgain}
              </button>
              <div className="mt-2 grid w-full grid-cols-2 gap-2 sm:mt-3 sm:grid-cols-1 sm:gap-2.5">
                <button
                  disabled={inputLocked}
                  onClick={() => {
                    if (inputLocked) return;
                    clickUi();
                    toMenu();
                  }}
                  className="neon-btn neon-btn-ghost flex w-full items-center justify-center gap-1.5 rounded-2xl px-3 py-2.5 text-xs font-bold text-white/80 disabled:pointer-events-none disabled:opacity-50 sm:gap-2 sm:px-6 sm:py-3.5 sm:text-sm"
                >
                  <Home size={16} /> <span className="truncate">{t.toMenu}</span>
                </button>
                <button
                  disabled={inputLocked}
                  onClick={() => {
                    if (inputLocked) return;
                    clickUi();
                    setShopOpen(true);
                  }}
                  className="neon-btn neon-btn-ghost flex w-full items-center justify-center gap-1.5 rounded-2xl px-3 py-2.5 text-xs font-bold text-white/80 disabled:pointer-events-none disabled:opacity-50 sm:gap-2 sm:px-6 sm:py-3.5 sm:text-sm"
                >
                  <ShoppingBag size={16} /> <span className="truncate">{t.shop}</span>
                </button>
              </div>
              <div className="mt-3 hidden text-[10px] text-white/35 sm:mt-4 sm:block">{t.quickRestart}</div>
            </div>

            <div className="hidden xl:order-3 xl:block xl:w-52 xl:shrink-0" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* ============ МАГАЗИН ============ */}
      {shopOpen && (
        <div className="safe-area-pad absolute inset-0 z-40 overflow-x-hidden overflow-y-auto overscroll-contain bg-black/60 backdrop-blur-sm">
          <div className="mx-auto flex h-full w-full items-center justify-center py-1">
            <div className="panel hud-pop shop-modal my-auto flex w-full max-w-lg flex-col rounded-3xl p-5 sm:p-7">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-lg font-black tracking-widest text-white sm:text-xl">
                  <ShoppingBag size={20} /> {t.shop}
                </div>
                <div className="flex items-center gap-2 sm:gap-3">
                  <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-3 py-1 text-sm text-white/85">
                    <Coins size={14} className="text-neon-yellow" />
                    <span className="font-bold tabular-nums">{fmt(coins)}</span>
                  </div>
                  <button
                    disabled={inputLocked}
                    onClick={() => {
                      if (inputLocked) return;
                      clickUi();
                      setShopOpen(false);
                    }}
                    className="neon-btn neon-btn-ghost rounded-xl p-2 text-white/80 disabled:pointer-events-none disabled:opacity-50"
                    aria-label={t.close}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

            {/* вкладки */}
            <div className="mt-4 flex gap-2">
              {(["ship", "trail", "color"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => {
                    clickUi();
                    setShopTab(tab);
                  }}
                  className={`neon-btn flex-1 rounded-xl py-2 text-xs font-bold tracking-widest ${shopTab === tab ? "neon-btn-cyan" : "neon-btn-ghost text-white/70"
                    }`}
                >
                  {tab === "ship" ? t.shopTabShip : tab === "trail" ? t.shopTabTrail : t.shopTabColor}
                </button>
              ))}
            </div>

            <div className="mt-4 flex-1 overflow-y-auto pr-1">
              {/* корабли */}
              {shopTab === "ship" && (
                <div className="grid grid-cols-2 items-stretch gap-2.5">
                  {SHIPS.map((item) => {
                    const key = `ship:${item.id}`;
                    const owned = isOwned(shop, key);
                    const active = shop.ship === item.id;
                    return (
                      <div key={item.id} className="flex h-full flex-col rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-left">
                        <div className="text-sm font-bold text-white/90">{shipLabel(item.id)}</div>
                        <div className="mt-1 text-[11px] text-white/45">
                          {item.price === 0 ? "—" : `${item.price} ${t.coins.toLowerCase()}`}
                        </div>
                        <div className="mt-auto pt-2">
                          <button
                            onClick={() => selectOrBuy("ship", item.id, item.price)}
                            disabled={active}
                            className={`neon-btn w-full rounded-lg py-1.5 text-[11px] font-bold ${active ? "neon-btn-cyan" : owned ? "neon-btn-ghost" : "neon-btn-pink"
                              }`}
                          >
                            {active ? t.equipped : owned ? t.select : `${t.buy} · ${item.price}`}
                          </button>
                          {!owned && coins < item.price && (
                            <button
                              onClick={() => unlockViaAd("ship", item.id)}
                              className="neon-btn neon-btn-ghost mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg py-1.5 text-[10px] font-bold text-white/70"
                            >
                              <Lock size={11} /> {t.watchAdUnlock}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* следы */}
              {shopTab === "trail" && (
                <div className="grid grid-cols-2 items-stretch gap-2.5">
                  {TRAILS.map((item) => {
                    const key = `trail:${item.id}`;
                    const owned = isOwned(shop, key);
                    const active = shop.trail === item.id;
                    return (
                      <div key={item.id} className="flex h-full flex-col rounded-2xl border border-white/10 bg-white/[0.04] p-3 text-left">
                        <div className="text-sm font-bold text-white/90">{trailLabel(item.id)}</div>
                        <div className="mt-1 text-[11px] text-white/45">
                          {item.price === 0 ? "—" : `${item.price} ${t.coins.toLowerCase()}`}
                        </div>
                        <div className="mt-auto pt-2">
                          <button
                            onClick={() => selectOrBuy("trail", item.id, item.price)}
                            disabled={active}
                            className={`neon-btn w-full rounded-lg py-1.5 text-[11px] font-bold ${active ? "neon-btn-cyan" : owned ? "neon-btn-ghost" : "neon-btn-pink"
                              }`}
                          >
                            {active ? t.equipped : owned ? t.select : `${t.buy} · ${item.price}`}
                          </button>
                          {!owned && coins < item.price && (
                            <button
                              onClick={() => unlockViaAd("trail", item.id)}
                              className="neon-btn neon-btn-ghost mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg py-1.5 text-[10px] font-bold text-white/70"
                            >
                              <Lock size={11} /> {t.watchAdUnlock}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* цвета — отдельно для корабля и следа, все бесплатные */}
              {shopTab === "color" && (
                <div className="flex flex-col gap-5">
                  <div>
                    <div className="text-xs font-bold tracking-widest text-white/60">{t.shipColorLabel}</div>
                    <div className="mt-2 flex flex-wrap gap-2.5">
                      {COLORS.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => setColor("ship", c.hue)}
                          aria-label={c.id}
                          className="h-9 w-9 rounded-full border-2 transition-transform active:scale-90"
                          style={{
                            background: `hsl(${c.hue}, 100%, 65%)`,
                            borderColor: shop.shipColor === c.hue ? "#fff" : "rgba(255,255,255,0.15)",
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-bold tracking-widest text-white/60">{t.trailColorLabel}</div>
                    <div className="mt-2 flex flex-wrap gap-2.5">
                      {COLORS.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => setColor("trail", c.hue)}
                          aria-label={c.id}
                          className="h-9 w-9 rounded-full border-2 transition-transform active:scale-90"
                          style={{
                            background: `hsl(${c.hue}, 100%, 65%)`,
                            borderColor: shop.trailColor === c.hue ? "#fff" : "rgba(255,255,255,0.15)",
                          }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* ============ ЩИТ БЛОКИРОВКИ ВВОДА ПРИ РЕКЛАМЕ ============ */}
      {(adBusy || adPaused) && (
        <div
          className="pointer-events-auto absolute inset-0 z-50"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      )}
    </div>
  );
}
