/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ============================================================================
 * 首次啟動引導頁（First-run onboarding）
 * ============================================================================
 * 只在使用者第一次打開時出現。
 *
 * 【★ 為什麼頁數會依身分不同（2026-09-30 使用者指定）】
 *   長者需要「一步一步」的教學，年輕人可以一次看完。
 *   所以：
 *     長者（senior）→ 9 頁：介紹／身分／慢性病／性別／教學×3／AI／私隱
 *     其他身分      → 7 頁：介紹／身分／慢性病／性別／教學×1／AI／私隱
 *   ⚠️ 頁數在第 2 頁選完身分之後才會確定 —— 也就是**進度指示的總數會變**。
 *      這是刻意的：把身分放前面，後面的教學才能配合對象調整。
 *      實作上用 `buildSteps()` 依 profileId 算出步驟陣列，並對 step 做夾取，
 *      避免使用者回頭改身分時索引爆掉。
 *
 * 【★ 為什麼私隱條款要跟 AI 模式放在同一頁】
 *   使用者會問「為什麼要連雲端？我的照片會不會外流？」
 *   —— 那正是同一件事。拆成兩頁會讓他按「同意」時不知道自己在同意什麼。
 *
 * 【★ 用字原則（長者版）】
 *   避免容易誤會或太技術的字：
 *     辨識→認出、分析→看、模式→方式、設定→改、上傳→送出去、掃描→拍、儲存→存
 *   保留「AI」「雲端」「營養標示」—— 前兩者是模式名稱，後者印在包裝上，
 *   改了反而對不上。
 *
 * ★ 本頁的每一段文字都必須雙語（章程要求全英文材料，App 也不能例外）。
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Camera,
  Cloud,
  WifiOff,
  ArrowRight,
  ArrowLeft,
  Check,
  HeartPulse,
  AlertTriangle,
  // 第一頁的功能清單圖示（2026-09-30）
  Calendar,
  GraduationCap,
  MessageCircleQuestion,
  SlidersHorizontal,
  // 向下捲動提示（2026-10-02）
  ChevronDown,
  // 健身專區介紹頁（2026-10-02）：與健身專區的分頁用同一組圖示
  Dumbbell,
  Flame,
} from 'lucide-react';
import { AnalysisMode, LearnerProfileId } from '../types';
import { useI18n } from '../i18n/I18nContext';
import { LearnerProfilePicker } from './LearnerProfilePicker';
import { LegalNotice } from './LegalNotice';
import { AnalysisModePicker } from './AnalysisModePicker';
// 語言閘門（2026-09-30）：全流程的第一頁，獨立於編號步驟之外。
import { OnboardingLanguageStep } from './OnboardingLanguageStep';
// 自填病症對話框（2026-10-07 使用者指定）：引導頁與設定頁**共用同一個元件** ——
// 兩邊各寫一份的話，同一個選項在兩個地方會長得不一樣。
import { CustomConditionDialog } from './CustomConditionDialog';
import { PHYSICAL_INDICATORS } from '../data/conditions';
import { conditionName } from '../data/bilingual';

/**
 * ★ 2026-10-02 使用者指定：**刪除有關稱呼、性別的東西**。
 *
 * 原本引導頁第 4 步是「要怎麼稱呼您？」（先生／小姐／不指定），
 * 連帶 `Gender` 型別、`OnboardingResult.gender`、
 * 以及後端的 `buildAddressRule`／`applyHonorific*` 全部移除。
 * 現在流程是：語言閘門 → 介紹 → 身分 → 慢性病與過敏 → 教學 → AI 方式 → 私隱。
 * （長者 8 頁、其他 6 頁 —— 比原本各少 1 頁。）
 */

export interface OnboardingResult {
  profileId: LearnerProfileId;
  /** 使用者選的分析模式（2026-09-30 起為三選一）。 */
  analysisMode: AnalysisMode;
  /** 第 3 頁勾選的慢性病與過敏原（與設定頁共用同一個儲存鍵）。 */
  conditions: string[];
  /**
   * ★ 2026-10-07 新增：第 3 頁自填的病症名稱（空字串＝沒填）。
   *
   * ⚠️ 與 `conditions` 分開傳是刻意的：自填文字**不進** `conditions` 陣列
   *    （那會讓 `VALID_CONDITION_IDS` 的舊版偵測誤判），
   *    而是在 App 端組合成「其他：<文字>」再送出 —— 與設定頁同一套規則。
   */
  customCondition: string;
}

interface OnboardingFlowProps {
  /** 預設身分（通常是 senior） */
  initialProfileId: LearnerProfileId;
  /** 既有的慢性病勾選（重跑引導頁時沿用，不該被清空） */
  initialConditions: string[];
  /** 既有的自填病症（重跑引導頁時沿用，不該被清空） */
  initialCustomCondition: string;
  /** 走完引導時呼叫 */
  onComplete: (result: OnboardingResult) => void;
}

/**
 * 引導頁的步驟識別碼。
 *
 * ⚠️ 用「識別碼」而不是數字：頁數會依身分變動，
 *    寫死 `step === 4` 的話，加一頁就會全部錯位（而且不會報錯）。
 */
type StepId =
  | 'intro'
  | 'profile'
  /** 健身專區介紹：**只有身分＝健身人士**才會出現（2026-10-02 使用者指定） */
  | 'fitnessIntro'
  | 'conditions'
  | 'how1'
  | 'how2'
  | 'how3'
  | 'howAll'
  | 'mode'
  | 'privacy';

/**
 * 依身分決定步驟序列。
 *
 * 【為什麼健身要單獨多一頁】
 *   健身專區只在身分＝健身人士時出現在功能選單裡（其他身分完全看不到）。
 *   如果不在這裡先講，選了健身的人不會知道多了一個專區 ——
 *   它不在原本那六條功能的清單裡，也不會主動跳出來。
 *   ★ 放在**身分頁之後**（2026-10-02 使用者指定）：使用者剛講完自己是健身人士，
 *     這時候講「所以你多了一個專區」因果最清楚。
 *     放到後面的話，中間隔了慢性病與教學，關聯就斷了。
 *
 *   ⚠️ 這個判斷用的是**當下已選的身分**，不是進來時的初始值 ——
 *      使用者可以在身分頁改來改去，改了就要跟著加／減這一頁。
 */
function buildSteps(profileId: LearnerProfileId): StepId[] {
  const head: StepId[] = ['intro', 'profile'];
  if (profileId === 'fitness') head.push('fitnessIntro');
  const rest: StepId[] = ['conditions'];
  const tail: StepId[] = ['mode', 'privacy'];
  return profileId === 'senior'
    ? [...head, ...rest, 'how1', 'how2', 'how3', ...tail]
    : [...head, ...rest, 'howAll', ...tail];
}

/** 教學三步（長者逐頁用，年輕版一次過用同一份內容） */
const HOW_STEPS = ['how1', 'how2', 'how3'] as const;

export const OnboardingFlow: React.FC<OnboardingFlowProps> = ({
  initialProfileId,
  initialConditions,
  initialCustomCondition,
  onComplete,
}) => {
  const { t, language, setLanguage } = useI18n();
  const [step, setStep] = useState(0);
  /**
   * 語言是否已選。
   *
   * ★ 為什麼用獨立的布林值，而不是把 'language' 塞進 `buildSteps()`：
   *   這一頁**不屬於編號流程** —— 它不能顯示「第 N 步，共 M 步」。
   *   理由有兩個（見 `OnboardingLanguageStep.tsx` 的說明）：
   *     ① 選語言之前，進度指示該用哪種語言本身就是錯的
   *     ② 總步數要等選完身分才確定（長者 9／其他 7）
   *   塞進陣列的話，第一頁會變成「第 2 步，共 10 步」，兩邊都錯。
   */
  const [languageChosen, setLanguageChosen] = useState(false);
  const [profileId, setProfileId] = useState<LearnerProfileId>(initialProfileId);
  /** 第 3 頁的勾選（與設定頁共用同一個儲存鍵，由 App 負責存） */
  const [conditions, setConditions] = useState<string[]>(initialConditions);
  /**
   * ★ 2026-10-06：第 3 頁的「其他常見病症」是否展開。**預設收起。**
   *
   * 【為什麼要收】
   *   實測（`npm run measure:onboarding`）：第 3 頁原本就已溢出 2.3 個螢幕，
   *   加上 6 項補充病症後變成 **1996px／640px＝3.1 個螢幕**。
   *   收起來之後，長者要面對的還是原本那 12 項；
   *   真的需要的人點一下就看到全部 —— 比強迫每個人滑過 18 列好。
   *
   * ⚠️ **但已經勾過的人一定要預設展開**：
   *   否則他會看到「其他常見病症」是收起的、以為自己沒勾過，
   *   而實際上勾選還在（`initialConditions`）—— 那等於藏起了他的健康設定。
   */
  const [showOtherConditions, setShowOtherConditions] = useState<boolean>(() =>
    PHYSICAL_INDICATORS.some(
      (c) =>
        c.category === 'other' &&
        c.localRule !== false &&
        initialConditions.includes(c.id)
    )
  );
  /**
   * 分析模式。
   *
   * ⚠️ 預設 `cloud_image`（雲端）—— 這是使用者指定的預設。
   *    但這代表**預設會把照片送出去**，所以模式卡片上的
   *    「離開手機：照片、慢性病史」一定要在選擇當下就看得見。
   */
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('cloud_image');
  /**
   * 是否已勾選「我已閱讀並同意私隱條款與免責聲明」。
   *
   * ⚠️ 預設 **false**，而且沒勾就不能完成引導頁。
   *    條款同意不能預先打勾 —— 預設打勾等於使用者沒看就同意了，
   *    那不是有效的同意。
   */
  const [agreed, setAgreed] = useState(false);
  /** 使用者按了「開始使用」卻還沒勾同意時，才顯示提醒（不一開始就紅字嚇人） */
  const [showAgreeWarning, setShowAgreeWarning] = useState(false);

  /**
   * 向下捲動提示（2026-10-02 使用者要求）。
   *
   * 【為什麼需要】
   *   引導頁有多頁的內容超出手機畫面。而**「下一步」按鈕在捲動容器裡面** ——
   *   也就是說，內容溢出的頁面，使用者**看不到按鈕**，
   *   會以為「這一頁卡住了、按不動」。
   *
   * ⚠️ 數字會隨改動漂移，所以**不要在這裡寫死**。
   *    要最新的實測值請跑 `npm run measure:onboarding <url>`。
   *    （2026-10-06 量到：第 1 頁 972px／第 2 頁 1040px／第 3 頁 1996px，
   *      畫面 640px。第 3 頁的 1996px 是「其他常見病症」展開時的數字；
   *      收合後會明顯變短 —— 該區塊現在預設收起。）
   *
   *   使用者原話：「如果一定要滾動才能展示，可以像一些普通頁面的
   *   新手教學一樣弄一個半透明的向下箭頭方塊作為輔助引導。」
   *
   * 【為什麼是「半透明方塊」而不是一條細線】
   *   長者對細微的視覺線索不敏感。一個有面積、會微微上下浮動的方塊，
   *   比一條 2px 的漸層線更容易被注意到。
   */
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showScrollHint, setShowScrollHint] = useState(false);

  /** 重新判斷「下面還有沒有內容」。捲動、換頁、視窗縮放都要呼叫。 */
  const updateScrollHint = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 留 24px 容差：捲到非常接近底部時就收起來，不要讓它閃來閃去
    const more = el.scrollHeight - el.scrollTop - el.clientHeight > 24;
    setShowScrollHint(more);
  }, []);

  /** 換頁之後重新判斷（新的一頁高度不同）。 */
  useEffect(() => {
    // 換頁時先回到頂端，否則會沿用上一頁的捲動位置
    scrollRef.current?.scrollTo({ top: 0 });
    updateScrollHint();
    // 內容有圖片／字型載入完成後高度會變，所以延後再量一次
    const timer = setTimeout(updateScrollHint, 300);
    return () => clearTimeout(timer);
  }, [step, languageChosen, updateScrollHint]);

  /** 視窗尺寸改變（例如轉橫向）也要重算。 */
  useEffect(() => {
    window.addEventListener('resize', updateScrollHint);
    return () => window.removeEventListener('resize', updateScrollHint);
  }, [updateScrollHint]);

  const steps = buildSteps(profileId);
  /**
   * ⚠️ 夾取：使用者可能回頭把身分從「長者」改成別的，
   *    此時 steps 會從 9 個變 7 個，原本的 step 可能超出範圍。
   *    不夾取就會拿到 undefined → 整頁空白（而且不會報錯）。
   */
  const current = Math.min(step, steps.length - 1);
  const stepId = steps[current];
  const isLast = current === steps.length - 1;

  const finish = () =>
    onComplete({ profileId, analysisMode, conditions, customCondition });

  const toggleCondition = (id: string) =>
    setConditions((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /**
   * ★★ 2026-10-07 使用者指定：**引導頁也要能自填病症**。
   *
   * 【為什麼原本沒有】
   *   引導頁的勾選列只有名稱與勾選框（沒有說明、也沒有輸入框），
   *   所以「其他（自行填寫）」在引導頁只會被列成一個
   *   「勾了卻不能填字、等於什麼都沒做」的選項 ——
   *   那正是本專案最想避免的靜默失效，所以當時刻意排除它。
   *
   * 【現在為什麼可以加】
   *   設定頁的「其他」已經改成**按下去立即彈出對話框**（`CustomConditionDialog`），
   *   引導頁可以直接重用同一個元件 —— 於是「勾了卻沒填」這個狀態不再存在。
   *
   * ⚠️ 位置：使用者指定**獨立一列**（不是收進折疊區）。
   *    代價是這一頁多約 56px；換來的是「清單上沒有我的病」的人一眼就看到出口。
   */
  const [customCondition, setCustomCondition] = useState<string>(initialCustomCondition ?? '');
  const [isCustomDialogOpen, setCustomDialogOpen] = useState(false);

  /**
   * 「其他」那一列被點擊時：未勾 → 先彈對話框問內容；已勾 → 取消勾選。
   * ⚠️ 與設定頁 `App.tsx` 的 `handleConditionRowClick` 同一套行為，
   *    兩邊不一致的話，同一個選項在兩個地方會長得不一樣。
   */
  const handleCustomRowClick = () => {
    if (!conditions.includes('other')) {
      setCustomDialogOpen(true);
      return;
    }
    toggleCondition('other');
  };

  /**
   * 第 3 頁的清單分成三組：
   *   ① `mainChronicItems`  主要慢性病 12 項 —— 直接列出
   *   ② `otherChronicItems` 常見補充病症 6 項 —— **收在「其他常見病症」裡**
   *   ③ `allergenItems`     食物過敏原 4 項 —— 直接列出（後果等級完全不同，要顯眼）
   *
   * ⚠️ ①② 都排除 `localRule === false`，也就是「其他（自行填寫）」。
   *   判準用 `localRule`（語意）而不是寫死 `id !== 'other'`（字串）——
   *   日後若又多了一個自填類項目，這裡自動就對。
   *
   * ★★ 2026-10-07 更新：**「其他（自行填寫）」現在有了自己的獨立一列**
   *    （見下方 `#onboard-custom-condition`），仍然不在這三組裡面 ——
   *    因為它需要的是「按下去彈出對話框」，不是一個普通的勾選列。
   *
   *    原本排除它的理由是「引導頁沒有輸入框，勾了等於什麼都沒做」；
   *    那個理由在對話框做好之後就不成立了。
   */
  const mainChronicItems = PHYSICAL_INDICATORS.filter(
    (c) => c.category !== 'allergen' && c.category !== 'other' && c.localRule !== false
  );
  const otherChronicItems = PHYSICAL_INDICATORS.filter(
    (c) => c.category === 'other' && c.localRule !== false
  );
  const allergenItems = PHYSICAL_INDICATORS.filter((c) => c.category === 'allergen');
  /** 「其他常見病症」裡已經勾了幾項 —— 收合時要顯示，否則使用者不知道自己的設定還在 */
  const otherSelectedCount = otherChronicItems.filter((c) => conditions.includes(c.id)).length;

  /** 一列勾選項（引導頁精簡版：只有名稱與勾選框，詳情留給設定頁） */
  const renderConditionRow = (id: string, isAllergen: boolean) => {
    const on = conditions.includes(id);
    const name = conditionName(id, PHYSICAL_INDICATORS.find((c) => c.id === id)?.name ?? id, language);
    return (
      <button
        key={id}
        type="button"
        role="checkbox"
        aria-checked={on}
        onClick={() => toggleCondition(id)}
        className={`w-full min-h-[56px] px-4 py-2 rounded-xl border-2 flex items-center gap-3 text-left transition-all active:scale-[0.99] cursor-pointer ${
          on
            ? isAllergen
              ? 'bg-[#FCEBEB] border-[#A32D2D]'
              : 'bg-blue-50 border-blue-900'
            : 'bg-white border-slate-300'
        }`}
      >
        <span
          className={`flex-1 min-w-0 text-[20px] font-black leading-tight ${
            isAllergen ? 'text-[#501313]' : 'text-blue-950'
          }`}
        >
          {name}
        </span>
        <span
          aria-hidden="true"
          className={`w-[44px] h-[44px] rounded-[10px] border-[3px] flex items-center justify-center shrink-0 ${
            on
              ? isAllergen
                ? 'bg-[#A32D2D] border-[#A32D2D] text-white'
                : 'bg-blue-900 border-blue-900 text-white'
              : 'bg-white border-slate-400'
          }`}
        >
          {on && <Check className="w-[26px] h-[26px] stroke-[4]" />}
        </span>
      </button>
    );
  };

  /* ── 語言閘門：全流程的第一頁（不屬於編號步驟）────────────────────
      ★ 這一頁刻意不顯示進度指示 —— 在選語言之前，進度指示該用哪種語言
        本身就是錯的（預設是中文，英文使用者看不懂那行字）。
      ★ 選完就直接進第 1 頁，中間沒有任何緩衝。 */
  if (!languageChosen) {
    return (
      <OnboardingLanguageStep
        current={language}
        onChoose={(lang) => {
          setLanguage(lang);
          setLanguageChosen(true);
        }}
      />
    );
  }

  return (
    /* ⚠️ 外層只是定位容器（給下面的捲動提示當基準），
       真正在捲的是 `#onboarding-flow` —— 腳本全部靠那個 id 找捲動容器，
       所以 id 必須留在捲動元素上，不能搬到外層。
       ⚠️ 手機 `fixed inset-0`、桌機 `absolute`：桌機時本元件被放進
          380×660 手機框內，`fixed` 會相對整個視窗而不是那個框。 */
    <div className="fixed inset-0 z-[60] min-[520px]:absolute bg-slate-100 flex flex-col">
      <div
        id="onboarding-flow"
        ref={scrollRef}
        onScroll={updateScrollHint}
        className="flex-1 min-h-0 overflow-y-auto"
      >
      {/* ⚠️ 內距與間距用明確 px：`:root{font-size:20px}` 讓 `p-4`/`gap-4`
          實際是 20px（不是 16px，Tailwind 的 rem 被放大了 1.25 倍）。
          ⚠️ 用 `min-h-full` 而不是 `min-h-screen`（2026-11-27 修）：
          `#onboarding-flow` 現在是 `flex-1` 的捲動容器，下方還有
          「下面還有內容」那一列。若這裡寫 `min-h-screen`（100vh），
          內容就會比捲動區**高出那一列的高度**（約 44px）→ 每一頁都
          永遠判定「還有內容」→ 內容短也一直顯示提示。
          `min-h-full`（＝捲動區的 100%）才會剛好貼齊、內容短就不捲動。
          ⚠️ 桌機時本元件被放進 380×660 手機框內，同理更不能是 100vh。 */}
      <div className="mx-auto w-full max-w-[560px] min-h-full flex flex-col p-[16px] gap-[16px]">
        {/* ⚠️ 不需要預留底部空間給捲動提示：它現在是 `#onboarding-flow`
            之外的獨立一列（`shrink-0`），自己佔位，不會壓到任何文字。 */}
        {/* ⚠️ 2026-09-30 使用者要求：移除上方的步數與進度條。
            理由：長者在引導頁只想趕快設定完，數字只會增加壓力，
            而且總頁數會依身分變動（長者 9／其他 7），顯示數字反而困惑。 */}
        <div className="pt-2" />

        <div className="flex-1 flex flex-col gap-4">
          {/* ── 1. 產品介紹（一眼看懂 ＋ 講到每一個功能）────────────
              ★ 這一頁要同時做到兩件事（使用者 09-30 指定）：
                ① 3 秒內知道這個 App 是做什麼的 → 標題 ＋ 功能清單
                ② **每一個功能都要提到** → 下方六條功能清單
              ★ 順序刻意是「先講結果，再講怎麼做」：
                「拍標籤 → 知道能不能買」比「拍一張，我幫您看」明確得多。
              ⚠️ 2026-09-30 使用者要求：**移除「營養標示圖解」**
                （原本的「模擬標籤 → 綠燈可以買」視覺對照）。
                連帶移除了 5 個 introShot* 翻譯鍵與那段模擬標籤的排版。 */}
          {stepId === 'intro' && (
            <>
              <div className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white rounded-2xl p-5">
                <p className="text-[16px] font-black text-blue-200 tracking-wide">
                  {t('onboard.introKicker')}
                </p>
                <h1 className="text-[20px] font-black mt-1 leading-tight">
                  {t('onboard.introTitle')}
                </h1>
                <p className="text-[16px] font-bold mt-2 leading-relaxed text-blue-50">
                  {t('onboard.introBody')}
                </p>
              </div>

              {/* 功能清單：把 App 的每一個功能都講到（標題 ＋ 說明）
                  ★ 2026-10-02 使用者明確指示：**這一頁保留說明、接受滾動。**
                    「不用滾動」的要求是給**語言選擇頁**（見 OnboardingLanguageStep），
                    不是這一頁 —— 我先前把這裡的說明砍掉是修錯地方，已還原。
                    本頁高度約 1010px（畫面 640px），會出現向下捲動提示。 */}
              <div className="bg-white rounded-2xl p-4 border-2 border-slate-300 flex flex-col gap-3">
                <h2 className="text-[19px] font-black text-slate-950">
                  {t('onboard.featListTitle')}
                </h2>
                {[
                  { n: 1, Icon: Camera },
                  { n: 2, Icon: MessageCircleQuestion },
                  { n: 3, Icon: Calendar },
                  { n: 4, Icon: GraduationCap },
                  { n: 5, Icon: MessageCircleQuestion },
                  { n: 6, Icon: SlidersHorizontal },
                ].map(({ n, Icon }) => (
                  <div key={`feat-${n}`} className="flex items-start gap-3">
                    <Icon className="w-6 h-6 text-blue-800 shrink-0 mt-[3px]" aria-hidden="true" />
                    <div className="flex-1 min-w-0">
                      <p className="text-[18px] font-black text-slate-900 leading-snug">
                        {t(`onboard.feat${n}Title` as 'onboard.feat1Title')}
                      </p>
                      <p className="text-[16px] font-bold text-slate-600 leading-snug">
                        {t(`onboard.feat${n}Body` as 'onboard.feat1Body')}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ── 2. 身分選擇 ──────────────────────────────────────── */}
          {stepId === 'profile' && (
            <>
              <div className="bg-white rounded-2xl p-4 border-2 border-blue-900 flex flex-col gap-2">
                <h1 className="text-[20px] font-black text-slate-950">
                  {t('onboard.identityTitle')}
                </h1>
                <p className="text-[16px] font-bold text-slate-800 leading-relaxed">
                  {t('onboard.identityBody')}
                </p>
              </div>
              {/* ⚠️ hideHeading：外層卡片已經有標題了，不要出現兩個標題 */}
              <LearnerProfilePicker
                selectedId={profileId}
                onSelect={setProfileId}
                hideHeading
              />
            </>
          )}

          {/* ── 3.（僅健身人士）健身專區介紹 ─────────────────────── */}
          {stepId === 'fitnessIntro' && (
            <>
              <div className="bg-gradient-to-r from-orange-800 to-amber-700 text-white rounded-2xl p-4">
                <div className="flex items-center gap-2">
                  <Dumbbell className="w-7 h-7 shrink-0" aria-hidden="true" />
                  <h1 className="text-[20px] font-black leading-tight">
                    {t('onboard.fitnessTitle')}
                  </h1>
                </div>
                <p className="text-[16px] font-bold mt-2 leading-relaxed text-amber-50">
                  {t('onboard.fitnessBody')}
                </p>
              </div>

              {/* 三個分頁各一列說明 —— 與健身專區裡的實際分頁一一對應，
                  用同一組圖示，讓使用者進去之後認得出來。 */}
              <div className="bg-white rounded-2xl p-4 border-2 border-orange-800 flex flex-col gap-3">
                {[
                  { Icon: Dumbbell, titleKey: 'fit.tabPlan', bodyKey: 'onboard.fitnessPlanBody' },
                  { Icon: Calendar, titleKey: 'fit.tabLog', bodyKey: 'onboard.fitnessLogBody' },
                  { Icon: Flame, titleKey: 'fit.tabNutrition', bodyKey: 'onboard.fitnessNutritionBody' },
                ].map(({ Icon, titleKey, bodyKey }) => (
                  <div key={titleKey} className="flex items-start gap-3">
                    <Icon className="w-6 h-6 text-orange-800 shrink-0 mt-[3px]" aria-hidden="true" />
                    <div className="flex-1 min-w-0">
                      <p className="text-[18px] font-black text-slate-900 leading-snug">
                        {t(titleKey as 'fit.tabPlan')}
                      </p>
                      <p className="text-[16px] font-bold text-slate-600 leading-snug">
                        {t(bodyKey as 'onboard.fitnessPlanBody')}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* 隱私：資料留在這台裝置 */}
              <p className="flex items-start gap-[8px] text-[16px] font-bold text-slate-700 bg-slate-100 border-2 border-slate-300 rounded-2xl px-[14px] py-[12px] leading-snug">
                <ShieldCheck className="w-[20px] h-[20px] shrink-0 mt-[1px] text-emerald-700" aria-hidden="true" />
                {t('onboard.fitnessPrivacy')}
              </p>
            </>
          )}

          {/* ── 4. 慢性病與過敏 ──────────────────────────────────── */}
          {stepId === 'conditions' && (
            <>
              <div className="bg-white rounded-2xl p-4 border-2 border-blue-900 flex flex-col gap-2">
                <h1 className="text-[20px] font-black text-slate-950">
                  {t('onboard.conditionsTitle')}
                </h1>
                <p className="text-[16px] font-bold text-slate-800 leading-relaxed">
                  {t('onboard.conditionsBody')}
                </p>
              </div>

              <div className="bg-white rounded-2xl p-4 border-2 border-slate-300 flex flex-col gap-3">
                <h2 className="text-[19px] font-black text-blue-950 flex items-center gap-2">
                  <HeartPulse className="w-6 h-6 shrink-0" aria-hidden="true" />
                  {t('onboard.conditionsChronic')}
                </h2>
                <div className="flex flex-col gap-2">
                  {mainChronicItems.map((c) => renderConditionRow(c.id, false))}
                </div>

                {/* ── 常見補充病症：**預設收合**（2026-10-06）─────────────
                    ★ 為什麼要收：實測這一頁 1996px／640px＝3.1 個螢幕，
                      展開時長者要滑過 18 列才看得到過敏原那一段。
                    ★ 收合時**一定要顯示已選數量** —— 這是本專案對收合元件的通則
                      （見 `SettingsSection` 的說明）：只留標題的話，
                      使用者得點開才知道自己設了什麼，比不收更麻煩。
                    ★ 用 `+` / `−` 而不是只有 chevron：加號代表「這裡還有東西可以加」，
                      對不熟悉折疊介面的長者比一個箭頭直觀。
                    ⚠️ 面板用條件渲染（不是 CSS 隱藏）—— 收起時那 6 列不在 DOM 裡，
                      `check:layout` 才不會去量被折疊的內容（它會把 0 高度的祖先當成遮蔽）。 */}
                <button
                  type="button"
                  id="onboard-other-toggle"
                  aria-expanded={showOtherConditions}
                  aria-controls="onboard-other-panel"
                  onClick={() => setShowOtherConditions((v) => !v)}
                  className="w-full min-h-[56px] px-4 py-2 rounded-xl border-2 border-dashed border-blue-900 bg-blue-50 flex items-center gap-3 text-left cursor-pointer active:scale-[0.99] transition-all"
                >
                  <span
                    className="w-[24px] h-[24px] shrink-0 text-[20px] font-black leading-none text-center text-blue-900"
                    aria-hidden="true"
                  >
                    {showOtherConditions ? '−' : '+'}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[19px] font-black text-blue-950 leading-tight">
                      {t('onboard.conditionsOther')}
                    </span>
                    {/* ⚠️ 這兩句刻意很短 —— 這裡可用寬度只有約 176px（扣掉 +／− 與 chevron），
                        實測 19px 下「點一下展開（6 項）」會斷成「項）」單獨一行（很難看）。
                        所以拿掉括號裡的數量，只留動作；數量在展開後自然看得到。 */}
                    <span className="block text-[16px] font-bold text-slate-600 leading-snug mt-[2px]">
                      {otherSelectedCount > 0
                        ? t('onboard.conditionsOtherSelected', { n: otherSelectedCount })
                        : t('onboard.conditionsOtherHint')}
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-[24px] h-[24px] shrink-0 text-blue-900 transition-transform duration-300 ${
                      showOtherConditions ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>
                {showOtherConditions && (
                  <div id="onboard-other-panel" className="flex flex-col gap-2">
                    {otherChronicItems.map((c) => renderConditionRow(c.id, false))}
                  </div>
                )}

                {/* ── 自填病症（2026-10-07 使用者指定）─────────────────────
                    ★ 使用者指定**獨立一列**、不收進折疊區：
                      清單上沒有自己病症的人，一眼就要看到出口。
                    ★ 按下去立即彈出對話框（與設定頁共用 CustomConditionDialog）
                      —— 所以不會產生「勾了卻沒填」那個靜默失效的狀態。 */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={conditions.includes('other')}
                  id="onboard-custom-condition"
                  onClick={handleCustomRowClick}
                  className={`w-full min-h-[56px] px-4 py-2 rounded-xl border-2 border-dashed flex items-center gap-3 text-left transition-all active:scale-[0.99] cursor-pointer ${
                    conditions.includes('other')
                      ? 'bg-blue-50 border-blue-900'
                      : 'bg-white border-slate-400'
                  }`}
                >
                  <span className="flex-1 min-w-0 text-[20px] font-black leading-tight text-blue-950">
                    {t('onboard.conditionsCustom')}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`w-[44px] h-[44px] rounded-[10px] border-[3px] flex items-center justify-center shrink-0 ${
                      conditions.includes('other')
                        ? 'bg-blue-900 border-blue-900 text-white'
                        : 'bg-white border-slate-400'
                    }`}
                  >
                    {conditions.includes('other') && <Check className="w-[26px] h-[26px] stroke-[4]" />}
                  </span>
                </button>

                {/* 填了什麼要看得到；勾了沒填要當面警告（不可靜默） */}
                {conditions.includes('other') && (
                  <div
                    id="onboard-custom-summary"
                    className={`flex items-center justify-between gap-[10px] rounded-xl px-4 py-2 border-2 ${
                      customCondition.trim() ? 'bg-slate-50 border-slate-300' : 'bg-amber-50 border-amber-400'
                    }`}
                  >
                    <span className="text-[16px] font-black text-slate-900 leading-snug min-w-0">
                      {customCondition.trim() ? (
                        <>
                          {t('conditions.customPrefix')}
                          <span className="font-black">{customCondition}</span>
                        </>
                      ) : (
                        <span className="text-amber-900">{t('conditions.customMissing')}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      id="btn-onboard-edit-custom"
                      onClick={() => setCustomDialogOpen(true)}
                      className="shrink-0 min-h-[48px] px-[14px] rounded-[10px] bg-white border-2 border-slate-400 text-slate-900 text-[16px] font-black cursor-pointer active:scale-95 transition-all"
                    >
                      {customCondition.trim() ? t('conditions.customEdit') : t('conditions.customFillNow')}
                    </button>
                  </div>
                )}

                <CustomConditionDialog
                  open={isCustomDialogOpen}
                  initialValue={customCondition}
                  isLocalOnly={analysisMode === 'local_only'}
                  onConfirm={(text) => {
                    setCustomCondition(text);
                    if (!conditions.includes('other')) toggleCondition('other');
                    setCustomDialogOpen(false);
                  }}
                  onCancel={() => setCustomDialogOpen(false)}
                />

                {/* ★ 清單上沒有的病症要告訴使用者去哪裡加 ——
                    否則他會以為這個 App 只能選這幾項。
                    ⚠️ 2026-10-07：這一句原本是「可以在之後的健康設定裡自行填寫」，
                      現在上面就有自填那一列，所以改成指向它。 */}
                <p className="text-[16px] font-bold text-slate-600 leading-snug">
                  {t('onboard.conditionsMore')}
                </p>
              </div>

              {/* 過敏原用紅色：與慢性病在視覺上區隔開（這是最容易誤食的一類） */}
              <div className="bg-white rounded-2xl p-4 border-2 border-[#A32D2D] flex flex-col gap-3">
                <h2 className="text-[19px] font-black text-[#501313] flex items-center gap-2">
                  <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
                  {t('onboard.conditionsAllergy')}
                </h2>
                <p className="text-[16px] font-bold text-[#791F1F] leading-snug">
                  {t('onboard.conditionsAllergyNote')}
                </p>
                <div className="flex flex-col gap-2">
                  {allergenItems.map((c) => renderConditionRow(c.id, true))}
                </div>
              </div>
            </>
          )}

          {/* ── 5~7（長者）／5（其他）：使用教學 ──────────────────── */}
          {HOW_STEPS.includes(stepId as (typeof HOW_STEPS)[number]) && (
            <>
              <h1 className="text-[20px] font-black text-slate-950">
                {t('onboard.howTitle')}
              </h1>
              {(() => {
                const idx = HOW_STEPS.indexOf(stepId as (typeof HOW_STEPS)[number]);
                const TitleKey = `onboard.how${idx + 1}Title` as 'onboard.how1Title';
                const BodyKey = `onboard.how${idx + 1}Body` as 'onboard.how1Body';
                const Icon = idx === 0 ? Camera : idx === 1 ? ShieldCheck : WifiOff;
                const tone =
                  idx === 0
                    ? 'border-blue-900 text-blue-800'
                    : idx === 1
                    ? 'border-emerald-700 text-emerald-700'
                    : 'border-amber-700 text-amber-700';
                return (
                  <div className={`bg-white rounded-2xl p-5 border-2 ${tone.split(' ')[0]} flex flex-col gap-3`}>
                    <Icon className={`w-12 h-12 ${tone.split(' ')[1]}`} aria-hidden="true" />
                    <p className="text-[20px] font-black text-slate-950">{t(TitleKey)}</p>
                    <p className="text-[18px] font-bold text-slate-800 leading-relaxed">
                      {t(BodyKey)}
                    </p>
                  </div>
                );
              })()}
            </>
          )}

          {/* ── 5（其他身分）：一次過說明 ─────────────────────────── */}
          {stepId === 'howAll' && (
            <>
              <h1 className="text-[20px] font-black text-slate-950">
                {t('onboard.howTitle')}
              </h1>
              {[
                { n: 1, Icon: Camera, tone: 'text-blue-800' },
                { n: 2, Icon: ShieldCheck, tone: 'text-emerald-700' },
                { n: 3, Icon: WifiOff, tone: 'text-amber-700' },
              ].map(({ n, Icon, tone }) => (
                <div
                  key={`how-${n}`}
                  className="bg-white rounded-2xl p-4 border-2 border-slate-300 flex gap-3"
                >
                  <Icon className={`w-7 h-7 ${tone} shrink-0 mt-0.5`} aria-hidden="true" />
                  <div>
                    <p className="text-[18px] font-black text-slate-950">
                      {t(`onboard.how${n}Title` as 'onboard.how1Title')}
                    </p>
                    <p className="text-[16px] font-bold text-slate-800 leading-relaxed mt-1">
                      {t(`onboard.how${n}Body` as 'onboard.how1Body')}
                    </p>
                  </div>
                </div>
              ))}
            </>
          )}

          {/* ── 8／6. AI 方式（三選一）───────────────────────────── */}
          {stepId === 'mode' && (
            <div className="bg-white rounded-2xl p-4 border-2 border-blue-900">
              <AnalysisModePicker value={analysisMode} onChange={setAnalysisMode} />
            </div>
          )}

          {/* ── 9／7. 私隱條款與免責聲明 ＋ 明確同意 ──────────────── */}
          {stepId === 'privacy' && (
            <>
              <h1 className="text-[20px] font-black text-slate-950">
                {t('onboard.privacyTitle')}
              </h1>

              <div className="bg-white rounded-2xl p-4 border-2 border-emerald-700 flex flex-col gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-6 h-6 text-emerald-700" aria-hidden="true" />
                  <span className="text-[18px] font-black text-emerald-900">
                    {t('onboard.privacyPromiseTitle')}
                  </span>
                </div>

                <ol className="flex flex-col gap-3">
                  {[1, 2, 3].map((n) => (
                    <li key={`pv-${n}`} className="flex gap-2.5">
                      <span className="w-6 h-6 rounded-full bg-emerald-700 text-white text-[16px] font-black flex items-center justify-center shrink-0">
                        {n}
                      </span>
                      <p className="text-[16px] font-bold text-slate-800 leading-relaxed">
                        {t(`onboard.privacy${n}` as 'onboard.privacy1')}
                      </p>
                    </li>
                  ))}
                </ol>
              </div>

              {/* ⚠️ 條款本文是 12px —— 全站唯一例外（見 LegalNotice.tsx）。
                  ⚠️ 未勾選同意就不能完成引導頁。 */}
              <LegalNotice
                showAgree
                agreed={agreed}
                onAgreeChange={(next) => {
                  setAgreed(next);
                  if (next) setShowAgreeWarning(false);
                }}
                showAgreeWarning={showAgreeWarning}
              />
            </>
          )}
        </div>

        {/* 底部按鈕：固定在最後，長者不必找 */}
        <div className="flex items-center gap-3 pb-2">
          {/* 上一步。
              ★ 第一頁的「上一步」＝ 回到語言選擇 ——
                選錯語言的人在這裡就能改，不用先走完再進設定找。 */}
          <button
            type="button"
            onClick={() => {
              if (current === 0) {
                setLanguageChosen(false);
                return;
              }
              setStep((s) => Math.max(0, s - 1));
            }}
            className="min-h-[48px] px-4 py-2 rounded-xl bg-white border-2 border-slate-400 text-slate-800 text-[18px] font-black whitespace-nowrap cursor-pointer flex items-center gap-2"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            {t('onboard.back')}
          </button>

          <button
            type="button"
            onClick={() => {
              if (!isLast) {
                setStep((s) => s + 1);
                return;
              }
              // ⚠️ 沒勾同意就不放行，但要「按下後才顯示原因」——
              //    直接停用按鈕的話，使用者只會覺得按了沒反應。
              if (!agreed) {
                setShowAgreeWarning(true);
                return;
              }
              finish();
            }}
            aria-disabled={isLast && !agreed}
            className={`flex-1 min-h-[48px] px-4 py-2 rounded-xl text-white text-[18px] font-black whitespace-nowrap cursor-pointer flex items-center justify-center gap-2 ${
              isLast && !agreed ? 'bg-slate-400' : 'bg-blue-800'
            }`}
          >
            {isLast ? t('onboard.start') : t('onboard.next')}
            <ArrowRight className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* ⚠️ 2026-10-01 使用者要求：刪除「之後可以隨時在設定裡換語言」提示。
            理由：引導頁最前面已經有語言閘門（而且有「之後可以隨時更改」的說明），
            每一頁底部再重複一次只是噪音。 */}
      </div>
      {/* ↑ 收掉內容容器 */}
      </div>
      {/* ↑ 收掉 `#onboarding-flow`（捲動容器）。提示放在它外面的定位容器裡，
         才不會被內容捲走、也不會蓋在條文上。 */}

      {/* ── 向下捲動提示（2026-10-02）────────────────────────────
          ★ 只在「下面還有內容」時出現，捲到底就自動收起。
          ★ 為什麼需要它：因為「下一步」按鈕本身也在捲動容器裡，
            內容溢出時它會落在畫面之外 —— 使用者會以為這一頁壞掉了。

          ★★ 2026-11-27 改版：從「浮在內容上的圓形按鈕」改成
             **獨立的底部提示條**（`shrink-0`，在捲動容器之外）。
             【為什麼要改】
             ① 桌機時它原本是 `fixed bottom-[20px] left-1/2`，貼的是
                **視窗**底部而不是 380×660 手機框 → 浮在框外、壓住條文。
             ② 即使是手機，浮動鈕也會蓋住它底下那 2~3 行字
                （實測：私隱頁的免責聲明第 3、4 條、intro 頁的「白話說明」）。
                加再多下內距都救不了，因為它蓋的是**捲動中**的內容。
             ③ 放進 flex 佈局當固定的一列 → 它自己佔位，永遠不可能壓到文字，
                也不需要再用 `pb-[96px]` 預留空間。 */}
      {showScrollHint && (
        <button
          type="button"
          id="onboarding-scroll-hint"
          onClick={() => {
            const el = scrollRef.current;
            if (!el) return;
            // 捲「一個畫面高」的 80%，讓使用者看得出有進展但不會跳過內容
            el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' });
          }}
          aria-label={t('onboard.scrollHint')}
          className="shrink-0 flex items-center justify-center gap-[8px] w-full px-[16px] py-[10px] bg-blue-900/95 text-white border-t-2 border-blue-800 cursor-pointer"
        >
          <ChevronDown className="w-[22px] h-[22px] text-white shrink-0" aria-hidden="true" />
          <span className="text-[16px] font-black text-white whitespace-nowrap">
            {t('onboard.scrollHint')}
          </span>
        </button>
      )}
    </div>
  );
};
