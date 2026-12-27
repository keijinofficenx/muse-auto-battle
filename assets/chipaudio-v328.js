/* chipaudio-v328.js — v328: 音の途切れ対策で再生のやり方を変更。
   v327の分割レンダリングでも、1ループ全部焼けるまでは1音ずつ予約する
   重い繋ぎ再生で、同時発音上限の間引きで途切れて聞こえた(実機報告)。
   v328は小節バッファが焼けた分からすぐ再生し、曲切替時は今の曲を
   鳴らし続けたまま次の曲の頭を焼いてクロスフェードする。ライブ再生は
   オフライン描画が使えない端末だけの最終手段。詳しくは下の
   「v328 BGM再生のやり方」参照。曲・効果音の割り当てと音色、
   効果音mp3の低遅延経路は不変。
   chipaudio-v321.js — 音楽はチップチューン工房2でゼロから作り直した新曲21曲、
   効果音は差し替え前のmp3のまま。重さ・同時発音・音全般の修正も含む
   （v313でも「まだ途切れ途切れになる」「効果音に音ズレがある」への対応。
   先読みを伸ばす対策では直らなかったので、やり方を変えた）
   - BGM 21曲（16小節ループ）は工房2産のまま。ステージの曲合わせ・
     ストーリー場面曲・新月カルテル曲・低HP/壁の1.18倍速もそのまま。
   - 途切れ対策の本命: BGMは1音ずつリアルタイム生成するのをやめ、
     OfflineAudioContextで1ループ分（残響・ディレイ込み）を事前に
     レンダリングして、バッファ1本のループ再生にした。再生中の
     音声スレッドの仕事はバッファ再生+gainだけになるので、描画や
     GCでメインスレッドが止まっても、同時発音が多くても途切れない。
     レンダリングが終わるまでの数秒だけ旧来の先読み再生で繋ぎ、
     できたら同じ位置からバッファ再生へクロスフェードする。
   - 効果音の音ズレ対策: AudioContextのlatencyHintを balanced から
     interactive へ戻した（game-core側も同じ）。balancedは出力
     バッファが大きく、絵より音が100ms以上遅れて聞こえる端末がある。
     BGMがバッファ再生になって音声スレッドが軽くなったので、
     小さいバッファでも途切れにくい。効果音mp3はデコード済み
     バッファを即時再生する旧経路のまま。読み込みはシート完了待ちを
     やめて開始直後から優先順に同時3件で進め、シンセ代用の時間を短くした。
   主旋律8bit（ピコピコ少し弱め chipSoft）、繋がり約2%離し、調外ゼロ、
   モノラル小スピーカーで映える、という工房2の決まりはエンジン側で維持。
   v316: 「主旋律以外が各1つで広がりが弱い」への対応で編成を作り直した。
   旋律・コード進行・テンポ・曲の割り当てはそのままに、各パートを重ねる:
   ベース=本体+1オクターブ上のピック/ピチカート+半小節ごとのサブ、
   ドラム=キック+太鼓/スネア+クラップ/ハット+タンバリン等の二重化と
   コンガ・リム等の小物、ハモリ=3度下+6度下、アルペジオ=別音色の重ね+
   8分遅れのエコー、コード刻み=別音色の別ボイシング+裏拍コンピング、
   新規に対旋律(フルート/クラリネット/ホルン等、コードの音だけ)。
   サビでは主旋律のオクターブ上も薄く重ねる。Bセクションは重ねを引いて
   展開の差を付け、既存パートは少し下げて全体がうるさくならないよう
   音量配分を組み替えた。パッド系(ファータイプ)は従来どおり使わない。
   ゲーム側の割り当て・ステージ色は末尾のアダプタ部を参照。 */
(function () {
"use strict";
if (window.__chipAudioV321) return;
window.__chipAudioV321 = true;
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------- 同時発音の上限とノード後片付け(v312 音の途切れ対策／v314で上限を少し下げた) ----------
// v311までは上限16ボイスと書いてあるだけで実際には数えるだけだった。
// 実測(v311・バトル曲+効果音)では同時ソース最大53・ノード生成約473個/秒まで
// 増え、スマホの音声スレッドとGCを圧迫して途切れの原因になっていた。
// 優先度ごとに「その時刻に鳴っている音の数」の上限を実際に効かせる。
// 優先度1=飾り(ハモリ/アルペジオ/コード刻み/ハット系)、2=土台(ベース/ドラム/通常SE)、
// 3=主旋律と大事なSE(KO・カットイン等)。上限は安全弁で、通常の曲では
// 主旋律・土台はまず落ちず、混んだ瞬間に飾りだけが間引かれる。
const VOICE_CAPS = { 1: 20, 2: 28, 3: 36 };
let voiceWindows = []; // [開始時刻, 終了時刻] の配列(先読み分も含む)
let droppedNotes = 0;
let peakVoices = 0;
let offlineScheduling = false; // 事前レンダリング中は同時発音上限を掛けない(全音を焼く)
function voiceAdmit(at, dur, prio) {
    if (offlineScheduling)
        return true;
    if (voiceWindows.length > 320)
        voiceWindows = voiceWindows.filter((w) => w[1] > at - 1);
    let n = 0;
    for (const w of voiceWindows)
        if (w[0] <= at && at < w[1])
            n++;
    if (n >= (VOICE_CAPS[prio] ?? 30)) {
        droppedNotes++;
        return false;
    }
    if (n + 1 > peakVoices)
        peakVoices = n + 1;
    voiceWindows.push([at, at + dur + 0.08]);
    return true;
}
// 1音ぶんのノードを覚えておき、最後のソースが終わったら全部disconnectする。
// つなぎっぱなしの無音ノードがグラフに溜まると、音声スレッドが毎回
// それらを走査してだんだん重くなるため。
let noteBox = null;
function trackNode(n) { if (noteBox) noteBox.nodes.push(n); return n; }
function trackSource(src) {
    if (noteBox) {
        const box = noteBox;
        box.sources++;
        box.nodes.push(src);
        src.onended = () => {
            box.ended++;
            if (box.ended >= box.sources)
                for (const n of box.nodes) {
                    try { n.disconnect(); } catch (e) { /* 既に切れている */ }
                }
        };
    }
    return src;
}
// ---------- マスターチェーン ----------
let actx = null;
let master = null;
let analyserNode = null;
let reverbSend = null;
let delaySend = null;
let delayNode = null;
let masterVol = 0.8;
let reverbVol = 0.07; // 丸く包まないよう残響は短く控えめに(尖らせる方向)
let delayVol = 0.05;
function ensureCtx() {
    if (!actx) {
        // レイテンシは interactive(v314)。balancedは出力バッファが大きく
        // 効果音が絵より遅れて聞こえる端末があった。BGMは事前レンダリング
        // 済みバッファ再生で音声スレッドが軽いので、小さいバッファでよい。
        // サンプルレートは端末標準のまま(固定するとリサンプルが増える)。
        try { actx = new AudioContext({ latencyHint: "interactive" }); }
        catch (e) { actx = new AudioContext(); }
        const comp = actx.createDynamicsCompressor();
        comp.threshold.value = -13;
        comp.ratio.value = 7;
        comp.attack.value = 0.002;
        comp.release.value = 0.11; // アタックを潰さず、切れを残す
        comp.connect(actx.destination);
        analyserNode = actx.createAnalyser();
        analyserNode.fftSize = 1024;
        analyserNode.connect(comp);
        master = actx.createGain();
        master.gain.value = masterVol;
        // プレゼンス(高域の抜け)は少しだけ。ピコピコ感が強いので前回より控えめに。
        const presence = actx.createBiquadFilter();
        presence.type = "highshelf";
        presence.frequency.value = 5200;
        presence.gain.value = 2.6;
        const bite = actx.createBiquadFilter();
        bite.type = "peaking";
        bite.frequency.value = 2900;
        bite.Q.value = 0.8;
        bite.gain.value = 1.2;
        master.connect(bite);
        bite.connect(presence);
        presence.connect(analyserNode);
        // 残響(生成インパルス)
        const conv = actx.createConvolver();
        conv.buffer = impulse(actx, 0.45, 2.6); // 残響インパルスは短くモノラルに(畳み込み負荷は長さ×ch数に比例)
        const revGain = actx.createGain();
        revGain.gain.value = 0.9;
        conv.connect(revGain);
        revGain.connect(master);
        reverbSend = actx.createGain();
        reverbSend.gain.value = reverbVol;
        reverbSend.connect(conv);
        // ディレイ(付点8分っぽい跳ね返り)
        const delay = actx.createDelay(1);
        delay.delayTime.value = 0.28;
        delayNode = delay;
        const fb = actx.createGain();
        fb.gain.value = 0.25;
        const dGain = actx.createGain();
        dGain.gain.value = 0.42;
        const dHp = actx.createBiquadFilter();
        dHp.type = "highpass";
        dHp.frequency.value = 420;
        delay.connect(dHp);
        dHp.connect(fb);
        fb.connect(delay);
        delay.connect(dGain);
        dGain.connect(master);
        delaySend = actx.createGain();
        delaySend.gain.value = delayVol;
        delaySend.connect(delay);
    }
    if (actx.state === "suspended")
        void actx.resume();
    return actx;
}
function getAnalyser() { return analyserNode; }
function setMasterVol(v) { masterVol = v; if (master)
    master.gain.value = v; }
function setReverb(v) { reverbVol = v; if (reverbSend)
    reverbSend.gain.value = v; }
function setDelay(v) { delayVol = v; if (delaySend)
    delaySend.gain.value = v; }
// ディレイは曲のテンポ(付点8分)に合わせる。固定時間だと前の音が調の外で重なって濁る。
function setDelayTime(sec) { if (delayNode && actx)
    delayNode.delayTime.setTargetAtTime(sec, actx.currentTime, 0.03); }
function impulse(ctx, dur, decay) {
    const rate = ctx.sampleRate;
    // v314: モノラル化。残響送りは控えめ(0.07)なので広がりより
    // 畳み込みの負荷半減を取る(ステレオだと常時2倍の演算になる)。
    const buf = ctx.createBuffer(1, Math.floor(rate * dur), rate);
    for (let ch = 0; ch < 1; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < d.length; i++)
            d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, decay);
    }
    return buf;
}
const noiseBufs = new Map(); // ライブ用と事前レンダリング用でサンプルレートが違うことがある
function noiseBuffer(ctx) {
    let buf = noiseBufs.get(ctx.sampleRate);
    if (!buf) {
        buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++)
            d[i] = Math.random() * 2 - 1;
        noiseBufs.set(ctx.sampleRate, buf);
    }
    return buf;
}
// 矩形波デューティ比つき周期波形。
// soft>0 のときは「8ビットの主張」を音量ではなく音色で弱める:
// デューティ比を丸い側(50%)へ寄せ、基音はそのまま残して高次倍音だけを削る。
// soft=0.3 で、基音に対する高次倍音の比率が約3割下がる組み合わせにしてある
// (デューティを中心へ15%寄せる+高次倍音を0.8倍。sq25で約31%減)。
const dutyCache = new Map();
function dutyWave(ctx, duty, soft = 0) {
    const d = duty + (0.5 - duty) * soft * 0.5;
    const key = `${ctx.sampleRate}:${d}:${soft}`;
    let w = dutyCache.get(key);
    if (!w) {
        const n = 32;
        const real = new Float32Array(n);
        const imag = new Float32Array(n);
        const harmScale = 1 - soft * (2 / 3);
        for (let k = 1; k < n; k++)
            imag[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * d) * (k === 1 ? 1 : harmScale);
        w = ctx.createPeriodicWave(real, imag);
        dutyCache.set(key, w);
    }
    return w;
}
// 波形メモリ(GB3ch風の階段波形)
function waveMemory(ctx) {
    const key = `${ctx.sampleRate}:wavemem`;
    let w = dutyCache.get(key);
    if (!w) {
        const steps = [0, .4, .8, 1, .8, .4, 0, -.4, -.8, -1, -.8, -.4, 0, .2, 0, -.2];
        const n = 64;
        const real = new Float32Array(n);
        const imag = new Float32Array(n);
        for (let k = 1; k < n; k++) {
            let re = 0, im = 0;
            for (let i = 0; i < steps.length; i++) {
                const ph = (2 * Math.PI * k * i) / steps.length;
                re += (steps[i] ?? 0) * Math.cos(ph);
                im += (steps[i] ?? 0) * Math.sin(ph);
            }
            real[k] = re / steps.length;
            imag[k] = im / steps.length;
        }
        w = ctx.createPeriodicWave(real, imag);
        dutyCache.set(key, w);
    }
    return w;
}
function liveChain() {
    const ctx = ensureCtx();
    return { ctx, dest: master, rev: reverbSend, dly: delaySend };
}
function env(g, t, peak, a, d, sustain, dur, release = 0.04) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + Math.max(a, 0.002));
    g.gain.exponentialRampToValueAtTime(Math.max(peak * sustain, 0.0002), t + a + d);
    g.gain.setValueAtTime(Math.max(peak * sustain, 0.0002), Math.max(t + a + d, t + dur - release * 0.75));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + release);
}
function osc(ctx, type, freq, t, dur, slideTo, slideFrom, glide = 0) {
    const o = ctx.createOscillator();
    if (typeof type === "string")
        o.type = type;
    else
        o.setPeriodicWave(type);
    if (slideFrom !== undefined && glide > 0) {
        // 前の音程の近くから短く滑って入る(ポルタメント)。音の切れ目をなくす。
        o.frequency.setValueAtTime(Math.max(20, slideFrom), t);
        o.frequency.exponentialRampToValueAtTime(freq, t + glide);
    }
    else {
        o.frequency.setValueAtTime(freq, t);
    }
    if (slideTo !== undefined)
        o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    o.start(t);
    o.stop(t + dur + 0.08);
    return trackSource(o);
}
function noiseSrc(ctx, t, dur) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuffer(ctx);
    s.loop = true;
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.08);
    return trackSource(s);
}
// v314: パン中央の音のフィルタ共有。以前は1音ごとにローパス等を
// 作っていた(バトル曲でフィルタだけで約42個/秒)。パン中央なら
// 出口(世代gain/残響/ディレイ送り)が固定なので、種類と周波数帯が
// 同じフィルタを使い回せる。音色はほぼ同じで、生成と接続が減る。
// 共有フィルタは noteBox に入れない(1音終わるごとに切ってはいけない)。
// 世代が変われば chain ごと替わるので、旧世代のフィルタは旧gainと
// 一緒に切り離されて捨てられる。
const sharedFilters = new WeakMap(); // chain -> Map(key -> filter)
/** 1音鳴らす。chain省略時はライブ出力。 */
function playNote(inst, midi, at, dur, opts = {}, chain) {
    if (!voiceAdmit(at, dur, opts.prio ?? 2))
        return;
    const prevBox = noteBox;
    noteBox = { nodes: [], sources: 0, ended: 0 };
    const c = chain ?? liveChain();
    const ctx = c.ctx;
    const vol = opts.vol ?? 0.5;
    const freq = midiHz(midi);
    const slideHz = opts.slideTo !== undefined ? midiHz(opts.slideTo) : undefined;
    // 出力ハブ: 以前は1音ごとに gain+パンナーの2ノードを必ず作っていた。
    // パンが真ん中の音はパンナーを省き、gainも省いて直接つなぐ
    // (バトル曲では約39音/秒ぶんのノード生成が消える)。
    const pan = Math.max(-1, Math.min(1, opts.pan ?? 0));
    const hubs = [c.dest];
    if (opts.send !== false && c.rev && c.dly)
        hubs.push(c.rev, c.dly);
    let hubNode = null;
    if (pan !== 0 && ctx.createStereoPanner) {
        hubNode = trackNode(ctx.createStereoPanner());
        hubNode.pan.value = pan;
        for (const h of hubs)
            hubNode.connect(h);
    }
    const connectHub = (n) => {
        if (hubNode)
            n.connect(hubNode);
        else
            for (const h of hubs)
                n.connect(h);
    };
    const bright = opts.bright ?? 0.8;
    // フィルタ生成。パン中央のときだけ共有する(出口が固定のため)。
    // 周波数は250Hz帯に丸めて共有率を上げる(音色差はごく小さい)。
    const filt = (type, freq, q = 0.7) => {
        if (pan === 0) {
            let byKey = sharedFilters.get(c);
            if (!byKey) { byKey = new Map(); sharedFilters.set(c, byKey); }
            const key = type + "|" + Math.round(freq / 250) + "|" + q + "|" + hubs.length;
            let flt = byKey.get(key);
            if (!flt) {
                flt = ctx.createBiquadFilter();
                flt.type = type;
                flt.frequency.value = Math.round(freq / 250) * 250;
                flt.Q.value = q;
                for (const h of hubs)
                    flt.connect(h);
                byKey.set(key, flt);
            }
            return flt;
        }
        const flt = ctx.createBiquadFilter();
        flt.type = type;
        flt.frequency.value = freq;
        flt.Q.value = q;
        trackNode(flt);
        connectHub(flt);
        return flt;
    };
    const lp = (f, q = 0.7) => filt("lowpass", f * (0.35 + bright * 1.3), q);
    const g = (peak, a, d, sustain, dest = null) => {
        const gn = trackNode(ctx.createGain());
        env(gn, at, peak, a, d, sustain, dur, opts.release);
        if (dest)
            gn.connect(dest);
        else
            connectHub(gn);
        return gn;
    };
    const tone = (type, f, dest, detune = 0) => {
        const slideFromHz = opts.slideFrom !== undefined ? midiHz(opts.slideFrom) * (f / freq) : undefined;
        const o = osc(ctx, type, f, at, dur, slideHz ? slideHz * (f / freq) : undefined, slideFromHz, opts.glide ?? 0);
        o.detune.value = detune;
        o.connect(dest);
        return o;
    };
    // 8ビット音色(矩形波/波形メモリ)。chipSoft>0 では音量はそのままに、
    // ①デューティを丸い側へ+高次倍音を削る(dutyWave側) ②三角波を薄く重ねて角を取る
    // ③高域の刺さりだけローパスで少し落とす ④アタックをわずかに丸め、持続を少し引く。
    // 基音は残るので、モノラルの小さいスピーカーでも旋律は立つ。
    const soft = Math.max(0, Math.min(1, opts.chipSoft ?? 0));
    const chip = (wave, peak) => {
        if (soft <= 0) {
            tone(wave, freq, g(peak, 0.003, 0.05, 0.75));
            return;
        }
        const dest = lp(Math.max(4200, Math.min(9200, freq * 9)), 0.5);
        // レガート時はアタックを少しだけ丸めて持続を伸ばし、一音ずつ叩く打撃感を消す。
        // ただし立ち上がりの輪郭は残して尖らせる(前回より速いアタック)。
        const attack = opts.legato ? 0.0075 + soft * 0.01 : 0.002 + soft * 0.006;
        const sustain = opts.legato ? 0.80 - soft * 0.06 : 0.78 - soft * 0.12;
        tone(wave, freq, g(peak * (1 - soft * 0.1), attack, opts.legato ? 0.07 : 0.045, sustain, dest));
        tone("triangle", freq, g(peak * soft * 0.35, attack + 0.002, 0.06, 0.74, dest));
        // フレーズの頭や大きな跳躍だけ、短い倍音の芯を足して輪郭を立てる(持続させないので刺さらない)
        if (opts.edge)
            tone(dutyWave(ctx, 0.125), freq * 2, g(peak * 0.13, 0.001, 0.035, 0.01, dest));
    };
    switch (inst) {
        case "sq12":
            chip(dutyWave(ctx, 0.125, soft), vol * 0.5);
            break;
        case "sq25":
            chip(dutyWave(ctx, 0.25, soft), vol * 0.5);
            break;
        case "sq50":
            chip(soft > 0 ? dutyWave(ctx, 0.5, soft) : "square", vol * 0.42);
            break;
        case "sq75":
            chip(dutyWave(ctx, 0.75, soft), vol * 0.5);
            break;
        case "tri": {
            tone("triangle", freq, g(vol * 0.85, 0.002, 0.04, 0.8));
            tone("sine", freq * 3, g(vol * 0.14, 0.001, 0.05, 0.02)); // 輪郭の芯
            break;
        }
        case "saw":
            tone("sawtooth", freq, g(vol * 0.4, 0.002, 0.04, 0.72, lp(7600)));
            break;
        case "wave":
            chip(waveMemory(ctx), vol * 0.8);
            break;
        case "piano": {
            const dest = lp(5800);
            tone("triangle", freq, g(vol * 0.9, 0.001, Math.min(dur, 0.9), 0.12, dest));
            tone("sine", freq * 2, g(vol * 0.35, 0.002, 0.35, 0.05, dest));
            tone("sine", freq * 3, g(vol * 0.14, 0.002, 0.18, 0.02, dest));
            tone("square", freq, g(vol * 0.17, 0.001, 0.045, 0.01, dest)); // ハンマーの芯
            break;
        }
        case "bell":
        case "arpbell": {
            const carrier = osc(ctx, "sine", freq, at, dur);
            const mod = osc(ctx, "sine", freq * 3.01, at, dur);
            const mg = trackNode(ctx.createGain());
            mg.gain.setValueAtTime(freq * 2.2, at);
            mg.gain.exponentialRampToValueAtTime(1, at + Math.min(dur, 0.8));
            mod.connect(mg);
            mg.connect(carrier.frequency);
            carrier.connect(g(vol * 0.7, 0.002, Math.min(dur, 1.1), 0.08));
            tone("sine", freq * 2, g(vol * 0.18, 0.002, 0.4, 0.03));
            break;
        }
        case "marimba": {
            tone("sine", freq, g(vol * 0.95, 0.002, Math.min(dur, 0.32), 0.03));
            tone("sine", freq * 4, g(vol * 0.22, 0.001, 0.07, 0.01));
            break;
        }
        case "pluck": {
            const dest = lp(5400);
            tone(dutyWave(ctx, 0.3), freq, g(vol * 0.55, 0.001, Math.min(dur, 0.34), 0.04, dest));
            tone("triangle", freq, g(vol * 0.5, 0.002, Math.min(dur, 0.5), 0.06, dest));
            break;
        }
        case "organ": {
            const dest = lp(6800);
            for (const [mult, v] of [[1, 0.6], [2, 0.42], [3, 0.26], [4, 0.18], [6, 0.08]])
                tone("sine", freq * mult, g(vol * v, 0.007, 0.04, 0.9, dest));
            break;
        }
        case "strings": {
            const dest = lp(4600);
            for (const det of [-7, 0, 7])
                tone("sawtooth", freq, g(vol * 0.2, Math.min(0.08, dur * 0.4), 0.1, 0.85, dest), det);
            tone("triangle", freq, g(vol * 0.3, Math.min(0.12, dur * 0.4), 0.1, 0.85, dest));
            break;
        }
        case "brass": {
            const flt = ctx.createBiquadFilter();
            flt.type = "lowpass";
            flt.Q.value = 1.1;
            flt.frequency.setValueAtTime(500, at);
            flt.frequency.exponentialRampToValueAtTime(3600 * (0.4 + bright), at + Math.min(0.055, dur * 0.5));
            flt.frequency.exponentialRampToValueAtTime(1200, at + dur);
            trackNode(flt);
            connectHub(flt);
            tone("sawtooth", freq, g(vol * 0.5, 0.011, 0.06, 0.8, flt));
            tone(dutyWave(ctx, 0.5), freq, g(vol * 0.22, 0.011, 0.06, 0.8, flt));
            break;
        }
        case "choir": {
            const dest = lp(3200);
            for (const det of [-9, -3, 4, 10])
                tone("sawtooth", freq, g(vol * 0.13, Math.min(0.13, dur * 0.5), 0.12, 0.9, dest), det);
            tone("sine", freq * 2, g(vol * 0.12, Math.min(0.2, dur * 0.5), 0.15, 0.9, dest));
            break;
        }
        case "lead": {
            const dest = lp(7200);
            const o = tone("sawtooth", freq, g(vol * 0.42, 0.005, 0.05, 0.8, dest));
            const lfo = osc(ctx, "sine", 5.6, at, dur);
            const lg = trackNode(ctx.createGain());
            lg.gain.value = 0;
            lg.gain.setValueAtTime(0, at);
            lg.gain.linearRampToValueAtTime(freq * 0.012, at + Math.min(0.35, dur));
            lfo.connect(lg);
            lg.connect(o.frequency);
            tone(dutyWave(ctx, 0.25), freq, g(vol * 0.2, 0.008, 0.06, 0.75, dest));
            break;
        }
        case "bass": {
            const dest = lp(2700);
            tone(dutyWave(ctx, 0.4), freq, g(vol * 0.62, 0.002, Math.min(dur, 0.24), 0.38, dest));
            tone("sine", freq, g(vol * 0.72, 0.002, Math.min(dur, 0.3), 0.42, dest));
            tone(dutyWave(ctx, 0.125), freq * 2, g(vol * 0.2, 0.001, 0.03, 0.01, dest)); // ピックの芯
            break;
        }
        case "subbass":
            tone("sine", freq, g(vol * 1.0, 0.005, 0.08, 0.85));
            break;
        case "woodbass": { // ウッドベース(木の胴をはじく。ジャズ/のんびり系の土台)
            const dest = lp(1900);
            tone("triangle", freq, g(vol * 0.95, 0.002, Math.min(dur, 0.42), 0.1, dest));
            tone("sine", freq, g(vol * 0.7, 0.002, Math.min(dur, 0.5), 0.14, dest));
            tone("sine", freq * 2, g(vol * 0.22, 0.001, 0.09, 0.02, dest)); // 弦の芯
            const n = noiseSrc(ctx, at, 0.03);
            const bp = filt("bandpass", 1100, 1.0);
            n.connect(g(vol * 0.16, 0.001, 0.025, 0.01, bp)); // 指が弦に触れる音
            break;
        }
        case "synthbass": { // シンセベース(のこぎり波をフィルタでうならせる。バトル系の土台)
            const flt = trackNode(ctx.createBiquadFilter());
            flt.type = "lowpass";
            flt.Q.value = 4.5;
            flt.frequency.setValueAtTime(Math.min(2400, freq * 14) * (0.4 + bright), at);
            flt.frequency.exponentialRampToValueAtTime(Math.max(220, freq * 3.2), at + Math.min(dur, 0.16));
            connectHub(flt);
            tone("sawtooth", freq, g(vol * 0.62, 0.002, Math.min(dur, 0.2), 0.42, flt));
            tone("square", freq / 2, g(vol * 0.3, 0.002, Math.min(dur, 0.24), 0.4, flt)); // 下の芯
            tone("sine", freq, g(vol * 0.55, 0.002, Math.min(dur, 0.26), 0.45));
            break;
        }
        case "kick": {
            const o = ctx.createOscillator();
            o.type = "sine";
            o.frequency.setValueAtTime(172, at);
            o.frequency.exponentialRampToValueAtTime(46, at + 0.075); // 速い落下で輪郭を立てる
            o.frequency.exponentialRampToValueAtTime(40, at + Math.min(dur, 0.3));
            o.start(at);
            o.stop(at + dur + 0.08);
            trackSource(o);
            o.connect(g(vol * 1.12, 0.001, Math.min(dur, 0.2), 0.02));
            const n = noiseSrc(ctx, at, 0.03);
            const hp = filt("highpass", 1900);
            // 共有フィルタのときは出口が固定なので、音量gainは
            // フィルタの前(ノイズ側)に置く。パンありのときも同じ形でよい。
            const ng = g(vol * 0.42, 0.001, 0.02, 0.01, hp);
            n.connect(ng); // ビーターの芯
            break;
        }
        case "snare": {
            // スネアが強すぎたので全体に弱めた。帯域も少し下げて刺さりを減らし、
            // 胴の音を相対的に残して「タッ」と丸い打撃にする。
            const n = noiseSrc(ctx, at, dur);
            const bp = filt("bandpass", 2050, 0.7);
            n.connect(g(vol * 0.52, 0.001, Math.min(dur, 0.11), 0.02, bp));
            const n2 = noiseSrc(ctx, at, dur);
            const hp = filt("highpass", 6200);
            n2.connect(g(vol * 0.18, 0.001, Math.min(dur, 0.06), 0.01, hp)); // スナッピーの芯
            tone("triangle", 196, g(vol * 0.42, 0.001, 0.07, 0.02));
            break;
        }
        case "hat":
        case "openhat":
        case "crash":
        case "shaker": {
            const n = noiseSrc(ctx, at, dur);
            const hp = filt("highpass", inst === "shaker" ? 6600 : 9400);
            const dec = inst === "hat" ? 0.034 : inst === "shaker" ? 0.07 : inst === "openhat" ? 0.26 : 0.95;
            n.connect(g(vol * (inst === "crash" ? 0.58 : 0.46), inst === "shaker" ? 0.012 : 0.001, Math.min(dur, dec), 0.01, hp));
            break;
        }
        case "tom": {
            const base = freq;
            const o = osc(ctx, "sine", base * 1.4, at, dur, base * 0.8);
            o.connect(g(vol * 0.9, 0.001, Math.min(dur, 0.3), 0.03));
            break;
        }
        case "clap": {
            const bp = filt("bandpass", 1650, 1.6);
            for (const off of [0, 0.018, 0.036]) {
                const n = noiseSrc(ctx, at + off, dur);
                n.connect(g(vol * 0.55, 0.001, off === 0.036 ? Math.min(dur, 0.22) : 0.03, 0.01, bp));
            }
            break;
        }
        // ---- v316で増やした楽器(どれも短く切れる音。包むパッド系ではない) ----
        case "ebass": { // エレキベースのピック弾き(ベースのオクターブ上重ね用)
            const dest = lp(3200);
            tone("sawtooth", freq, g(vol * 0.5, 0.001, Math.min(dur, 0.16), 0.22, dest));
            tone(dutyWave(ctx, 0.35), freq, g(vol * 0.42, 0.001, Math.min(dur, 0.2), 0.28, dest));
            tone("sine", freq * 2, g(vol * 0.16, 0.001, 0.04, 0.01, dest)); // ピックの芯
            break;
        }
        case "pizz": { // 弦のピチカート(低音の重ね・対旋律の土台)
            const dest = lp(3800);
            tone("triangle", freq, g(vol * 0.85, 0.001, Math.min(dur, 0.3), 0.03, dest));
            tone("sawtooth", freq, g(vol * 0.22, 0.001, Math.min(dur, 0.12), 0.02, dest));
            tone("sine", freq * 3, g(vol * 0.1, 0.001, 0.05, 0.01, dest));
            break;
        }
        case "epiano": { // エレクトリックピアノ(コード刻み・アルペジオの重ね)
            const dest = lp(5200);
            tone("sine", freq, g(vol * 0.8, 0.001, Math.min(dur, 0.7), 0.1, dest));
            tone("sine", freq * 2, g(vol * 0.3, 0.001, Math.min(dur, 0.3), 0.04, dest));
            tone("sine", freq * 3.98, g(vol * 0.16, 0.001, 0.09, 0.01, dest)); // ティンの芯
            break;
        }
        case "clav": { // クラビネット(ファンクな刻み)
            const dest = lp(4600);
            tone(dutyWave(ctx, 0.22), freq, g(vol * 0.55, 0.001, Math.min(dur, 0.18), 0.05, dest));
            tone("triangle", freq * 2, g(vol * 0.2, 0.001, 0.07, 0.01, dest));
            break;
        }
        case "flute": { // フルート(対旋律。息のノイズを薄く混ぜる)
            const dest = lp(5600);
            const o = tone("sine", freq, g(vol * 0.85, 0.012, 0.06, 0.82, dest));
            const lfo = osc(ctx, "sine", 5.2, at, dur);
            const lg = trackNode(ctx.createGain());
            lg.gain.setValueAtTime(0, at);
            lg.gain.linearRampToValueAtTime(freq * 0.006, at + Math.min(0.3, dur));
            lfo.connect(lg); lg.connect(o.frequency);
            tone("sine", freq * 2, g(vol * 0.14, 0.014, 0.08, 0.5, dest));
            const n = noiseSrc(ctx, at, dur);
            const bp = filt("bandpass", Math.max(900, freq * 2), 1.2);
            n.connect(g(vol * 0.1, 0.02, Math.min(dur, 0.2), 0.3, bp));
            break;
        }
        case "clarinet": { // クラリネット(奇数倍音。低い対旋律向き)
            const dest = lp(3400);
            tone(dutyWave(ctx, 0.5), freq, g(vol * 0.5, 0.01, 0.05, 0.82, dest));
            tone("sine", freq * 3, g(vol * 0.18, 0.012, 0.06, 0.6, dest));
            tone("sine", freq, g(vol * 0.35, 0.01, 0.05, 0.82, dest));
            break;
        }
        case "horn": { // ホルン(ブラスより柔らかい短いスタブ/対旋律)
            const flt = ctx.createBiquadFilter();
            flt.type = "lowpass"; flt.Q.value = 0.9;
            flt.frequency.setValueAtTime(420, at);
            flt.frequency.exponentialRampToValueAtTime(2100 * (0.4 + bright), at + Math.min(0.07, dur * 0.5));
            flt.frequency.exponentialRampToValueAtTime(950, at + dur);
            trackNode(flt); connectHub(flt);
            tone("sawtooth", freq, g(vol * 0.42, 0.014, 0.06, 0.8, flt));
            tone("triangle", freq, g(vol * 0.4, 0.014, 0.06, 0.8, flt));
            break;
        }
        case "mutegtr": { // ミュートギターのチャック(裏拍コンピング)
            const dest = lp(3000);
            tone(dutyWave(ctx, 0.3), freq, g(vol * 0.5, 0.001, Math.min(dur, 0.09), 0.02, dest));
            tone("triangle", freq, g(vol * 0.45, 0.001, Math.min(dur, 0.12), 0.02, dest));
            const n = noiseSrc(ctx, at, 0.04);
            const bp = filt("bandpass", 2400, 1.0);
            n.connect(g(vol * 0.3, 0.001, 0.03, 0.01, bp)); // 弦を叩く音
            break;
        }
        case "tamb": { // タンバリン(ハットの重ね・16分のゴースト)
            const n = noiseSrc(ctx, at, dur);
            const hp = filt("highpass", 7200);
            n.connect(g(vol * 0.5, 0.001, Math.min(dur, 0.09), 0.01, hp));
            tone("sine", 6300, g(vol * 0.12, 0.001, 0.05, 0.01));
            tone("sine", 8400, g(vol * 0.08, 0.001, 0.04, 0.01));
            break;
        }
        case "rim": { // リムショット(クラップ/スネアの重ね・ジャズの小物)
            tone("triangle", 840, g(vol * 0.5, 0.001, 0.035, 0.01));
            tone("sine", 1720, g(vol * 0.22, 0.001, 0.025, 0.01));
            const n = noiseSrc(ctx, at, 0.05);
            const bp = filt("bandpass", 3800, 1.4);
            n.connect(g(vol * 0.45, 0.001, 0.03, 0.01, bp));
            break;
        }
        case "conga": { // コンガ/ボンゴ(音程のある手太鼓。midiで高さを変える)
            const o = osc(ctx, "sine", freq * 1.25, at, dur, freq * 0.92);
            o.connect(g(vol * 0.85, 0.001, Math.min(dur, 0.22), 0.02));
            tone("sine", freq * 2.4, g(vol * 0.18, 0.001, 0.05, 0.01));
            const n = noiseSrc(ctx, at, 0.04);
            const bp = filt("bandpass", 1600, 1.1);
            n.connect(g(vol * 0.25, 0.001, 0.03, 0.01, bp));
            break;
        }
        case "taiko": { // 大太鼓(キックの重ね・山場の頭)
            const o = ctx.createOscillator();
            o.type = "sine";
            o.frequency.setValueAtTime(118, at);
            o.frequency.exponentialRampToValueAtTime(52, at + 0.11);
            o.frequency.exponentialRampToValueAtTime(44, at + Math.min(dur, 0.45));
            o.start(at); o.stop(at + dur + 0.08);
            trackSource(o);
            o.connect(g(vol * 1.05, 0.001, Math.min(dur, 0.34), 0.02));
            const n = noiseSrc(ctx, at, 0.06);
            const lpN = filt("lowpass", 900);
            n.connect(g(vol * 0.5, 0.001, 0.05, 0.01, lpN)); // 皮の叩き
            break;
        }
        case "noise": {
            const n = noiseSrc(ctx, at, dur);
            const flt = filt("bandpass", Math.max(120, freq * 2), 0.9);
            n.connect(g(vol * 0.7, 0.004, dur * 0.6, 0.25, flt));
            break;
        }
    }
    noteBox = prevBox;
}
/* v314: 工房2の効果音プリセット32種と再生部は外した。
   効果音は本編 AudioSys の旧経路(mp3)へ戻している(アダプタ部参照)。 */
const TRACKS = [
    { id: "lead", name: "メロディ", color: "#ffd43b" },
    { id: "sub", name: "副旋律", color: "#f783ac" },
    { id: "harm", name: "ハモリ・対旋律", color: "#ffa94d" },
    { id: "bass", name: "ベース", color: "#69db7c" },
    { id: "arp", name: "アルペジオ", color: "#63e6be" },
    { id: "pad", name: "コード刻み", color: "#b197fc" },
    { id: "kick", name: "キック", color: "#fa5252" },
    { id: "snare", name: "スネア", color: "#f783ac" },
    { id: "hat", name: "ハット", color: "#66d9e8" },
];
const M = (s) => s.trim().split(/\s+/).map((t) => (t === "-" ? null : parseInt(t, 10)));
const C = (root, kind) => kind === "maj" ? [root, root + 4, root + 7] : kind === "min" ? [root, root + 3, root + 7]
    : kind === "7" ? [root, root + 4, root + 7, root + 10] : kind === "maj7" ? [root, root + 4, root + 7, root + 11]
        : [root, root + 3, root + 7, root + 10];
// 全曲ゼロから作り直したAセクション(4小節)。expandPatternでB→A'→サビを足して16小節ループにする。
// 旋律・コード進行・編成は全部新しくした。ベースは曲ごとに音色を変え、
// ウッドベースとシンセベースの2種類を新しく足した。
// 決まり: 調の外の音なし、拍の頭はコードの音に着地、大きく跳ぶのは山場(主に3小節目)だけ。
// 主旋律は8ビット音色で真ん中、ほぼ繋げて流す(離し具合は約2%)。
// 低い音も使う: 低い音で始まる/締める曲と、全曲のフレーズ頭の低い重ね・小節頭の深いベース。
// 曲ごとにリズム/ベース/アルペジオ/刻み/スウィング/旋律の形を変え、同じ型に聞こえないようにした。
// ピコピコ感は少しだけ弱める: 8ビットの丸めを前回より少し強め、高域の持ち上げも少し戻す。
const BGM_SEEDS = [
    {
      id: "battle",
      name: "バトル！",
      desc: "オートバトルの本編",
      bpm: 174,
      color: "#fa5252",
      leadInst: "sq50",
      harmInst: "sq25",
      bassInst: "synthbass",
      arpInst: "sq12",
      padInst: "pluck",
      chords: [C(43, "min"), C(51, "maj"), C(46, "maj"), C(41, "7")],
      scale: [0, 2, 3, 5, 7, 9, 10],
      melody: M("74 - - 77 - - - - 79 - - 74 - - 67 - 75 - - - - - 79 - 82 - - 77 - - 75 - 86 - - - - - - - - - - 86 - - - - 81 - - - - - 72 - 75 - - 74 - - 75 -"),
      bassStyle: "drive",
      drumStyle: "four",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "シンコペーション×シンセベース",
      swing: 0,
      drumPat: "double",
      bassPat: "sync",
      arpPat: "cascade",
      stabSteps: [0, 10],
      gate: 0.86
    },
    {
      id: "fun-battle",
      name: "たのしいバトル！",
      desc: "明るく跳ねるバトル",
      bpm: 166,
      color: "#ffd43b",
      leadInst: "sq50",
      harmInst: "sq25",
      bassInst: "bass",
      arpInst: "sq12",
      padInst: "marimba",
      chords: [C(43, "maj"), C(40, "min"), C(48, "maj"), C(50, "maj")],
      scale: [0, 2, 4, 6, 7, 9, 11],
      melody: M("74 - 78 - - - 76 - 74 - 67 - - - 72 - 71 - 79 - 88 - - - 83 - 88 - 83 - - - 88 - 88 - - - - - 88 - 84 - - - 76 - 81 - 79 - 78 - - - 86 - 88 - 81 - - -"),
      bassStyle: "octave",
      drumStyle: "four",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "ギャロップ×跳ねる8分",
      swing: 0.06,
      drumPat: "four",
      bassPat: "gallop",
      arpPat: "updown",
      stabSteps: [4, 12],
      gate: 0.82
    },
    {
      id: "boss",
      name: "ボス戦",
      desc: "悪の組織の幹部",
      bpm: 148,
      color: "#9775fa",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "synthbass",
      arpInst: "bell",
      padInst: "pluck",
      chords: [C(44, "min"), C(40, "maj"), C(37, "min"), C(39, "7")],
      scale: [1, 3, 4, 6, 7, 8, 9, 10, 11],
      melody: M("75 - - - 71 - - - 75 - - - 75 - 70 - 68 - - - 71 - - - 68 - - - 68 - - - 73 - - - - - - - 73 - - - 76 - 73 - 75 - - - - - - - 75 - - - 75 - - -"),
      bassStyle: "drive",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "行進の圧×ペダル連打",
      swing: 0,
      drumPat: "march2",
      bassPat: "pedal8",
      arpPat: "down",
      stabSteps: [0],
      gate: 0.82
    },
    {
      id: "field",
      name: "草原フィールド",
      desc: "のんびり冒険",
      bpm: 118,
      color: "#69db7c",
      leadInst: "wave",
      harmInst: "sq12",
      bassInst: "woodbass",
      arpInst: "arpbell",
      padInst: "piano",
      chords: [C(48, "maj"), C(45, "min"), C(41, "maj"), C(43, "maj")],
      scale: [0, 2, 4, 5, 7, 9, 11],
      melody: M("72 - - - - - 74 - 76 - - - - - - - 72 - - - - - - - - - 79 - - - - - 84 - - - - - 83 - 84 - - - - - - - 83 - - - - - - - - - 74 - - - - -"),
      bassStyle: "walk",
      drumStyle: "half",
      arpOn: true,
      padOn: false,
      harmOn: false,
      grooveLabel: "長音の風×ウッドベース",
      swing: 0.05,
      drumPat: "half",
      bassPat: "walk",
      arpPat: "up",
      stabSteps: [],
      gate: 1.15
    },
    {
      id: "town",
      name: "町のテーマ",
      desc: "ほのぼの商店街",
      bpm: 114,
      color: "#ffa94d",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "woodbass",
      arpInst: "piano",
      padInst: "pluck",
      chords: [C(46, "maj"), C(43, "min"), C(51, "maj"), C(41, "maj")],
      scale: [0, 2, 3, 5, 7, 9, 10],
      melody: M("70 - - 77 - - - - 74 - - 70 - - - - 70 - - - - - 77 - 79 - - - - - 77 - 82 - - 84 - - - - - - - 75 - - - - 77 - - - - - 75 - 81 - - - - - 77 -"),
      bassStyle: "walk",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "スウィング×裏拍スタブ",
      swing: 0.28,
      drumPat: "swingbrush",
      bassPat: "walk",
      arpPat: "sparse",
      stabSteps: [6, 14],
      gate: 0.95
    },
    {
      id: "dungeon",
      name: "ダンジョン",
      desc: "暗くて深いところ",
      bpm: 86,
      color: "#748ffc",
      leadInst: "wave",
      harmInst: "sq12",
      bassInst: "tri",
      arpInst: "bell",
      padInst: "wave",
      chords: [C(42, "min"), C(38, "maj"), C(45, "maj"), C(37, "7")],
      scale: [1, 2, 4, 5, 6, 8, 9, 11],
      melody: M("69 - - - - - - - - - - - 69 - - - 66 - - - - - - - - - - - 66 - - - 73 - - - - - - - - - - - 64 - - - 65 - - - - - - - - - - - 68 - - -"),
      bassStyle: "root8",
      drumStyle: "half",
      arpOn: true,
      padOn: false,
      harmOn: false,
      grooveLabel: "ぽつんと長音×深いベース",
      swing: 0,
      drumPat: "slowburn",
      bassPat: "halfnote",
      arpPat: "sparse",
      stabSteps: [],
      gate: 1.35
    },
    {
      id: "victory-bgm",
      name: "勝利の凱旋",
      desc: "ファンファーレ長め",
      bpm: 138,
      color: "#ffd43b",
      leadInst: "sq50",
      harmInst: "sq25",
      bassInst: "bass",
      arpInst: "arpbell",
      padInst: "pluck",
      chords: [C(41, "maj"), C(46, "maj"), C(48, "maj"), C(41, "maj")],
      scale: [0, 2, 4, 5, 7, 9, 10],
      melody: M("72 - - - - - - - 69 - - - - - - - 74 - - - - - - - 77 - - - 74 - - - 84 - - - - - - - 84 - - - - - - - 77 - - - - - - - 72 - - - - - - -"),
      bassStyle: "octave",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "ファンファーレ×マーチ",
      swing: 0,
      drumPat: "march",
      bassPat: "octave",
      arpPat: "updown",
      stabSteps: [0, 8, 12],
      gate: 0.9
    },
    {
      id: "title-bgm",
      name: "タイトル画面",
      desc: "静かにはじまる",
      bpm: 84,
      color: "#3bc9db",
      leadInst: "sq12",
      harmInst: "sq25",
      bassInst: "woodbass",
      arpInst: "arpbell",
      padInst: "piano",
      chords: [C(45, "maj7"), C(42, "min7"), C(50, "maj7"), C(40, "7")],
      scale: [1, 2, 4, 6, 8, 9, 11],
      melody: M("69 - - - - - - - - - - - - - - - 69 - - - - - - - 78 - - - - - - - 81 - - - - - - - - - - - - - - - 83 - - - - - - - 74 - - - - - - -"),
      bassStyle: "root8",
      drumStyle: "none",
      arpOn: true,
      padOn: false,
      harmOn: true,
      grooveLabel: "ドラムなし×壊し分散和音",
      swing: 0.04,
      drumPat: "none",
      bassPat: "halfnote",
      arpPat: "broken",
      stabSteps: [],
      gate: 1.28
    },
    {
      id: "final",
      name: "最終決戦",
      desc: "全部のせ16ボイス",
      bpm: 182,
      color: "#e64980",
      leadInst: "sq25",
      harmInst: "sq50",
      bassInst: "synthbass",
      arpInst: "sq25",
      padInst: "clav",
      chords: [C(40, "min"), C(48, "maj"), C(43, "maj"), C(47, "7")],
      scale: [0, 2, 3, 4, 6, 7, 9, 11],
      melody: M("71 - 69 - 71 - 69 - 67 - 71 - 76 75 78 75 72 - 75 - 76 - - - 79 - 76 - 76 - 78 - 83 - 78 - - - 72 - - - 75 - 71 74 72 69 75 - - - 83 - - - 81 - 79 - 81 - 78 -"),
      bassStyle: "drive",
      drumStyle: "rock",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "16分バースト×ペダルベース",
      swing: 0,
      drumPat: "rock16",
      bassPat: "pedal16",
      arpPat: "updown",
      stabSteps: [7, 10],
      gate: 0.76
    },
    {
      id: "sky",
      name: "空飛ぶ船",
      desc: "雲の上をぐんぐん",
      bpm: 150,
      color: "#4dabf7",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "bass",
      arpInst: "arpbell",
      padInst: "pluck",
      chords: [C(45, "maj"), C(42, "min"), C(50, "maj"), C(40, "maj")],
      scale: [1, 2, 4, 6, 8, 9, 11],
      melody: M("73 - - - - - - - 73 - - - 76 - - - 78 - - - - - - - 85 - - - - - - - 86 - - - - - - - 81 - - - - - - - 83 - - - - - - - 76 - - - - - - -"),
      bassStyle: "drive",
      drumStyle: "rock",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "大空ロングトーン×ロック",
      swing: 0.03,
      drumPat: "rock",
      bassPat: "drive8",
      arpPat: "up",
      stabSteps: [0, 14],
      gate: 1
    },
    {
      id: "harbor",
      name: "夜の港町",
      desc: "灯りと波の音",
      bpm: 98,
      color: "#3bc9db",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "woodbass",
      arpInst: "arpbell",
      padInst: "piano",
      chords: [C(47, "min7"), C(43, "maj7"), C(45, "min"), C(42, "7")],
      scale: [0, 1, 2, 4, 6, 7, 9, 10, 11],
      melody: M("- - - - - - 74 - - - 73 - - - 69 - 71 - - - - - 74 - - - 76 - - - 78 - 84 - - - - - 84 - - - 82 - - - 81 - 82 - - - - - - - - - 85 - - - 78 -"),
      bassStyle: "walk",
      drumStyle: "half",
      arpOn: true,
      padOn: true,
      harmOn: false,
      grooveLabel: "ボサノヴァ×裏拍メロディ",
      swing: 0.07,
      drumPat: "bossa",
      bassPat: "bossa",
      arpPat: "broken",
      stabSteps: [3, 10],
      gate: 0.95
    },
    {
      id: "snow",
      name: "雪山の頂",
      desc: "冷たい風とベル",
      bpm: 132,
      color: "#a5d8ff",
      leadInst: "sq12",
      harmInst: "sq25",
      bassInst: "tri",
      arpInst: "bell",
      padInst: "marimba",
      chords: [C(45, "min"), C(41, "maj"), C(48, "maj"), C(43, "maj")],
      scale: [0, 2, 4, 5, 7, 9, 11],
      melody: M("72 - - 71 - - 71 - - - - 74 - - 77 - 81 - - - - - 79 - 81 - - - - - 81 - 84 - - 83 - - 79 - - - - 81 - - 83 - 83 - - - - - 74 - 71 - - - - - 74 -"),
      bassStyle: "octave",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "ジグ(3連の跳ね)×ベル",
      swing: 0.14,
      drumPat: "jig",
      bassPat: "jig",
      arpPat: "updown",
      stabSteps: [0, 8],
      gate: 0.9
    },
    {
      id: "desert",
      name: "砂漠の遺跡",
      desc: "熱い砂と謎の扉",
      bpm: 142,
      color: "#fab005",
      leadInst: "sq25",
      harmInst: "wave",
      bassInst: "bass",
      arpInst: "sq12",
      padInst: "pluck",
      chords: [C(45, "min"), C(43, "maj"), C(41, "maj"), C(40, "7")],
      scale: [0, 2, 4, 5, 7, 8, 9, 11],
      melody: M("72 - - - - - 72 - 76 - - 72 - - 71 - 67 - - 69 - - 67 - 71 - - 71 - - 69 - 77 - - - - - - - 72 - - 72 - - 74 - 76 - - 77 - - 80 - 83 - - 86 - - 80 -"),
      bassStyle: "drive",
      drumStyle: "rock",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "アンダルシア×タンゴ",
      swing: 0,
      drumPat: "tango",
      bassPat: "tango",
      arpPat: "broken",
      stabSteps: [3, 11],
      gate: 0.85
    },
    {
      id: "pirate",
      name: "海賊船",
      desc: "大砲とジグダンス",
      bpm: 162,
      color: "#e8590c",
      leadInst: "sq50",
      harmInst: "sq25",
      bassInst: "woodbass",
      arpInst: "piano",
      padInst: "pluck",
      chords: [C(43, "min"), C(46, "maj"), C(51, "maj"), C(50, "7")],
      scale: [0, 2, 3, 5, 6, 7, 9, 10],
      melody: M("74 - - 72 - - 67 - - - - 66 - - 69 - 70 - - - - - 70 - 70 - - - - - 78 - 82 - - 79 - - 81 - - - - 78 - - 82 - 81 - - - - - 77 - - - - - - - 74 -"),
      bassStyle: "octave",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "海賊ジグ×ギャロップベース",
      swing: 0.11,
      drumPat: "jig",
      bassPat: "gallop",
      arpPat: "broken",
      stabSteps: [0, 8],
      gate: 0.85
    },
    {
      id: "villain",
      name: "悪の組織アジト",
      desc: "世界征服の作戦室",
      bpm: 146,
      color: "#9775fa",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "synthbass",
      arpInst: "sq12",
      padInst: "horn",
      chords: [C(38, "min"), C(46, "maj"), C(41, "maj"), C(45, "7")],
      scale: [0, 1, 2, 4, 5, 7, 9, 10],
      melody: M("65 - - - - - - - 62 - - - 69 - - - 70 - - - 62 - - - 58 - - - 58 - - - 65 - - - - - - - 65 - - - 65 - - - 67 - - - 69 - - - 73 - - - 67 - - -"),
      bassStyle: "drive",
      drumStyle: "march",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "低い行進×シンコペーション",
      swing: 0,
      drumPat: "march",
      bassPat: "sync",
      arpPat: "octave",
      stabSteps: [4, 12],
      gate: 0.8
    },
    {
      id: "friendship",
      name: "友情のテーマ",
      desc: "仲間と笑う帰り道",
      bpm: 106,
      color: "#69db7c",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "woodbass",
      arpInst: "arpbell",
      padInst: "marimba",
      chords: [C(48, "maj"), C(45, "min"), C(41, "maj"), C(43, "maj")],
      scale: [0, 2, 4, 5, 7, 9, 11],
      melody: M("72 - - - - 74 - - - - - 79 - - - - 72 - - - - 71 - - - - - - - - - - 77 - - - - 79 - - - - - - - - - - 79 - - - - 79 - - - - - - - - - -"),
      bassStyle: "root8",
      drumStyle: "half",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "ワルツ(3拍の揺れ)×マリンバ",
      swing: 0,
      drumPat: "waltz",
      bassPat: "waltz",
      arpPat: "waltz",
      stabSteps: [5, 11],
      gate: 1.2
    },
    {
      id: "minigame",
      name: "かんたんバトル",
      desc: "ぴょんぴょん跳ねる",
      bpm: 190,
      color: "#f783ac",
      leadInst: "sq50",
      harmInst: "sq25",
      bassInst: "bass",
      arpInst: "sq12",
      padInst: "marimba",
      chords: [C(41, "maj"), C(43, "maj"), C(45, "min"), C(48, "maj")],
      scale: [0, 2, 4, 5, 7, 9, 11],
      melody: M("77 - - - 72 - 74 - 77 - - - 77 - 72 - 79 - - - - - 72 - 74 - - - - - 77 - 84 - - - 81 - 74 - 81 - - - 81 - 77 - 84 - - - - - - - 84 - - - - - 79 -"),
      bassStyle: "octave",
      drumStyle: "four",
      arpOn: true,
      padOn: true,
      harmOn: true,
      grooveLabel: "4つ打ち×ぴょんぴょん",
      swing: 0.04,
      drumPat: "four",
      bassPat: "octave",
      arpPat: "octave",
      stabSteps: [4, 12],
      gate: 0.8
    },
    {
      id: "jazz",
      name: "ジャズ酒場",
      desc: "スウィングで乾杯",
      bpm: 134,
      color: "#e599f7",
      leadInst: "sq50",
      harmInst: "sq12",
      bassInst: "woodbass",
      arpInst: "piano",
      padInst: "piano",
      chords: [C(51, "maj7"), C(48, "min7"), C(41, "min7"), C(41, "7")],
      scale: [0, 2, 3, 5, 7, 8, 9, 10],
      melody: M("70 - - - - - 77 - - - 77 - - - 79 - - - 79 - - - 75 - - - - - - - 70 - 80 - - - - - 75 - - - 70 - - - 74 - - - 80 - - - - - - - - - - - 72 -"),
      bassStyle: "walk",
      drumStyle: "half",
      arpOn: false,
      padOn: true,
      harmOn: false,
      grooveLabel: "ジャズスウィング×ウォーキング",
      swing: 0.32,
      drumPat: "swingjazz",
      bassPat: "walk",
      arpPat: "sparse",
      stabSteps: [3, 11],
      gate: 0.95
    },
    {
      id: "reggae",
      name: "南の島レゲエ",
      desc: "のんびりワンドロップ",
      bpm: 94,
      color: "#38d9a9",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "bass",
      arpInst: "marimba",
      padInst: "pluck",
      chords: [C(46, "maj"), C(43, "min"), C(51, "maj"), C(41, "maj")],
      scale: [0, 2, 3, 5, 7, 9, 10],
      melody: M("- - - - - - 67 - - - 69 - - - 70 - - - - - - - 72 - - - 74 - - - 75 - 82 - - - - - 75 - - - 72 - - - 74 - - - - - - - 75 - - - 77 - - - 72 -"),
      bassStyle: "root8",
      drumStyle: "half",
      arpOn: false,
      padOn: true,
      harmOn: true,
      grooveLabel: "レゲエ・ワンドロップ×スカンク",
      swing: 0.1,
      drumPat: "reggae",
      bassPat: "reggae",
      arpPat: "sparse",
      stabSteps: [6, 14],
      gate: 0.9
    },
    {
      id: "techno",
      name: "工場テクノ",
      desc: "機械のリズム",
      bpm: 144,
      color: "#4dabf7",
      leadInst: "sq25",
      harmInst: "sq12",
      bassInst: "synthbass",
      arpInst: "sq12",
      padInst: "clav",
      chords: [C(39, "min"), C(39, "min"), C(42, "maj"), C(46, "maj")],
      scale: [1, 2, 3, 5, 6, 8, 10, 11],
      melody: M("75 - - - - - - - 75 - - - 70 - - - 75 - - - 78 - - - 78 - - - - - - - 85 - - - - - - - 85 - - - 85 - - - 82 - - - 86 - - - 77 - - - - - - -"),
      bassStyle: "drive",
      drumStyle: "four",
      arpOn: true,
      padOn: false,
      harmOn: false,
      grooveLabel: "テクノ×16分ペダル",
      swing: 0,
      drumPat: "techno",
      bassPat: "pedal16",
      arpPat: "octave",
      stabSteps: [],
      gate: 0.72
    },
    {
      id: "festival",
      name: "お祭り太鼓",
      desc: "都節と太鼓の音",
      bpm: 128,
      color: "#ff8787",
      leadInst: "sq50",
      harmInst: "sq12",
      bassInst: "bass",
      arpInst: "marimba",
      padInst: "pluck",
      chords: [C(50, "min"), C(50, "min"), C(46, "maj"), C(45, "7")],
      scale: [1, 2, 5, 6, 9, 10],
      melody: M("74 - - - 77 - - - 74 - - - - - 77 - 69 - - - - - - - 77 - - - 74 - - - 86 - - - 77 - - - 74 - - - - - 77 - 73 - - - - - - - - - - - 73 - - -"),
      bassStyle: "root8",
      drumStyle: "march",
      arpOn: false,
      padOn: true,
      harmOn: true,
      grooveLabel: "祭り太鼓×都節",
      swing: 0,
      drumPat: "festival",
      bassPat: "taiko",
      arpPat: "sparse",
      stabSteps: [0, 12],
      gate: 0.85
    }
  ];
// ---------- 16小節への展開(A→B→A'→サビ) ----------
// 元の4小節をAとして、B(低め・まばらな問いと答え)→A'(Aの変奏、終わりを持ち上げる)
// →サビ(高め・密度を上げ、3小節目の頭で大きく跳ぶ山場)と展開させて、
// 1ループを今までの4倍の16小節にする。同じフレーズの単純な4回繰り返しにはしない。
// Bとサビの旋律は曲ごとに決まった種で作るので、開くたびに同じ曲になる。
// 決まりは全セクション共通: 調の外の音なし、拍の頭はコードの音に着地、
// 大きく跳ぶのはサビの山場だけ。保存済みの旧4小節パターンもここを通して長くする。
function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++)
        h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
}
function rngFrom(seed) {
    let a = seed | 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function expandPattern(p) {
    if (p.melody.length >= 256 && p.chords.length >= 16)
        return p;
    const baseChords = [0, 1, 2, 3].map((i) => p.chords[i % p.chords.length] ?? [60, 64, 67]);
    const baseMelody = Array.from({ length: 64 }, (_, i) => p.melody[i % p.melody.length] ?? null);
    const scalePcs = p.scale && p.scale.length > 0
        ? p.scale
        : [...new Set(baseChords.flat().map((n) => ((n % 12) + 12) % 12))];
    const scaleNotes = [];
    for (let m = 48; m <= 92; m++)
        if (scalePcs.includes(m % 12))
            scaleNotes.push(m);
    const notes = baseMelody.filter((n) => n !== null);
    const sorted = [...notes].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 72;
    const minNote = sorted[0] ?? 60;
    const maxNote = sorted[sorted.length - 1] ?? 84;
    const firstNote = notes[0] ?? median;
    const nearestIdx = (midi) => {
        let best = 0;
        let bestDist = Infinity;
        scaleNotes.forEach((n, i) => { const d = Math.abs(n - midi); if (d < bestDist) {
            bestDist = d;
            best = i;
        } });
        return best;
    };
    const centerIdx = nearestIdx(median);
    const minIdx = nearestIdx(Math.max(50, minNote - 7));
    const maxIdx = nearestIdx(Math.min(89, maxNote + 7));
    const rng = rngFrom(hashSeed(`${p.id}:${p.name}`));
    const pickFrom = (arr) => arr[Math.floor(rng() * arr.length)] ?? arr[0];
    // コード進行もセクションで変える(元の4コードの並べ替えなので調は外れない)。
    // Bもサビも最後は元の4小節目のコードで締めて、次のセクションへつなぐ。
    const bChords = pickFrom([[2, 3, 0, 3], [1, 2, 3, 3], [2, 0, 1, 3]])
        .map((i) => baseChords[i] ?? baseChords[0]);
    const chorusChords = pickFrom([[0, 2, 1, 3], [2, 3, 0, 3], [0, 1, 2, 3]])
        .map((i) => baseChords[i] ?? baseChords[0]);
    const origRhythm = [0, 1, 2, 3].map((bar) => Array.from({ length: 16 }, (_, s) => baseMelody[bar * 16 + s] !== null));
    const density = notes.length / 64;
    const snapIdx = (idx, chord) => {
        const pcs = new Set(chord.map((n) => ((n % 12) + 12) % 12));
        for (let d = 0; d <= 12; d++) {
            for (const cand of d === 0 ? [idx] : [idx - d, idx + d]) {
                const note = scaleNotes[cand];
                if (note !== undefined && pcs.has(note % 12))
                    return cand;
            }
        }
        return idx;
    };
    // 大きく跳ぶのはサビの山場だけ。音階の段数が同じでも都節みたいに半音幅が
    // 大きい調があるので、半音の幅でも跳躍を抑える。
    const clampLeap = (idx, prev, maxLeap) => {
        let i = idx;
        while (i > minIdx && (scaleNotes[i] ?? prev) - prev > maxLeap)
            i--;
        while (i < maxIdx && prev - (scaleNotes[i] ?? prev) > maxLeap)
            i++;
        return i;
    };
    const genSection = (sectionChords, o) => {
        // リズム: 元の曲のリズムの型を土台に、Bは間引いて、サビは足して密度を変える。
        // 後半2小節は前半2小節のリズムをほぼ繰り返して「問いと答え」にする。
        const rhythm = [0, 1, 2, 3].map((bar) => Array.from({ length: 16 }, (_, s) => {
            const base = origRhythm[(bar + o.rhythmShift) % 4]?.[s] ?? false;
            if (base)
                return rng() < o.keep || s === 0;
            return rng() < (s % 2 === 0 ? o.addEven : o.addOdd);
        }));
        for (const bar of [2, 3]) {
            rhythm[bar] = (rhythm[bar - 2] ?? []).map((hit, s) => hit ? s === 0 || rng() < 0.88 : s % 2 === 0 && rng() < o.addEven * 0.7);
        }
        if (o.climax && rhythm[2])
            rhythm[2][0] = true; // 山場の跳躍の着地点を確保
        for (const bar of [0, 1, 2, 3])
            if (rhythm[bar] && !rhythm[bar].some(Boolean))
                rhythm[bar][0] = true;
        const out = Array.from({ length: 64 }, () => null);
        const targetIdx = Math.max(minIdx, Math.min(maxIdx, centerIdx + o.offset));
        // 前のセクションの終わりの音の近くから入って、中心の音域へ寄せていく
        let idx = Math.max(minIdx, Math.min(maxIdx, nearestIdx(o.startNear) + (o.offset < 0 ? -1 : 1)));
        let prevNote = o.startNear;
        for (let bar = 0; bar < 4; bar++) {
            const chord = sectionChords[bar] ?? sectionChords[0] ?? [60, 64, 67];
            for (let s = 0; s < 16; s++) {
                if (!rhythm[bar]?.[s])
                    continue;
                const isClimax = o.climax && bar === 2 && s === 0;
                if (prevNote !== o.startNear || out.some((n) => n !== null)) {
                    let step;
                    if (isClimax) {
                        step = idx > targetIdx + 2 ? 4 : 6; // 大きく跳ぶのはこの山場だけ
                    }
                    else {
                        const r = rng();
                        step = r < 0.62 ? pickFrom([-2, -1, -1, 0, 1, 1, 2])
                            : r < 0.9 ? pickFrom([-4, -3, 3, 4])
                                : pickFrom([-2, 2]);
                        if (idx > targetIdx + 3)
                            step -= 2; // 中心へ戻す力で芯を保つ
                        if (idx < targetIdx - 3)
                            step += 2;
                        else if (idx < targetIdx && rng() < 0.6)
                            step += 1;
                        else if (idx > targetIdx && rng() < 0.6)
                            step -= 1;
                    }
                    idx = Math.max(minIdx, Math.min(maxIdx, idx + step));
                }
                if (prevNote !== null)
                    idx = clampLeap(idx, prevNote, isClimax ? 14 : 9);
                if (s % 4 === 0) {
                    // 拍の頭はコードの音に着地。ただし跳躍の上限は破らない候補から選ぶ
                    const pcs = new Set(chord.map((n) => ((n % 12) + 12) % 12));
                    const maxLeap = isClimax ? 14 : 9;
                    for (let d = 0; d <= 12; d++) {
                        const cand = [idx - d, idx + d].find((c) => {
                            const note = scaleNotes[c];
                            return note !== undefined && pcs.has(note % 12)
                                && (prevNote === null || Math.abs(note - prevNote) <= maxLeap);
                        });
                        if (cand !== undefined) {
                            idx = cand;
                            break;
                        }
                    }
                }
                const note = scaleNotes[idx] ?? median;
                out[bar * 16 + s] = note;
                prevNote = note;
            }
        }
        // セクションの最後の音は、次に来るA(またはA')の頭へ歩いて戻れる音にする
        for (let i = 63; i >= 0; i--) {
            if (out[i] === null)
                continue;
            const chord = sectionChords[3] ?? sectionChords[0] ?? [60, 64, 67];
            const pcs = new Set(chord.map((n) => ((n % 12) + 12) % 12));
            let prevBefore = null;
            for (let j = i - 1; j >= 0; j--) {
                const n = out[j];
                if (n !== null && n !== undefined) {
                    prevBefore = n;
                    break;
                }
            }
            let best = null;
            let bestScore = Infinity;
            for (const cand of scaleNotes) {
                if (!pcs.has(cand % 12) || cand < minNote - 7 || cand > maxNote + 7)
                    continue;
                if (Math.abs(cand - (out[i] ?? cand)) > 7)
                    continue; // 終わりで大きく跳ばない
                if (prevBefore !== null && Math.abs(cand - prevBefore) > 9)
                    continue;
                const score = Math.abs(cand - firstNote) + Math.abs(cand - (out[i] ?? cand)) * 0.4;
                if (score < bestScore) {
                    bestScore = score;
                    best = cand;
                }
            }
            if (best !== null)
                out[i] = best;
            break;
        }
        return out;
    };
    // A': 前半はAそのまま、3小節目は1音階上げて、4小節目の後半を持ち上げてサビへつなぐ
    const aPrime = [...baseMelody];
    const shiftNote = (note, deg) => scaleNotes[Math.max(minIdx, Math.min(maxIdx, nearestIdx(note) + deg))] ?? note;
    for (let s = 0; s < 16; s++) {
        const i = 32 + s;
        const note = aPrime[i];
        if (note === null || note === undefined)
            continue;
        let shifted = shiftNote(note, 1);
        if (s % 4 === 0)
            shifted = scaleNotes[snapIdx(nearestIdx(shifted), baseChords[2] ?? [])] ?? shifted;
        aPrime[i] = shifted;
    }
    for (let s = 8; s < 16; s++) {
        const i = 48 + s;
        const note = aPrime[i];
        if (note === null || note === undefined)
            continue;
        let shifted = shiftNote(note, 2);
        if (s % 4 === 0)
            shifted = scaleNotes[snapIdx(nearestIdx(shifted), baseChords[3] ?? [])] ?? shifted;
        aPrime[i] = shifted;
    }
    const lastNoteOf = (mel) => {
        for (let i = mel.length - 1; i >= 0; i--) {
            const n = mel[i];
            if (n !== null && n !== undefined)
                return n;
        }
        return median;
    };
    const sparse = density < 0.25;
    const bSection = genSection(bChords, {
        offset: -3, keep: 0.72, addEven: sparse ? 0.03 : 0.08, addOdd: 0.02,
        rhythmShift: 1, climax: false, startNear: lastNoteOf(baseMelody),
    });
    const chorus = genSection(chorusChords, {
        offset: 4, keep: 0.95, addEven: sparse ? 0.12 : 0.35, addOdd: sparse ? 0.02 : 0.08,
        rhythmShift: 2, climax: true, startNear: lastNoteOf(aPrime),
    });
    return {
        ...p,
        chords: [...baseChords, ...bChords, ...baseChords, ...chorusChords],
        melody: [...baseMelody, ...bSection, ...aPrime, ...chorus],
    };
}
const BGM_PATTERNS = BGM_SEEDS.map(expandPattern);
// 重ね編成の曲ごとの割り当て(ゼロから作り直した編成)。
// sub=副旋律(主旋律を支える、拍の頭を歩くもう一つの旋律)、
// counter=対旋律(隙間に応える)、chord2=コード刻みの2台目、
// bass2=ベースのオクターブ上重ね、bass3=裏拍で答えるベース、
// bass4=小節終わりの拾いのベース、perc=小物パーカッション、comp=裏拍コンピング。
// ベースは本体+2台目+裏拍+拾い+サブの多層で、音色は曲ごとに変える。
// どれも短く切れる音で、包むパッド系(ファータイプ)は使わない。
const LAYERS = {
  battle: { counter: "horn", sub: "clarinet", chord2: "clav", bass2: "ebass", bass3: "woodbass", bass4: "pizz", perc: "tamb", comp: "mutegtr" },
  "fun-battle": { counter: "flute", sub: "horn", chord2: "epiano", bass2: "ebass", bass3: "synthbass", bass4: "woodbass", perc: "tamb", comp: "mutegtr" },
  boss: { counter: "clarinet", sub: "horn", chord2: "clav", bass2: "ebass", bass3: "woodbass", bass4: "pizz", perc: "taiko", comp: null },
  field: { counter: "flute", sub: "clarinet", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "tri", perc: "tamb", comp: null },
  town: { counter: "clarinet", sub: "flute", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "synthbass", perc: "rim", comp: "mutegtr" },
  dungeon: { counter: "clarinet", sub: "horn", chord2: "epiano", bass2: "pizz", bass3: "woodbass", bass4: "synthbass", perc: "taiko", comp: null },
  "victory-bgm": { counter: "horn", sub: "flute", chord2: "piano", bass2: "ebass", bass3: "woodbass", bass4: "synthbass", perc: "tamb", comp: null },
  "title-bgm": { counter: "flute", sub: "clarinet", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "tri", perc: "none", comp: null },
  final: { counter: "horn", sub: "clarinet", chord2: "clav", bass2: "ebass", bass3: "woodbass", bass4: "pizz", perc: "tamb", comp: "mutegtr" },
  sky: { counter: "flute", sub: "horn", chord2: "epiano", bass2: "ebass", bass3: "woodbass", bass4: "synthbass", perc: "tamb", comp: null },
  harbor: { counter: "flute", sub: "clarinet", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "synthbass", perc: "conga", comp: "mutegtr" },
  snow: { counter: "flute", sub: "clarinet", chord2: "bell", bass2: "pizz", bass3: "woodbass", bass4: "ebass", perc: "tamb", comp: null },
  desert: { counter: "clarinet", sub: "flute", chord2: "mutegtr", bass2: "ebass", bass3: "synthbass", bass4: "woodbass", perc: "conga", comp: "mutegtr" },
  pirate: { counter: "clarinet", sub: "horn", chord2: "epiano", bass2: "ebass", bass3: "synthbass", bass4: "pizz", perc: "tamb", comp: "mutegtr" },
  villain: { counter: "clarinet", sub: "horn", chord2: "clav", bass2: "ebass", bass3: "woodbass", bass4: "pizz", perc: "taiko", comp: null },
  friendship: { counter: "flute", sub: "clarinet", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "tri", perc: "tamb", comp: null },
  minigame: { counter: "flute", sub: "horn", chord2: "epiano", bass2: "ebass", bass3: "synthbass", bass4: "woodbass", perc: "tamb", comp: null },
  jazz: { counter: "clarinet", sub: "flute", chord2: "epiano", bass2: "pizz", bass3: "ebass", bass4: "synthbass", perc: "rim", comp: "mutegtr" },
  reggae: { counter: "horn", sub: "clarinet", chord2: "epiano", bass2: "ebass", bass3: "woodbass", bass4: "synthbass", perc: "conga", comp: "mutegtr" },
  techno: { counter: "clav", sub: "epiano", chord2: "clav", bass2: "ebass", bass3: "woodbass", bass4: "pizz", perc: "tamb", comp: null },
  festival: { counter: "flute", sub: "clarinet", chord2: "marimba", bass2: "ebass", bass3: "woodbass", bass4: "synthbass", perc: "conga", comp: null }
};
const layerOf = (p) => LAYERS[p.id] ?? {
  counter: "flute",
  sub: "clarinet",
  chord2: "epiano",
  bass2: "ebass",
  bass3: "woodbass",
  bass4: "synthbass",
  perc: "tamb",
  comp: null
};
const subCache = new WeakMap;
function subMelodyOf(p) {
  const cached = subCache.get(p);
  if (cached)
    return cached;
  const total = p.melody.length;
  const barTotal = Math.max(1, Math.floor(total / 16));
  const line = Array.from({ length: total }, () => null);
  let prevSub = null;
  for (let step = 0;step < total; step++) {
    const s16 = step % 16;
    if (s16 % 4 !== 0 && s16 !== 10)
      continue;
    const bar = Math.floor(step / 16) % barTotal;
    const chord = p.chords[bar] ?? p.chords[0] ?? [60, 64, 67];
    let melRef = 74;
    for (let d = 0;d <= 16; d++) {
      const m = p.melody[((step - d) % total + total) % total];
      if (m !== null && m !== undefined) {
        melRef = m;
        break;
      }
    }
    const target = Math.max(60, Math.min(76, melRef - 7));
    let best = null;
    let bestScore = Infinity;
    for (const n of chord) {
      for (const oct of [12, 24]) {
        const cand = n + oct;
        if (cand < 57 || cand > 79 || cand === melRef)
          continue;
        const score = Math.abs(cand - target) + (prevSub === null ? 0 : Math.abs(cand - prevSub) * 0.7);
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    line[step] = best;
    if (best !== null)
      prevSub = best;
  }
  subCache.set(p, line);
  return line;
}
const H = (steps, v = 1) => steps.map((s) => [s, v]);
const EVEN = [0, 2, 4, 6, 8, 10, 12, 14];
const ALL16 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const DRUM_PATS = {
    none: {},
    rock: { kick: H([0, 8, 10]), snare: H([4, 12]), hat: H(EVEN, 0.85), openhat: H([14], 0.9) },
    rock16: {
        kick: [[0, 1], [7, 0.8], [8, 1], [10, 0.9]], snare: [[4, 1], [12, 1], [15, 0.35]],
        hat: ALL16.map((s) => [s, s % 4 === 0 ? 1 : s % 2 === 0 ? 0.7 : 0.42]), openhat: H([14], 0.9),
        tomFill: [[12, 0.8, 55], [13, 0.8, 52], [14, 0.9, 50], [15, 1, 47]],
    },
    doom: {
        kick: [[0, 1], [7, 0.85], [8, 1]], snare: H([4, 12]), hat: H(EVEN, 0.6),
        tomFill: [[10, 0.9, 50], [12, 0.9, 47], [14, 1, 43]],
    },
    four: { kick: H([0, 4, 8, 12]), clap: H([4, 12], 0.9), openhat: H([2, 6, 10, 14], 0.9), hat: H([1, 3, 5, 7, 9, 11, 13, 15], 0.5) },
    techno: {
        kick: H([0, 4, 8, 12]), clap: H([4, 12], 0.85), openhat: H([2, 6, 10, 14], 1),
        shaker: ALL16.map((s) => [s, s % 2 === 0 ? 0.55 : 0.32]),
    },
    double: {
        kick: H([0, 4, 8, 12]), snare: H([4, 12]),
        hat: ALL16.map((s) => [s, s % 2 === 0 ? 0.9 : 0.5]), openhat: H([14], 0.8),
        tomFill: [[13, 0.8, 52], [14, 0.9, 50], [15, 1, 47]],
    },
    march: { kick: H([0, 8]), snare: H([4, 12]), shaker: H([0, 4, 8, 12], 0.8), crash: true },
    march2: {
        kick: H([0, 8, 10]), snare: [[4, 1], [12, 1], [14, 0.55], [15, 0.7]], hat: H(EVEN, 0.55), crash: true,
        tomFill: [[12, 0.85, 52], [14, 0.95, 48]],
    },
    half: { kick: H([0, 10]), snare: H([8]), hat: H([2, 6, 10, 14], 0.8) },
    slowburn: {
        kick: H([0]), snare: H([8], 0.85), hat: H([6, 14], 0.45),
        tomFill: [[12, 0.7, 50], [14, 0.8, 45]],
    },
    swingbrush: { kick: H([0, 8], 0.75), snare: H([4, 12], 0.7), shaker: H([0, 3, 6, 8, 11, 14], 0.75) },
    swingjazz: {
        kick: H([0, 8], 0.65), snare: [[4, 0.55], [7, 0.3], [12, 0.55], [15, 0.3]],
        shaker: H([0, 3, 6, 8, 11, 14], 0.9), hat: H([4, 12], 0.8),
    },
    bossa: {
        kick: [[0, 0.85], [7, 0.7], [10, 0.8]], snare: [[3, 0.5], [6, 0.55], [10, 0.5], [14, 0.55]],
        shaker: ALL16.map((s) => [s, s % 2 === 0 ? 0.6 : 0.38]),
    },
    jig: {
        kick: H([0, 8]), snare: H([4, 12], 0.85), shaker: H([0, 3, 6, 8, 11, 14], 0.85),
        tomFill: [[11, 0.8, 52], [14, 0.9, 48]],
    },
    tango: {
        kick: H([0, 3, 6, 8, 11, 14], 0.9), snare: H([4, 12], 0.8), hat: H(EVEN, 0.5),
    },
    waltz: { kick: H([0], 0.9), shaker: H([5, 11], 0.8), snare: H([5, 11], 0.35) },
    gallop: {
        kick: H([0, 2, 3, 8, 10, 11], 0.95), snare: H([4, 12]), hat: H(EVEN, 0.75), openhat: H([14], 0.8),
    },
    reggae: {
        kick: H([8]), snare: H([8], 0.9), hat: H(EVEN, 0.65), shaker: H([2, 6, 10, 14], 0.6),
    },
    festival: {
        kick: [[0, 1], [6, 0.85], [8, 1], [14, 0.9]], snare: H([4, 12], 0.75), shaker: H(EVEN, 0.55),
        tomFill: [[8, 0.9, 50], [10, 0.9, 47], [12, 1, 43], [14, 1, 40]],
    },
};
const BASS_PATS = {
    drive8: { hits: EVEN.map((s) => [s, s === 14 ? "fifth" : "root", 1.7]) },
    pedal8: { hits: EVEN.map((s) => [s, "root", 1.5]) },
    pedal16: { hits: ALL16.map((s) => [s, "root", 0.92]) },
    octave: { hits: EVEN.map((s) => [s, s % 4 === 0 ? "root" : "oct", 1.7]) },
    root8: { hits: [[0, "root", 3.6], [4, "root", 3.6], [8, "fifth", 3.6], [12, "root", 3.6]] },
    walk: { hits: [[0, "root", 3.6], [4, "fifth", 3.6], [8, "third", 3.6], [12, "fifth", 3.6]] },
    halfnote: { hits: [[0, "root", 7.6], [8, "fifth", 7.6]] },
    sync: { hits: [[0, "root", 1.8], [3, "root", 1.2], [6, "oct", 1.8], [8, "root", 1.8], [11, "fifth", 1.2], [14, "root", 1.8]] },
    bossa: { hits: [[0, "root", 3.4], [7, "fifth", 1.2], [8, "root", 3.4], [15, "low5", 1.2]] },
    jig: { hits: [[0, "root", 2.7], [3, "fifth", 2.7], [6, "root", 1.8], [8, "root", 2.7], [11, "fifth", 2.7], [14, "oct", 1.8]] },
    tango: { hits: [[0, "root", 2.7], [3, "root", 2.7], [6, "fifth", 1.8], [8, "root", 2.7], [11, "fifth", 2.7], [14, "oct", 1.8]] },
    oompah: { hits: [[0, "root", 3.4], [4, "fifth", 3.4], [8, "root", 3.4], [12, "fifth", 3.4]] },
    waltz: { hits: [[0, "root", 4.8], [5, "fifth", 2.8], [11, "fifth", 2.8]] },
    gallop: { hits: [[0, "root", 1.9], [2, "root", 0.9], [3, "oct", 0.9], [8, "root", 1.9], [10, "root", 0.9], [11, "fifth", 0.9]] },
    reggae: { hits: [[3, "root", 2.7], [6, "third", 1.8], [11, "fifth", 2.7], [14, "oct", 1.8]] },
    taiko: { hits: [[0, "root", 5.6], [8, "root", 3.6], [14, "fifth", 1.8]] },
};
function scheduleStep(p, step, at0, stepDur, opts, chain) {
    const totalSteps = p.melody.length;
    const barTotal = Math.max(1, Math.floor(totalSteps / 16));
    const bar = Math.floor(step / 16) % barTotal;
    const section = Math.floor(bar / 4); // 0=A 1=B 2=A' 3=サビ
    const barInSection = bar % 4;
    const s16 = step % 16;
    // セクションごとの編成の盛り上がり: Bは引いて、A'で戻し、サビで一番厚くする
    const sectionLead = [1, 0.92, 1.03, 1.1][section] ?? 1;
    const sectionArp = [1, 0.55, 1.1, 1.25][section] ?? 1;
    const sectionHarm = [1, 0.5, 1.1, 1.3][section] ?? 1;
    const sectionStab = [1, 0.7, 1, 1.2][section] ?? 1;
    const sectionDrum = [1, 0.82, 1, 1.08][section] ?? 1;
    // スウィング: 奇数16分を少し遅らせて跳ねさせる(全トラック共通)
    const at = at0 + (s16 % 2 === 1 ? (p.swing ?? 0) * stepDur : 0);
    const chord = p.chords[bar] ?? p.chords[0] ?? [60, 64, 67];
    const root = (chord[0] ?? 60) + opts.keyShift;
    const muted = (t) => opts.mutes[t] === true;
    const gate = p.gate ?? 0.9;
    // 主旋律は8ビット音源(矩形波中心)で真ん中に置く。モノラルの小さいスピーカーでも
    // ステレオの広がりや残響に頼らず、旋律の輪郭と高低差で聞かせる。
    // 保存済みの旧パターンで主旋律がサンプリング系/三角波でも、輪郭のある矩形波に置き換える。
    const eightBit = (inst) => inst === "tri" ? "sq50"
        : ["sq12", "sq25", "sq50", "sq75", "wave"].includes(inst) ? inst : "sq25";
    // 「ファー」と全体を包む持続パッド系(ストリングス/クワイア/オルガン)は曲では使わない。
    const noPad = (inst, fallback) => inst === "strings" || inst === "choir" || inst === "organ" ? fallback : inst;
    // BGM内の8ビット音色は、音量を下げずに音色の「主張」だけ少し弱める。
    // ピコピコ感が強いとのことで、前回の尖らせ(約1割強の丸め)から少しだけ戻して
    // 約2割の丸めにする。主旋律は8ビットのまま、角だけ少し取る。
    const note = (inst, midi, dur, vol, pan = 0, extra = {}) => playNote(inst, midi, at, dur, {
        vol, pan,
        chipSoft: ["sq12", "sq25", "sq50", "sq75", "wave"].includes(inst) ? 0.21 : undefined,
        ...extra,
    }, chain);
    // v316: 何ステップか先に置く音(アルペジオのエコー等)。スウィングも合わせる。
    const noteAt = (inst, midi, dur, vol, pan, extra, stepsAhead) => {
        const sAhead = s16 + stepsAhead;
        const t = at0 + stepsAhead * stepDur + (sAhead % 2 === 1 ? (p.swing ?? 0) * stepDur : 0);
        playNote(inst, midi, t, dur, {
            vol, pan,
            chipSoft: ["sq12", "sq25", "sq50", "sq75", "wave"].includes(inst) ? 0.21 : undefined,
            ...extra,
        }, chain);
    };
    const lay = layerOf(p);
    // 重ねの濃さ: Bは引いて、A'で戻し、サビで一番厚く(展開の差を付ける)
    const sectionLayer = [0.85, 0.45, 1, 1.15][section] ?? 1;
    // メロディ + ハモリ(3度下)
    const mel = p.melody[step % totalSteps];
    if (mel !== null && mel !== undefined) {
        // 次の音までの長さ
        let len = 1;
        while (len < 8 && (p.melody[(step + len) % totalSteps] ?? null) === null)
            len++;
        // 主旋律は一音ずつ叩かず、フレーズとしてつなぐ。繋がりはさらに8%上げて、
        // 離し具合は10%から約2%へ(ほぼ繋がっているが、音の区切りはかすかに分かる):
        // ①音の長さを2%だけ短くして、音間にごく小さい切れ目を作る(長音でも最大0.01秒)
        // ②前の音程から短く滑って入る滑りも、ほぼ弱めずに繋げる
        // ③小節単位で強弱をつける(山場の3小節目が一番強い)。
        // 尖らせるため、フレーズ頭と大きな跳躍には倍音の芯(edge)を足す。
        let prev = null;
        for (let d = 1; d <= totalSteps; d++) {
            const m = p.melody[((step - d) % totalSteps + totalSteps) % totalSteps];
            if (m !== null && m !== undefined) {
                prev = m;
                break;
            }
        }
        const interval = prev === null ? 0 : mel - prev;
        const legatoOpts = {
            prio: 3, // 主旋律は上限で落とさない
            legato: true,
            edge: s16 === 0 || Math.abs(interval) >= 7,
            release: 0.03, // 尾は少しだけ伸ばして繋がりを戻す(切れ目は残す)
            slideFrom: interval === 0 ? undefined
                : mel - Math.sign(interval) * Math.min(Math.abs(interval), 5) * 0.98 + opts.keyShift,
            glide: Math.min(0.055, (0.02 + Math.abs(interval) * 0.005) * 0.98, stepDur * len * 0.4),
        };
        const phraseGain = ([0.95, 1.0, 1.07, 0.97][barInSection] ?? 1) * sectionLead * (s16 === 0 ? 1.03 : s16 % 4 === 0 ? 1.0 : 0.96);
        const nominal = stepDur * len;
        const gap = Math.min(nominal * 0.02, 0.01); // 2%だけ離す(前回10%から繋がりを8%上げた)
        if (!muted("lead")) {
            note(eightBit(p.leadInst), mel + opts.keyShift, nominal - gap, 0.62 * phraseGain, 0, { ...legatoOpts, part: "lead" });
            // v316: サビだけ主旋律のオクターブ上を薄く重ねて山場を光らせる。
            // 真ん中配置のままなのでモノラルでも芯はぶれない。
            if (section === 3 && mel + 12 <= 96)
                note("sq12", mel + 12 + opts.keyShift, nominal - gap, 0.1 * phraseGain, 0, { legato: true, release: 0.03, chipSoft: 0.3, prio: 1, part: "leadOct" });
            // 低い音も旋律で使う: フレーズの頭(小節頭と、長音で始まる小節の真ん中)だけ
            // 主旋律をオクターブ下(高い音は2オクターブ下)で薄く重ねる。主旋律の芯は
            // そのまま真ん中に残るので、小さいモノラルスピーカーでも旋律は埋もれず、
            // 高い山場との高低の対比だけが付く。音程はオクターブ違いなので調もコードも外れない。
            if ((s16 === 0 || (s16 === 8 && (len >= 4 || section === 3))) && mel - 12 >= 47) {
                const lowMel = mel >= 74 ? mel - 24 : mel - 12;
                note("sq50", lowMel + opts.keyShift, nominal - gap, 0.18 * phraseGain, 0, { legato: true, edge: true, release: 0.03, chipSoft: 0.14, prio: 2, part: "leadLow" });
            }
        }
        if (p.harmOn && !muted("harm") && len >= 2) {
            // ハモリは半音4つ下固定にしない(調外の音を量産して音痴になる)。
            // 3度下の候補のうち、今のコードの音→曲全体の調の音、の順で選ぶ。無ければ鳴らさない。
            const chordPcs = new Set(chord.map((n) => ((n % 12) + 12) % 12));
            const scalePcs = new Set(p.scale ?? p.chords.flat().map((n) => ((n % 12) + 12) % 12));
            let harm = null;
            for (const cand of [mel - 4, mel - 3, mel - 5]) {
                const pc = ((cand % 12) + 12) % 12;
                if (chordPcs.has(pc)) {
                    harm = cand;
                    break;
                }
                if (harm === null && scalePcs.has(pc))
                    harm = cand;
            }
            if (harm !== null)
                note(eightBit(p.harmInst), harm + opts.keyShift, nominal - gap * 1.2, 0.16 * phraseGain * sectionHarm, 0.1, { ...legatoOpts, prio: 1, chipSoft: 0.27, edge: false, part: "harm",
                    slideFrom: legatoOpts.slideFrom === undefined ? undefined : legatoOpts.slideFrom - (mel - harm) });
            // v316: ハモリ2台目(6度下)。A'とサビの長い音だけ、反対側に薄く。
            // 候補はコードの音→調の音の順で選び、調外は鳴らさない。
            if (section >= 2 && len >= 3) {
                let harm2 = null;
                for (const cand of [mel - 9, mel - 8, mel - 10]) {
                    const pc = ((cand % 12) + 12) % 12;
                    if (chordPcs.has(pc)) { harm2 = cand; break; }
                    if (harm2 === null && scalePcs.has(pc)) harm2 = cand;
                }
                if (harm2 !== null && harm2 !== harm)
                    note(eightBit(p.harmInst), harm2 + opts.keyShift, nominal - gap * 1.2, 0.1 * phraseGain * sectionHarm, -0.1, { legato: true, release: 0.03, prio: 1, chipSoft: 0.3, part: "harm2" });
            }
        }
    }
    // ベース(曲ごとのパターン表。旧パターンは bassStyle から補う)
    if (!muted("bass")) {
        let bassBase = root;
        while (bassBase < 42)
            bassBase += 12; // 低すぎると小スピーカーで消える
        while (bassBase > 53)
            bassBase -= 12;
        const third = bassBase + (((chord[1] ?? root + 4) - (chord[0] ?? root) + 12) % 12);
        const tones = {
            root: bassBase, fifth: bassBase + 7, oct: bassBase + 12, third, low5: bassBase - 5,
        };
        const legacy = { drive: "drive8", octave: "octave", walk: "walk", root8: "root8" };
        const pat = BASS_PATS[p.bassPat ?? legacy[p.bassStyle]] ?? BASS_PATS.drive8;
        const hitSteps = new Set(pat.hits.map((h) => h[0]));
        for (const [s, toneName, lenSteps] of pat.hits) {
            if (s !== s16)
                continue;
            // ゲートを短く切ってリズムの切れを出す(長音系の曲は gate が大きい)
            note(p.bassInst, tones[toneName], stepDur * lenSteps * gate, s === 0 ? 0.5 : 0.46, 0, { prio: 2, send: false, part: "bass" }); // ベースは残響/ディレイ送りなし(濁りと接続数を減らす)
            // v316: ベース2台目。同じ動きを1オクターブ上でピック/ピチカートで
            // 薄く重ねる。低い音が消える小スピーカーでもベースの動きが聞こえ、
            // 本体と合わせて「2つのベース」の厚みになる。Bでは引く。
            note(lay.bass2, tones[toneName] + (tones[toneName] + 12 <= 72 ? 12 : 0), stepDur * Math.min(lenSteps, 2) * gate, 0.15 * sectionLayer, 0.06, { prio: 1, send: false, part: "bass2" });
        }
        // ベース3台目: 裏拍で答えるベース。本体が休んでいる裏拍(6・14)に、
    // 別の音色で5度/オクターブを短く置いて、歩くような推進力を足す。
    if ((s16 === 6 || s16 === 14) && !hitSteps.has(s16)
        && (section !== 1 || barInSection >= 2))
        note(lay.bass3, s16 === 6 ? tones.fifth : tones.oct,
            stepDur * 1.6 * gate, 0.13 * sectionLayer, -0.08, { prio: 1, send: false, part: "bass3" });
    // ベース4台目: 小節終わりの拾い。次の小節へ渡す一音を別の音色で置く。
    if (s16 === 15 && (section >= 2 || barInSection === 3))
        note(lay.bass4, barInSection === 3 ? tones.fifth : tones.root,
            stepDur * 0.95 * gate, 0.12 * sectionLayer, 0.04, { prio: 1, send: false, part: "bass4" });
    // v316: A'・サビの速い曲では、ベースの空き拍にオクターブ上の
        // ゴーストを入れて推進力を足す(本体とぶつからない位置だけ)。
        if (section >= 2 && p.bpm >= 128 && s16 % 4 === 2 && !hitSteps.has(s16))
            note(lay.bass2, bassBase + 12, stepDur * 1.4 * gate, 0.11, -0.06, { prio: 1, send: false, part: "bass2" });
        // ベースの深さ: 小節頭だけルートのオクターブ下を重ねる。サブベースの芯に
        // ベース音色の倍音も少し混ぜるので、低い音が小さいスピーカーでも輪郭だけは残る。
        // ルート自体がすでに低い小節では重ねない(濁るだけなので)。
        if (s16 === 0 && bassBase >= 45) {
            note("subbass", bassBase - 12, stepDur * 6 * gate, 0.3, 0, { prio: 2, send: false, part: "sub" });
            note(p.bassInst, bassBase - 12, stepDur * 3 * gate, 0.18, 0, { prio: 2, send: false, part: "sub" });
        }
        // v316: 半小節目にも5度のサブを置いて、低音の土台を切らさない。
        if (s16 === 8 && bassBase >= 45)
            note("subbass", bassBase - 5, stepDur * 6 * gate, 0.2 * sectionLayer, 0, { prio: 2, send: false, part: "sub" });
    }
    // アルペジオ(曲ごとに動きを変える: 上行/下行/往復/壊し/オクターブ/16分/まばら/ワルツ)
    if (p.arpOn && !muted("arp")) {
        const arpPat = p.arpPat ?? "up";
        const rate = arpPat === "cascade" ? 1 : arpPat === "sparse" ? 4 : 2;
        const waltzHit = arpPat === "waltz" && (s16 === 0 || s16 === 5 || s16 === 11);
        if (waltzHit || (arpPat !== "waltz" && s16 % rate === 0)) {
            const tones = [...chord.map((n) => n + 12 + opts.keyShift), (chord[0] ?? 60) + 24 + opts.keyShift];
            const seqs = {
                up: [0, 1, 2, 3], down: [3, 2, 1, 0], updown: [0, 1, 2, 3, 2, 1],
                broken: [0, 2, 1, 3], octave: [0, 3, 1, 3, 2, 3], cascade: [0, 1, 2, 3, 2, 1],
                sparse: [0, 2, 1, 3], waltz: [0, 1, 2],
            };
            const seq = seqs[arpPat] ?? seqs.up;
            const idx = arpPat === "waltz" ? (s16 === 0 ? 0 : s16 === 5 ? 1 : 2)
                : Math.floor((bar * 16 + s16) / rate) % seq.length;
            const toneIdx = Math.min(seq[idx] ?? 0, tones.length - 1);
            // 小節頭のアルペジオだけオクターブ下げて、低い音域にも動きを作る
            const arpMidi = (tones[toneIdx] ?? 72) - (s16 === 0 ? 12 : 0);
            const arpVol = (arpPat === "cascade" ? 0.1 : 0.12) * sectionArp;
            const arpPan = s16 % 4 === 0 ? -0.2 : 0.2;
            note(p.arpInst, arpMidi, stepDur * (arpPat === "cascade" ? 1.1 : 1.5) * gate, arpVol, arpPan, { prio: 1, part: "arp" });
            // v316: アルペジオ2台目。同じ音を別音色(エレピ/ベル等)で反対側に
            // 薄く重ね、8分遅れのエコーも足して広がりを作る(Bでは引く)。
            note(lay.chord2, arpMidi, stepDur * 1.5 * gate, arpVol * 0.6 * sectionLayer, -arpPan, { prio: 1, part: "arp2" });
            if (section !== 1 && rate >= 2)
                noteAt(p.arpInst, arpMidi, stepDur * 1.2 * gate, arpVol * 0.45, -arpPan, { prio: 1, part: "arpEcho" }, 2);
        }
    }
    // コード刻み: 持続させず、短いスタブでリズムに置く(包む音にしない)。置き場所は曲ごと。
    const stabSteps = p.stabSteps ?? [0, 7, 10];
    if (p.padOn && !muted("pad") && stabSteps.includes(s16)) {
        // ルートだけ低い位置に置いてボイシングを広げる(他は今まで通り上)
        chord.forEach((n, i) => note(noPad(p.padInst, "pluck"), (i === 0 ? n : n + 12) + opts.keyShift, stepDur * 1.15 * gate, 0.11 * sectionStab, -0.15 + i * 0.1, { prio: 1, part: "stab" }));
        // v316: コード刻み2台目。別音色・別ボイシング(ルートも上、最高音は
        // さらに上)で反対側に薄く重ね、和音の面を広げる。
        chord.forEach((n, i) => note(lay.chord2, (n + 12 + (i === chord.length - 1 ? 12 : 0)) + opts.keyShift, stepDur * 1.3 * gate, 0.07 * sectionStab * sectionLayer, 0.18 - i * 0.09, { prio: 1, part: "stab2" }));
    }
    // v316: 裏拍コンピング。ミュートギターのチャックで拍の隙間を埋める
    // (スタブの位置とは重ねない)。コードの音だけなので調は外れない。
    if (lay.comp && !muted("pad") && section !== 1 && [2, 6, 10, 14].includes(s16) && !stabSteps.includes(s16)) {
        const compTones = [chord[1] ?? root + 4, chord[2] ?? root + 7, (chord[0] ?? root) + 12];
        compTones.forEach((n, i) => note(lay.comp, n + 12 + opts.keyShift, stepDur * 0.9, 0.085 * sectionLayer, -0.12 + i * 0.12, { prio: 1, send: false, part: "comp" }));
    }
    // v316: 対旋律。主旋律の隙間(裏拍)に応える短いフレーズを、曲ごとの
    // 音色で置く。音はコードの音だけ・主旋律より少し低く・反対側に置くので
    // ぶつからず、会話のような広がりになる。Bでは後半だけ。
    if (!muted("harm") && (s16 === 6 || s16 === 14) && (section !== 1 || barInSection >= 2)) {
        let melRef = 72;
        for (let d = 0; d <= 16; d++) {
            const m = p.melody[((step - d) % totalSteps + totalSteps) % totalSteps];
            if (m !== null && m !== undefined) { melRef = m; break; }
        }
        const target = Math.max(60, Math.min(79, melRef - 5));
        let best = null, bestDist = Infinity;
        for (const n of chord) {
            for (const oct of [12, 24]) {
                const cand = n + oct + opts.keyShift;
                if (cand < 57 || cand > 82 || cand === melRef + opts.keyShift) continue;
                const dist = Math.abs(cand - (target + opts.keyShift));
                if (dist < bestDist) { bestDist = dist; best = cand; }
            }
        }
        if (best !== null)
            note(lay.counter, best, stepDur * 2.2 * gate, 0.15 * sectionLayer, -0.18, { prio: 1, part: "counter" });
    }
    // 副旋律: 対旋律(隙間に応える)とは別に、主旋律の少し下を拍の頭で歩いて
    // 支えるもう一つの旋律。音はコードの音だけ・前の音から近い音を選ぶので
    // 調もコードも外れず、主旋律が休む拍でも線が途切れない。
    // Bでは半小節に1回だけ引いて、サビで一番前に出す。
    if (!muted("sub")) {
        const subNote = subMelodyOf(p)[step % totalSteps];
        const subHit = section === 1 ? (s16 === 0 || s16 === 8)
            : section === 3 ? (s16 % 4 === 0 || s16 === 10)
            : s16 % 4 === 0;
        if (subNote !== null && subNote !== undefined && subHit) {
            const sectionSub = [1, 0.6, 1.1, 1.25][section] ?? 1;
            note(lay.sub, subNote + opts.keyShift, stepDur * 3.4 * Math.max(gate, 0.85),
                0.14 * sectionSub, 0.16, { prio: 2, legato: true, release: 0.05, part: "sub" });
        }
    }
    // ドラム(曲ごとのパターン表。旧パターンは drumStyle から補う)
    const legacyDrum = { rock: "rock", four: "four", march: "march", half: "half", none: "none" };
    const dpat = DRUM_PATS[p.drumPat ?? legacyDrum[p.drumStyle]] ?? {};
    const drum = (inst, vol, pan = 0, midi = 60) => note(inst, midi, stepDur * 2, vol * sectionDrum, pan, { prio: (inst === "kick" || inst === "snare" || inst === "clap" || inst === "tom" || inst === "taiko") ? 2 : 1, send: false, part: "drum" }); // ドラムは送りなしで切れを残す
    const hitAt = (list) => (list ?? []).some(([s]) => s === s16);
    const hits = (list, inst, baseVol, track, pan = 0) => {
        if (muted(track))
            return;
        for (const [s, v] of list ?? [])
            if (s === s16)
                drum(inst, baseVol * v, pan);
    };
    hits(dpat.kick, "kick", 0.88, "kick");
    hits(dpat.snare, "snare", 0.46, "snare"); // スネアは弱めに(強すぎた)
    hits(dpat.clap, "clap", 0.5, "snare");
    hits(dpat.hat, "hat", 0.38, "hat", 0.2);
    hits(dpat.openhat, "openhat", 0.4, "hat", 0.2);
    hits(dpat.shaker, "shaker", 0.34, "hat", 0.25);
    // v316: ドラムの重ね。1つずつだった打楽器を二重にして厚みを作る。
    // キックの頭に大太鼓、スネアにクラップ(クラップ主体の曲はリム)、
    // ハットの隙間に小物パーカッション。音量は本体よりかなり下げる。
    if (!muted("kick") && hitAt(dpat.kick) && s16 % 8 === 0 && (section >= 2 || lay.perc === "taiko"))
        drum("taiko", 0.42 * sectionLayer, -0.05);
    if (!muted("snare") && hitAt(dpat.snare) && !hitAt(dpat.clap))
        drum("clap", 0.11 * sectionLayer, -0.14);
    if (!muted("snare") && hitAt(dpat.clap) && !hitAt(dpat.snare))
        drum("rim", 0.26 * sectionLayer, -0.14);
    if (!muted("hat") && section !== 1) {
        if (lay.perc === "tamb" && s16 % 2 === 1)
            drum("tamb", (s16 % 4 === 3 ? 0.16 : 0.1) * sectionLayer, -0.22);
        else if (lay.perc === "conga" && [3, 6, 11, 14].includes(s16))
            drum("conga", 0.3 * sectionLayer, s16 % 2 === 0 ? 0.24 : -0.24, s16 === 6 || s16 === 14 ? 57 : 62);
        else if (lay.perc === "rim" && (s16 === 7 || s16 === 15))
            drum("rim", 0.2 * sectionLayer, -0.2);
        else if (lay.perc === "taiko" && barInSection === 3 && s16 === 14)
            drum("taiko", 0.38, 0.05);
    }
    // v316: サビ最後の小節にゴーストスネアの盛り上げ(フィルへの助走)。
    if (!muted("snare") && section === 3 && barInSection === 3 && dpat.snare && [13, 14, 15].includes(s16) && !hitAt(dpat.snare))
        drum("snare", [0.1, 0.15, 0.22][s16 - 13] ?? 0.1, 0.08);
    const chorusCrash = bar === 12 && s16 === 0
        && !["none", "waltz", "reggae", "bossa", "swingjazz", "swingbrush", "slowburn", "half"].includes(p.drumPat ?? "");
    if (((dpat.crash && bar === 0) || chorusCrash) && s16 === 0 && !muted("hat")) {
        drum("crash", 0.4, -0.3);
        if (chorusCrash && !muted("kick"))
            drum("taiko", 0.5, 0); // v316: サビの頭は大太鼓も重ねる
    }
    if (barInSection === 3 && !muted("kick")) {
        for (const [s, v, midi] of dpat.tomFill ?? [])
            if (s === s16)
                drum("tom", 0.7 * v, 0, midi);
    }
}
// BGM再生(先読みスケジューラ)

/* ============================================================
   chipaudio-v321 アダプタ（ゲーム側）
   - v320: 曲はチップチューン工房2でゼロから作り直した新曲21曲
     (旋律・進行・編成を一新、スネア弱め、ウッド/シンセの
     ベース2種追加、副旋律トラック追加)。割り当ては維持。
   - v320 重さ対策: 加速版(1.18倍速)バッファの先焼きを試合開始
     直後から「壁・低HPが近づいた頃」へ後ろ倒し(開始直後の
     レンダリング2本同時走りを1本に)。レンダリングの予約は
     16ステップ→8ステップ刻みで小分けし、開始も場面切替の
     250ms後へずらして描画・シート読込とぶつけない。
     chipTickは繋ぎ再生中25ms/バッファ再生中100msの可変間隔。
   - v320 同時発音対策: 効果音の同時上限5→12・全体8→16へ。
     上限5だと命中・回避・射撃等が重なった瞬間に後の音が
     無音で落ちる/前の音が止められていた。デコード済み
     バッファ再生は軽いので上限を上げ、優先度の低い音だけが
     止まる形は維持。落ちた回数は state().seDropped で見える。
   - 本編 AudioSys の状態（mode / storyTrack / stage / muted /
     bgmVol / seVol / duck / bgmPending / miniHold）を正として、
     チップチューン工房2の曲(BGM)を鳴らす。
   - 旧mp3 BGM経路（loadFileBgm）と旧シンセBGM（schedule）は止め、
     二重再生を防ぐ。消音・音量・ダッキングは
     AudioSys.bgmGain / seGain 経由でそのまま効く。
   - BGMは1ループ事前レンダリングしたバッファ再生(v314)。
     レンダリング中だけ旧来の先読み再生で繋ぐ。
   - 効果音は差し替え前のmp3: AudioSys.se の旧経路
     （se-*.mp3＋読み込み前の旧シンセ代用）と壁接近キューmp3を
     そのまま使う。読み込みは開始直後から優先順に同時3件。
   - 曲が変わるとステージの色味（.stage / #story-stage の
     data-chip-track と小さな曲名表示）も一緒に変わる。
   ============================================================ */
var ChipTracks = {};
BGM_PATTERNS.forEach(function (p) { ChipTracks[p.id] = p; });

/* バトル: ステージ（テーマ）ごとに曲を割り当てる */
var BATTLE_STAGE_TRACK = {
  day: "fun-battle",        /* 昼の月見リング → たのしいバトル！ */
  dusk: "desert",           /* 夕焼けの月見リング → 砂漠の遺跡 */
  night: "battle",          /* 夜の月見リング → バトル！ */
  deepsea: "dungeon",       /* 深海サンゴリング → ダンジョン */
  moondream: "snow",        /* 月面ゆめリング → 雪山の頂 */
  airship: "sky",           /* 飛行船デッキリング → 空飛ぶ船 */
  festival: "festival",     /* お祭りやぐらリング → お祭り太鼓 */
  starrynight: "harbor"     /* 星降る夜リング → 夜の港町 */
};
/* ストーリー場面: [主曲, 替わり曲]。替わりは旧alt指定のときに使う */
var STORY_SCENE_TRACK = {
  seats: ["friendship", "harbor"],     /* 客席 */
  desk: ["title-bgm", "dungeon"],      /* 夜の机 */
  yard: ["field", "festival"],         /* 特訓場 */
  run: ["field", "festival"],          /* 特訓場・走路 */
  hit: ["techno", "sky"],              /* 打ち込み場 */
  study: ["jazz", "harbor"],           /* 夜の机・座学 */
  meditate: ["dungeon", "title-bgm"],  /* 月明かりの静寂 */
  steps: ["reggae", "harbor"],         /* ステップ練習場 */
  bold: ["boss", "sky"],               /* 門の前 */
  rest: ["harbor", "dungeon"],         /* 夜の席 */
  festival: ["festival", "harbor"],    /* お祭りやぐら */
  corridor: ["friendship", "title-bgm"],/* 帰り道 */
  sea: ["dungeon", "title-bgm"],       /* 深海サンゴ */
  ship: ["sky", "pirate"],             /* 飛行船デッキ */
  arena: ["fun-battle", "battle"],     /* 戦闘場 */
  gate: ["battle", "festival"],        /* 公式戦場 */
  final: ["final", "boss"],            /* 決勝の舞台 */
  ending: ["victory-bgm", "festival"]  /* 満席の客席 */
};
/* 旧SCENESのalt曲名（替わり曲の判定用） */
var STORY_SCENE_ALT = {
  seats: "menu", desk: "deepsea", yard: "festival", run: "festival",
  hit: "airship", study: "nightBgm", meditate: "moon", steps: "nightBgm",
  bold: "airship", rest: "deepsea", festival: "nightBgm", corridor: "moon",
  sea: "moon", ship: "festival", arena: "battle", gate: "festival",
  final: "battle", ending: "festival"
};
/* 場面が取れないときの旧曲名→工房2曲 */
var LEGACY_TRACK = {
  menu: "town", battle: "battle", boss: "boss", bossFast: "final",
  victory: "victory-bgm", deepsea: "dungeon", moon: "title-bgm",
  airship: "sky", festival: "festival", nightBgm: "harbor"
};
var chip = {
  graphReady: false, bgmChain: null, gen: null, fx: null, fxOn: false,
  curId: null, curFast: false, step: 0, nextTime: 0, stepDur: 0.1, restart: false,
  playMode: null, /* "buffer"(小節バッファ再生) | "live"(最終手段) | null */
  seg: null, /* {key,id,fast,gain,sources,nextIdx,nextTime,anchorTime,anchorPos,barDur,loopDur} */
  pending: null, /* {id,fast,offsetMode,since} 次の曲の頭が焼けるまで今の曲を鳴らし続ける */
  tracks: {}, trackOrder: [], renderQueue: [], rendering: null,
  rendersDone: 0, lastRenderMs: null, renderAbandoned: 0, resumeTries: 0, lastResumeAt: 0, preRenderId: null,
  segUnderruns: 0, liveStarts: 0, lastSwitchWaitMs: null, prefetchKey: null,
  segRenders: 0, lastSegMs: null, renderingPending: null,
  miniId: null, miniMuted: false,
  orgLatchScene: null, lastError: null, sePlayed: 0, seDropped: 0, bgmSwitches: 0
};
/* v328 BGM再生のやり方(音の途切れ対策・やり方の変更):
   v327までは「1ループ全部焼けるまで、1音ずつ予約する重い繋ぎ再生」
   だった。実機では焼き上がるまでの数秒〜十数秒、同時発音上限で
   音が間引かれて途切れて聞こえた。曲切替のたびにそれが起きる。
   v328は小節(16ステップ)ごとのバッファを順に焼き、焼けた小節から
   すぐバッファ再生する(小節の尾は次の小節へ重ねて鳴らすので
   残響・ディレイの継ぎ目も従来どおり)。焼く速さは再生より
   ずっと速い(1小節の焼き約0.2秒 < 1小節の長さ約2秒)ので、
   再生が焼きに追いつくことはまずない。
   曲切替時は今の曲を止めずに鳴らし続け、次の曲の最初の小節が
   焼けた瞬間にクロスフェードする。無音の間も、重い繋ぎ再生の
   間も作らない。先焼き中の曲より今ほしい曲を常に優先し、
   途中で捨てた曲の焼けた小節は残して再開できるようにする。
   1音ずつのライブ再生は、オフライン描画が使えない/失敗した
   ときだけの最終手段。ライブ用の残響・ディレイ回路はライブ
   再生中だけつなぎ、バッファ再生中は音声スレッドから外す。 */
var CHIP_TICK_MS = 25;
var CHIP_LOOKAHEAD = 0.9; /* ライブ再生(最終手段)用 */
var CHIP_FAST = 1.18;
var CHIP_TAIL_SEC = 0.9; /* 小節の尾(残響・ディレイ)を次の小節へ重ねる分 */
var CHIP_TRACK_KEEP = 3; /* 保持する曲の小節バッファ一式の数 */
var CHIP_SEG_STEPS = 16;

function chipKey(id, fast) { return fast ? id + "@fast" : id; }
function chipLoopDur(pat, fast) {
  return (60 / (pat.bpm * (fast ? CHIP_FAST : 1)) / 4) * pat.melody.length;
}
function chipFadeGainNode(g, sec) {
  if (!g || !actx) return;
  var t = actx.currentTime;
  try {
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(0, t + (sec || 0.03));
  } catch (e) {}
  setTimeout(function () { try { g.disconnect(); } catch (e) {} }, 300);
}
/* ライブ再生用の残響・ディレイは、使っていない間は回路から外す。
   つなぎっぱなしだと無音でも畳み込みとフィードバックが回り続け、
   音声スレッドを圧迫して途切れの遠因になる */
function chipSetLiveFx(on) {
  if (!chip.fx || chip.fxOn === !!on) return;
  chip.fxOn = !!on;
  try {
    if (on) {
      chip.fx.revGain.connect(master);
      chip.fx.dGain.connect(master);
    } else {
      chip.fx.revGain.disconnect();
      chip.fx.dGain.disconnect();
    }
  } catch (e) {}
}
function chipFadeGeneration() {
  var gen = chip.gen;
  if (!gen) return;
  chip.gen = null; chip.bgmChain = null;
  [gen.dest, gen.rev, gen.dly].forEach(function (g) { chipFadeGainNode(g, 0.03); });
  setTimeout(function () {
    if (chip.playMode !== "live") chipSetLiveFx(false);
  }, 200);
}
function chipNewGeneration() {
  chipFadeGeneration();
  chipSetLiveFx(true);
  var gen = {
    dest: actx.createGain(), rev: actx.createGain(), dly: actx.createGain()
  };
  gen.dest.connect(master);
  gen.rev.connect(reverbSend);
  gen.dly.connect(delaySend);
  chip.gen = gen;
  chip.bgmChain = { ctx: actx, dest: gen.dest, rev: gen.rev, dly: gen.dly };
}
function chipStopSegments(fadeSec) {
  var seg = chip.seg;
  if (!seg) return;
  chip.seg = null;
  chipFadeGainNode(seg.gain, fadeSec || 0.05);
  var stopAt = actx.currentTime + (fadeSec || 0.05) + 0.08;
  seg.sources.forEach(function (src) {
    try { src.stop(stopAt); } catch (e) {}
  });
  setTimeout(function () {
    seg.sources.forEach(function (src) {
      try { src.disconnect(); } catch (e) {}
    });
  }, 400);
}
function chipStopAll() {
  chipStopSegments(0.04);
  chipFadeGeneration();
  chip.playMode = null;
  chip.pending = null;
}
/* いまの演奏位置(ループ内秒)。小節再生/ライブどちらでも取れる */
function chipPosition() {
  if (!chip.curId || !ChipTracks[chip.curId]) return 0;
  var pat = ChipTracks[chip.curId];
  if (chip.playMode === "buffer" && chip.seg) {
    var pos = (chip.seg.anchorPos + (actx.currentTime - chip.seg.anchorTime))
      % chip.seg.loopDur;
    return pos < 0 ? pos + chip.seg.loopDur : pos;
  }
  if (chip.playMode === "live") {
    var stepFloat = chip.step - (chip.nextTime - actx.currentTime) / chip.stepDur;
    var steps = pat.melody.length;
    var m = ((stepFloat % steps) + steps) % steps;
    return m * chip.stepDur;
  }
  return 0;
}
function chipTrackEntry(id, fast) {
  var key = chipKey(id, fast);
  var entry = chip.tracks[key];
  if (!entry) {
    var pat = ChipTracks[id];
    if (!pat) return null;
    var bpm = pat.bpm * (fast ? CHIP_FAST : 1);
    var stepDur = 60 / bpm / 4;
    /* 最初の小節だけ半分(8ステップ)にして、曲切替の頭出しを速くする */
    var segSteps = [], segStarts = [], segDurs = [], accSteps = 0;
    while (accSteps < pat.melody.length) {
      var steps = Math.min(segSteps.length === 0 ? 8 : CHIP_SEG_STEPS,
        pat.melody.length - accSteps);
      segStarts.push(accSteps);
      segSteps.push(steps);
      segDurs.push(steps * stepDur);
      accSteps += steps;
    }
    var segCount = segSteps.length;
    entry = {
      key: key, id: id, fast: !!fast, bpm: bpm, stepDur: stepDur,
      segCount: segCount, segDurs: segDurs, segSteps: segSteps,
      segStarts: segStarts, hintIdx: 0,
      loopDur: stepDur * pat.melody.length,
      segs: new Array(segCount), complete: false, failed: false
    };
    chip.tracks[key] = entry;
    chip.trackOrder.push(key);
    chipEvictTracks();
  }
  return entry;
}
function chipTouchTrack(key) {
  var i = chip.trackOrder.indexOf(key);
  if (i >= 0) chip.trackOrder.splice(i, 1);
  chip.trackOrder.push(key);
}
function chipEvictTracks() {
  while (chip.trackOrder.length > CHIP_TRACK_KEEP) {
    var idx = chip.trackOrder.findIndex(function (k) {
      if (chip.seg && chip.seg.key === k) return false;
      if (chip.pending && chipKey(chip.pending.id, chip.pending.fast) === k) return false;
      if (k === "town") return false;
      return true;
    });
    if (idx < 0) break;
    delete chip.tracks[chip.trackOrder[idx]];
    chip.trackOrder.splice(idx, 1);
  }
}
/* offsetSec の位置の小節が焼けていれば、そこから小節バッファ再生を始める */
function chipStartSegments(id, fast, offsetSec) {
  var entry = chipTrackEntry(id, fast);
  if (!entry || entry.failed) return false;
  var offset = ((offsetSec || 0) % entry.loopDur + entry.loopDur) % entry.loopDur;
  var idx = 0, acc = 0;
  while (idx < entry.segCount - 1 && acc + entry.segDurs[idx] <= offset) {
    acc += entry.segDurs[idx];
    idx++;
  }
  if (!entry.segs[idx]) return false;
  chipStopSegments(0.12);
  chipFadeGeneration();
  var gain = actx.createGain();
  var t = actx.currentTime + 0.03;
  gain.gain.setValueAtTime(0.0001, actx.currentTime);
  gain.gain.linearRampToValueAtTime(1, t + 0.07);
  gain.connect(master);
  chip.seg = {
    key: entry.key, id: id, fast: !!fast, gain: gain, sources: [],
    nextIdx: idx, nextTime: t, firstOffset: offset - acc,
    anchorTime: t, anchorPos: offset, loopDur: entry.loopDur
  };
  chip.playMode = "buffer";
  chip.curId = id;
  chip.curFast = !!fast;
  chipTouchTrack(entry.key);
  chipScheduleSegments();
  return true;
}
/* 焼けた小節を先の分まで予約する。1小節に音源1個だけなので軽い */
function chipScheduleSegments() {
  var seg = chip.seg;
  if (!seg || !actx) return;
  var entry = chip.tracks[seg.key];
  if (!entry) return;
  var horizon = actx.currentTime + Math.min(1.4, Math.max(0.45, entry.segDurs[0] * 0.75));
  var guard = 0;
  while (seg.nextTime < horizon && guard++ < 4) {
    var buf = entry.segs[seg.nextIdx];
    if (!buf) {
      /* 焼きが再生に追いつかれた。数えて、焼けたら現在時刻から再開する */
      if (seg.nextTime < actx.currentTime - 0.03) {
        chip.segUnderruns++;
        seg.nextTime = actx.currentTime + 0.05;
        seg.anchorTime = seg.nextTime;
        var acc = 0;
        for (var i = 0; i < seg.nextIdx; i++) acc += entry.segDurs[i];
        seg.anchorPos = acc;
        seg.firstOffset = 0;
      }
      chipQueueRender(seg.id, seg.fast, 10);
      return;
    }
    var src = actx.createBufferSource();
    src.buffer = buf;
    src.connect(seg.gain);
    var off = seg.firstOffset || 0;
    try { src.start(seg.nextTime, off); } catch (e) { src.start(seg.nextTime); }
    seg.sources.push(src);
    if (seg.sources.length > 6) seg.sources.splice(0, seg.sources.length - 6);
    seg.nextTime += entry.segDurs[seg.nextIdx] - off;
    seg.firstOffset = 0;
    seg.nextIdx = (seg.nextIdx + 1) % entry.segCount;
  }
}
function chipStartLive(id, fast, offsetSec) {
  var pat = ChipTracks[id];
  chipStopSegments(0.05);
  chipNewGeneration();
  var bpm = pat.bpm * (fast ? CHIP_FAST : 1);
  chip.stepDur = 60 / bpm / 4;
  chip.step = Math.floor((offsetSec || 0) / chip.stepDur) % pat.melody.length;
  chip.nextTime = actx.currentTime + 0.06;
  chip.playMode = "live";
  chip.curId = id;
  chip.curFast = !!fast;
  chip.liveStarts++;
  try { setDelayTime((60 / bpm) * 0.75); } catch (e) {}
}

/* ---- 小節ごとの事前レンダリング ---- */
function chipQueueRender(id, fast, prio, hintIdx) {
  if (!id || !ChipTracks[id]) return;
  var entry = chipTrackEntry(id, fast);
  if (!entry || entry.complete || entry.failed) return;
  if (hintIdx != null) entry.hintIdx = hintIdx;
  /* 加速版の先焼き(試合中・低優先)は、切替待ちが無い時に進める */
  if (prio === 1 && id === chip.curId && !!fast !== chip.curFast)
    chip.prefetchKey = entry.key;
  if (chip.rendering === entry.key || chip.renderingPending === entry.key) return;
  for (var i = 0; i < chip.renderQueue.length; i++)
    if (chip.renderQueue[i].key === entry.key) return;
  chip.renderQueue.push({ key: entry.key, id: id, fast: !!fast, prio: prio || 0 });
  chip.renderQueue.sort(function (a, b) { return b.prio - a.prio; });
  chipPumpRender();
}
/* いま焼く価値がある曲か。今ほしい曲(pending/再生中)を最優先し、
   先焼きは他に何も要らない時だけ進める */
function chipRenderWanted(id, fast) {
  if (document.hidden) return false;
  var A = window.AudioSys;
  if (A && (A.muted || A.bgmVol <= 0) && chip.curId) return false;
  /* 切替待ちの曲の頭を最優先。今の曲の残りは切替後に回す
     (今の曲は焼けた小節で鳴り続けられる) */
  if (chip.pending) return chip.pending.id === id && chip.pending.fast === !!fast;
  if (chip.curId === id && chip.curFast === !!fast) {
    /* 再生位置の少し先までだけ焼いて、CPUを焼き続けにしない。
       続きは再生が近づいたら tick がまたキューに入れる */
    var entry = chip.tracks[chipKey(id, fast)];
    if (!entry || entry.complete) return false;
    if (!chip.seg || chip.seg.key !== entry.key) return true;
    var missing = -1;
    for (var i = 0; i < entry.segCount; i++) {
      var idx = (chip.seg.nextIdx + i) % entry.segCount;
      if (!entry.segs[idx]) { missing = i; break; }
    }
    return missing >= 0 && missing <= 4;
  }
  if (chip.prefetchKey === chipKey(id, fast)) return true;
  if (!chip.curId && !chip.pending && id === chip.preRenderId && !fast) return true;
  return false;
}
function chipPumpRender() {
  while (chip.renderQueue.length) {
    var job = chip.renderQueue[0];
    var entry = chip.tracks[job.key];
    if (!entry || entry.complete || entry.failed ||
        !chipRenderWanted(job.id, job.fast)) {
      chip.renderQueue.shift();
      continue;
    }
    var isPendingJob = !!(chip.pending &&
      chipKey(chip.pending.id, chip.pending.fast) === job.key);
    /* 切替待ちの曲の頭だけは、今の曲の焼きと並行して焼く。
       小節の切れ目待ちで切替が遅れるのを防ぐ */
    if (chip.rendering && chip.rendering !== job.key &&
        !(isPendingJob && !chip.renderingPending)) return;
    if (chip.renderingPending && chip.renderingPending !== job.key &&
        chip.rendering) return;
    chip.renderQueue.shift();
    var slot = (isPendingJob && chip.rendering && chip.rendering !== job.key)
      ? "renderingPending" : "rendering";
    chip[slot] = job.key;
    chipRenderTrack(job.id, job.fast, function () {
      chip[slot] = null;
      chipPumpRender();
      chipTick();
    });
    return;
  }
}
function chipRenderTrack(id, fast, done) {
  var pat = ChipTracks[id];
  var entry = chipTrackEntry(id, fast);
  var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC || !pat || !entry) {
    if (entry) entry.failed = true;
    done();
    return;
  }
  /* 焼き込みは32kHz上限。楽器側のローパスは9.2kHz以下が中心で、
     効果音(mp3)は従来どおり端末レートのまま */
  var rate = Math.min(32000, actx ? actx.sampleRate : 32000);
  var t0 = Date.now();
  var segIdx = entry.hintIdx || 0;
  var scanned = 0;
  while (scanned < entry.segCount && entry.segs[segIdx]) {
    segIdx = (segIdx + 1) % entry.segCount;
    scanned++;
  }
  function fail(e) {
    entry.failed = true;
    chip.lastError = String(e);
    done();
  }
  function finish() {
    entry.complete = true;
    chip.rendersDone++;
    chip.lastRenderMs = Date.now() - t0;
    chipTouchTrack(entry.key);
    chipEvictTracks();
    done();
  }
  function renderSegment() {
    /* segsは穴あき配列なので every は使わない(穴を飛ばして真になる) */
    if (entry.segs.filter(function (b) { return !!b; }).length >= entry.segCount) {
      finish();
      return;
    }
    if (entry.segs[segIdx]) {
      segIdx = (segIdx + 1) % entry.segCount;
      renderSegment();
      return;
    }
    if (!chipRenderWanted(id, fast)) {
      /* 今ほしい曲が別にある。焼けた小節は残して、小節の切れ目で譲る */
      chip.renderAbandoned++;
      done();
      return;
    }
    var segStart = entry.segStarts[segIdx];
    var segSteps = entry.segSteps[segIdx];
    var segDur = segSteps * entry.stepDur;
    var frames = Math.ceil((segDur + CHIP_TAIL_SEC) * rate);
    var octx;
    try { octx = new OAC(2, frames, rate); }
    catch (e) { fail(e); return; }
    /* ライブ側と同じ回路をオフライン側に組む(master 0.55→bgmGain の手前まで) */
    var omaster = octx.createGain(); omaster.gain.value = 0.55;
    /* 尾の終わりで小さくフェードして、切り口のプチ音を防ぐ */
    try {
      omaster.gain.setValueAtTime(0.55, segDur + CHIP_TAIL_SEC - 0.18);
      omaster.gain.linearRampToValueAtTime(0.0001, segDur + CHIP_TAIL_SEC);
    } catch (e) {}
    omaster.connect(octx.destination);
    var conv = octx.createConvolver(); conv.buffer = impulse(octx, 0.45, 2.6);
    var revGain = octx.createGain(); revGain.gain.value = 0.9;
    conv.connect(revGain); revGain.connect(omaster);
    var orev = octx.createGain(); orev.gain.value = reverbVol; orev.connect(conv);
    var delay = octx.createDelay(1); delay.delayTime.value = (60 / entry.bpm) * 0.75;
    var fb = octx.createGain(); fb.gain.value = 0.25;
    var dGain = octx.createGain(); dGain.gain.value = 0.42;
    var dHp = octx.createBiquadFilter(); dHp.type = "highpass"; dHp.frequency.value = 420;
    delay.connect(dHp); dHp.connect(fb); fb.connect(delay);
    delay.connect(dGain); dGain.connect(omaster);
    var odly = octx.createGain(); odly.gain.value = delayVol; odly.connect(delay);
    var chain = {
      ctx: octx,
      dest: octx.createGain(), rev: octx.createGain(), dly: octx.createGain()
    };
    chain.dest.connect(omaster);
    chain.rev.connect(orev);
    chain.dly.connect(odly);
    /* 予約は8ステップ刻みで小分けにし、メインスレッドを長く塞がない */
    var step = segStart;
    var segEnd = segStart + segSteps;
    function scheduleChunk() {
      var end = Math.min(segEnd, step + 8);
      offlineScheduling = true;
      try {
        for (; step < end; step++)
          scheduleStep(pat, step, (step - segStart) * entry.stepDur, entry.stepDur,
            { bpm: entry.bpm, keyShift: 0, mutes: {} }, chain);
      } catch (e) { chip.lastError = String(e); noteBox = null; }
      offlineScheduling = false;
      if (step < segEnd) { setTimeout(scheduleChunk, 0); return; }
      var segT0 = Date.now();
      var pr;
      try { pr = octx.startRendering(); }
      catch (e) { fail(e); return; }
      pr.then(function (buf) {
        chip.segRenders++;
        chip.lastSegMs = Date.now() - segT0;
        entry.segs[segIdx] = buf;
        segIdx = (segIdx + 1) % entry.segCount;
        /* 最初の小節が焼けたら、残りを焼きながらすぐ切り替えられる */
        chipTick();
        setTimeout(renderSegment, 0);
      }).catch(fail);
    }
    scheduleChunk();
  }
  renderSegment();
}

function chipEnsureGraph() {
  var A = window.AudioSys;
  if (!A || !A.ctx || !A.bgmGain || !A.seGain) return false;
  if (chip.graphReady && actx === A.ctx) return true;
  try {
    actx = A.ctx;
    master = actx.createGain(); master.gain.value = 0.55;
    master.connect(A.bgmGain);
    var conv = actx.createConvolver(); conv.buffer = impulse(actx, 0.45, 2.6); // 繋ぎ再生用。バッファ再生では残響は焼き込み済み
    var revGain = actx.createGain(); revGain.gain.value = 0.9;
    conv.connect(revGain); revGain.connect(master);
    reverbSend = actx.createGain(); reverbSend.gain.value = reverbVol;
    reverbSend.connect(conv);
    var delay = actx.createDelay(1); delay.delayTime.value = 0.28; delayNode = delay;
    var fb = actx.createGain(); fb.gain.value = 0.25;
    var dGain = actx.createGain(); dGain.gain.value = 0.42;
    var dHp = actx.createBiquadFilter(); dHp.type = "highpass"; dHp.frequency.value = 420;
    delay.connect(dHp); dHp.connect(fb); fb.connect(delay);
    delay.connect(dGain); dGain.connect(master);
    delaySend = actx.createGain(); delaySend.gain.value = delayVol;
    delaySend.connect(delay);
    chip.fx = { revGain: revGain, dGain: dGain };
    chip.fxOn = true;
    chipSetLiveFx(false);
    chip.gen = null;
    chip.bgmChain = null;
    chip.seg = null;
    chip.pending = null;
    chip.playMode = null;
    chip.curId = null;
    chip.graphReady = true;
    return true;
  } catch (e) { chip.lastError = String(e); return false; }
}

var chipStageEl = null;
function chipStoryScene() {
  if (!chipStageEl || !chipStageEl.isConnected)
    chipStageEl = document.getElementById("story-stage");
  var st = chipStageEl;
  return st && st.dataset ? (st.dataset.scene || null) : null;
}
/* 新月カルテル登場の検知（セリフボックスの文面で判定し、場面が変わるまで保持） */
function chipOrgActive(scene) {
  var A = window.AudioSys;
  if (!A || A.mode !== "story") { chip.orgLatchScene = null; return false; }
  if (!chip.orgBoxEl || !chip.orgBoxEl.isConnected)
    chip.orgBoxEl = document.getElementById("story-textbox");
  var box = chip.orgBoxEl;
  /* セリフ文面の読み取りは200msに1回まで */
  var nowMs = Date.now();
  if (chip.orgCheckedAt && nowMs - chip.orgCheckedAt < 200)
    return !!chip.orgLatchScene;
  chip.orgCheckedAt = nowMs;
  var txt = box ? (box.textContent || "") : "";
  if (txt !== chip.orgBoxText) {
    chip.orgBoxText = txt;
    chip.orgBoxHit = /新月カルテル|サキドリ|ナラビヤ|ヨミカゲ/.test(txt);
  }
  if (chip.orgBoxHit) {
    chip.orgLatchScene = scene || chip.orgLatchScene || "__org";
  }
  if (chip.orgLatchScene && scene && chip.orgLatchScene !== scene) {
    chip.orgLatchScene = null;
  }
  return !!chip.orgLatchScene;
}

function chipDesired() {
  var A = window.AudioSys;
  if (chip.miniId) return chip.miniMuted ? null : chip.miniId;
  if (!A || A.miniHold) return null;
  if (A.mode === "battle") {
    if (A.bgmPending) return null;
    var st = (typeof window.stage !== "undefined" && window.stage) ? window.stage : null;
    if (st && BATTLE_STAGE_TRACK[st.id]) return BATTLE_STAGE_TRACK[st.id];
    return LEGACY_TRACK[A.battleTrack] || "battle";
  }
  if (A.mode === "victory") return "victory-bgm";
  if (A.mode === "story") {
    var scene = chipStoryScene();
    if (chipOrgActive(scene)) return "villain";
    var pair = scene ? STORY_SCENE_TRACK[scene] : null;
    if (pair) {
      var alt = STORY_SCENE_ALT[scene];
      return (alt && A.storyTrack === alt) ? pair[1] : pair[0];
    }
    return LEGACY_TRACK[A.storyTrack] || "harbor";
  }
  return "town"; /* home / メニュー */
}

function chipStagePaint(id) {
  var pat = id ? ChipTracks[id] : null;
  try {
    if (document.body) {
      if (id) document.body.dataset.chipTrack = id;
      else delete document.body.dataset.chipTrack;
    }
    var st = document.getElementById("story-stage");
    if (st) {
      if (id) st.dataset.chipTrack = id; else delete st.dataset.chipTrack;
    }
    var label = document.getElementById("chip-track-label");
    if (label) {
      label.textContent = pat ? ("♪ " + pat.name) : "";
      label.style.display = pat ? "" : "none";
      if (pat) label.style.borderColor = pat.color;
    }
    var slabel = document.getElementById("chip-story-label");
    if (slabel) {
      slabel.textContent = pat ? ("♪ " + pat.name) : "";
      slabel.style.display = pat ? "" : "none";
      if (pat) slabel.style.borderColor = pat.color;
    }
  } catch (e) {}
}

function chipTick() {
  var A = window.AudioSys;
  if (!A || !chipEnsureGraph()) return;
  var want = null;
  try { want = chipDesired(); } catch (e) { chip.lastError = String(e); }
  if (document.hidden || A.muted || A.bgmVol <= 0) want = null;
  var wantFast = !!(want && A.mode === "battle" && !chip.miniId &&
    (A.lowHpMusic || A.wallMusic));
  if (!want || !ChipTracks[want]) {
    if (chip.curId || chip.playMode) {
      chip.curId = null;
      chipStopAll();
      chipStagePaint(null);
    }
    return;
  }
  if (actx.state !== "running") {
    /* 着信・画面切替等でAudioContextが止まったまま曲が止まり
       続けるのを防ぐ。タップ待ちにせず1秒に1回まで再開を試す
       (消音・非表示の時は want が null なのでここへ来ない)。
       止まっている間も小節の焼きは進めておく */
    chipQueueRender(want, wantFast, 10);
    var nowMs = Date.now();
    if (nowMs - chip.lastResumeAt >= 1000) {
      chip.lastResumeAt = nowMs;
      chip.resumeTries++;
      try {
        var rp = actx.resume();
        if (rp && rp.then) rp.then(function () { chipTick(); }).catch(function () {});
      } catch (e) {}
    }
    return;
  }
  /* 曲・速度・頭出しの希望が今と違うときは、即止めずに pending にする。
     次の曲の頭の小節が焼けるまで今の曲を鳴らし続け、焼けた瞬間に
     クロスフェードする(無音も重い繋ぎ再生も挟まない) */
  var needSwitch = want !== chip.curId || wantFast !== chip.curFast || chip.restart;
  if (needSwitch) {
    var offsetMode = (want === chip.curId && !chip.restart) ? "pos" : "start";
    if (!chip.pending || chip.pending.id !== want ||
        chip.pending.fast !== wantFast || chip.pending.offsetMode !== offsetMode) {
      chip.pending = { id: want, fast: wantFast, offsetMode: offsetMode, since: Date.now() };
    }
    chip.restart = false;
    chipQueueRender(want, wantFast, 10);
  } else if (chip.pending && chip.pending.id === want && chip.pending.fast === wantFast) {
    chip.pending = null;
  }
  if (chip.pending) {
    var p = chip.pending;
    var offset = 0;
    if (p.offsetMode === "pos" && chip.curId) {
      var pat0 = ChipTracks[chip.curId];
      var frac = chipPosition() / chipLoopDur(pat0, chip.curFast);
      offset = frac * chipLoopDur(ChipTracks[p.id], p.fast);
    }
    var entry = chipTrackEntry(p.id, p.fast);
    if (entry && p.offsetMode === "pos") {
      var acc2 = 0, hint = 0;
      while (hint < entry.segCount - 1 && acc2 + entry.segDurs[hint] <= offset) {
        acc2 += entry.segDurs[hint];
        hint++;
      }
      entry.hintIdx = hint;
    }
    if (entry && entry.failed) {
      /* オフライン描画が使えない端末だけ、最終手段のライブ再生 */
      chip.pending = null;
      chip.bgmSwitches++;
      chipStagePaint(p.id);
      chipStartLive(p.id, p.fast, offset);
    } else if (chipStartSegments(p.id, p.fast, offset)) {
      chip.lastSwitchWaitMs = Date.now() - p.since;
      chip.pending = null;
      chip.bgmSwitches++;
      chipStagePaint(p.id);
      chipQueueRender(p.id, p.fast, 10);
    } else {
      chipQueueRender(p.id, p.fast, 10);
      /* 今の曲が無い(起動直後・消音解除直後)ときは、頭の小節が
         焼けるまで短く待つ。重いライブ再生では始めない */
      if (!chip.playMode) return;
    }
  }
  if (!chip.playMode) return;
  if (chip.playMode === "buffer") {
    chipScheduleSegments();
    /* 再生中の曲の残りの小節も焼き進める */
    chipQueueRender(chip.curId, chip.curFast, 5);
    return;
  }
  /* ライブ再生(最終手段)中だけ、1音ずつの先読み予約をする */
  var pat = ChipTracks[chip.curId];
  if (!pat) return;
  chip.stepDur = 60 / (pat.bpm * (chip.curFast ? CHIP_FAST : 1)) / 4;
  if (chip.nextTime < actx.currentTime + 0.02) chip.nextTime = actx.currentTime + 0.05;
  var guard = 0;
  while (chip.nextTime < actx.currentTime + CHIP_LOOKAHEAD && guard++ < 96) {
    try {
      scheduleStep(pat, chip.step, chip.nextTime, chip.stepDur,
        { bpm: pat.bpm * (chip.curFast ? CHIP_FAST : 1), keyShift: 0, mutes: {} },
        chip.bgmChain);
    } catch (e) { chip.lastError = String(e); noteBox = null; break; }
    chip.nextTime += chip.stepDur;
    chip.step = (chip.step + 1) % pat.melody.length;
  }
}

/* ---- 効果音(差し替え前のmp3、v314で読み込みを前倒し) ----
   音そのものは本編 AudioSys の旧経路(se-*.mp3、読み込み前は旧シンセ代用)。
   再生はデコード済みバッファの即時開始で、遅延はAudioContextの
   出力レイテンシだけになる(latencyHint interactive化とセット)。
   読み込みは v313 の「シートA完了まで保留・同時2件・40ms間隔」だと
   シンセ代用の時間が長く、音の印象が途中で変わるため、開始直後から
   優先順に同時3件で進める(全34件で約168KB、優先度lowで取得)。 */
var SE_CLIP_ORDER = ["click", "select", "cancel", "land", "block", "swing",
  "jump", "bighit", "shoot", "dodge", "justguard", "counter", "parryGun",
  "heal", "charge", "cutin", "special", "explosion", "ko", "win", "lose",
  "go", "vs", "wallwarn", "shield", "summon", "support", "timestop",
  "clash", "slam", "step", "whiff", "whoosh", "cheer"];
var legacySeQueue = [];
var legacySeInFlight = 0;
var legacySeTimer = null;
function legacySePump() {
  legacySeTimer = null;
  var A = window.AudioSys;
  if (!A || !A.ctx) { legacySeQueue = []; return; }
  while (legacySeInFlight < 3 && legacySeQueue.length) {
    var key = legacySeQueue.shift();
    if (A.fileSeBuffers[key] || A.fileSeBuffers[key] === false ||
        A.fileSeLoading[key]) continue;
    legacySeStart(key);
  }
}
function legacySeStart(key) {
  var A = window.AudioSys;
  var G = window.__game;
  var clip = G && G.FILE_SE_CLIPS ? G.FILE_SE_CLIPS[key] : null;
  if (!clip) return;
  A.fileSeLoading[key] = true;
  legacySeInFlight++;
  var done = function () {
    legacySeInFlight--;
    legacySePump();
  };
  var opt = { priority: "low" };
  if (typeof AbortController !== "undefined") {
    var ctl = new AbortController();
    opt.signal = ctl.signal;
    if (A.seAbort) A.seAbort.push(ctl);
  }
  var req;
  try { req = fetch(clip.url, opt); }
  catch (e) { delete opt.priority; req = fetch(clip.url, opt); }
  req.then(function (res) {
    if (!res.ok) throw new Error("http " + res.status);
    return res.arrayBuffer();
  }).then(function (buf) {
    return new Promise(function (resolve, reject) {
      var pr = A.ctx.decodeAudioData(buf, resolve, reject);
      if (pr && pr.catch) pr.catch(reject);
    });
  }).then(function (audio) {
    /* 頭の無音を飛ばす旧版と同じ判定 */
    var ch = audio.getChannelData(0), sr = audio.sampleRate;
    var start = 0, peak = 0;
    var scan = Math.min(ch.length, Math.floor(sr * 0.15));
    for (var i2 = 0; i2 < ch.length; i2++)
      if (Math.abs(ch[i2]) > peak) peak = Math.abs(ch[i2]);
    var thr = Math.max(0.01, peak * 0.08);
    for (var j2 = 0; j2 < scan; j2++)
      if (Math.abs(ch[j2]) > thr) { start = j2 / sr; break; }
    if (start > 0.08) start = 0;
    A.fileSeBuffers[key] = { buffer: audio, start: start };
    A.fileSeLoading[key] = false;
    done();
  }).catch(function (err) {
    A.fileSeLoading[key] = false;
    if (err && err.name === "AbortError") A.pendingAudio.se = true;
    else A.fileSeBuffers[key] = false;
    done();
  });
}
function legacyLoadFileSe(origLoadFileSe) {
  var A = window.AudioSys;
  if (!A || !A.ctx) return;
  var G = window.__game;
  if (!G || !G.FILE_SE_CLIPS) {
    if (origLoadFileSe) origLoadFileSe.call(A);
    return;
  }
  /* v314: シートA完了待ちをやめた(効果音は合計約168KBと小さい)。
     早く揃う分、シンセ代用で鳴る時間が短くなる */
  var keys = SE_CLIP_ORDER.filter(function (k) { return G.FILE_SE_CLIPS[k]; });
  Object.keys(G.FILE_SE_CLIPS).forEach(function (k) {
    if (keys.indexOf(k) < 0) keys.push(k);
  });
  keys.forEach(function (k) {
    if (!A.fileSeBuffers[k] && A.fileSeBuffers[k] !== false &&
        !A.fileSeLoading[k] && legacySeQueue.indexOf(k) < 0)
      legacySeQueue.push(k);
  });
  legacySePump();
}

/* 曲色でステージを染めるCSSと曲名ラベル */
function chipInstallStagePaint() {
  try {
    var css = [
      ".stage::after{content:\"\";position:absolute;inset:0;z-index:1;pointer-events:none;",
      "background:radial-gradient(120% 55% at 50% 0%,var(--chip-tint,transparent) 0%,transparent 62%),",
      "linear-gradient(180deg,transparent 78%,var(--chip-tint,transparent) 130%);opacity:.5}",
      "#chip-track-label{position:absolute;top:6px;left:6px;z-index:2;pointer-events:none;",
      "font:700 10px/1.4 DotGothic16,monospace;color:#eef3ff;background:rgba(6,11,29,.62);",
      "border:2px solid #3a55a0;padding:1px 6px;display:none}",
      "#story-stage::after{content:\"\";position:absolute;inset:0;z-index:1;pointer-events:none;",
      "background:radial-gradient(120% 60% at 50% 0%,var(--chip-tint,transparent) 0%,transparent 65%);opacity:.55}",
      "#chip-story-label{position:absolute;top:6px;left:6px;z-index:5;pointer-events:none;",
      "font:700 10px/1.4 DotGothic16,monospace;color:#eef3ff;background:rgba(6,11,29,.62);",
      "border:2px solid #3a55a0;padding:1px 6px;display:none}"
    ];
    BGM_PATTERNS.forEach(function (p) {
      var hex = p.color.replace("#", "");
      var r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16),
          b = parseInt(hex.slice(4, 6), 16);
      var tint = "rgba(" + r + "," + g + "," + b + ",0.20)";
      css.push('body[data-chip-track="' + p.id + '"] .stage{--chip-tint:' + tint + "}");
      css.push('#story-stage[data-chip-track="' + p.id + '"]{--chip-tint:' + tint + "}");
    });
    var style = document.createElement("style");
    style.id = "chip-stage-paint-v315";
    style.textContent = css.join("\n");
    document.head.appendChild(style);
    var stageEl = document.querySelector(".stage");
    if (stageEl && !document.getElementById("chip-track-label")) {
      var label = document.createElement("div");
      label.id = "chip-track-label";
      label.setAttribute("aria-hidden", "true");
      stageEl.appendChild(label);
    }
    /* ストーリー舞台は遅延読込で後から現れるので、現れたらラベルを足す */
    var tryStoryLabel = function () {
      var st = document.getElementById("story-stage");
      if (st && !document.getElementById("chip-story-label")) {
        var sl = document.createElement("div");
        sl.id = "chip-story-label";
        sl.setAttribute("aria-hidden", "true");
        st.appendChild(sl);
        chipStagePaint(chip.curId);
      }
    };
    tryStoryLabel();
    var storyLabelTimer = setInterval(function () {
      tryStoryLabel();
      if (document.getElementById("chip-story-label"))
        clearInterval(storyLabelTimer);
    }, 800);
  } catch (e) { chip.lastError = String(e); }
}

/* AudioSys への組み込み */
function chipInstall() {
  var A = window.AudioSys;
  if (!A || A.__chipInstalled) return;
  A.__chipInstalled = true;
  /* v320 同時発音: 効果音の上限5・全体8だと、命中/回避/射撃/歓声等が
     重なった瞬間に後の音が無音で落ちたり、前の音が止められたりした
     (「音が同時になると誰かが止まる」)。効果音はデコード済みバッファ
     再生で軽いので上限を12/16へ上げ、優先度の低い音だけが止まる
     形はそのままにする。主旋律はバッファ再生でこの上限の外。 */
  if (A.limits) {
    A.limits.maxSeVoices = 12;
    A.limits.maxVoices = 16;
  }
  if (typeof A.reserveVoice === "function" && !A.__chipReserveWrapped) {
    A.__chipReserveWrapped = true;
    var origReserve = A.reserveVoice;
    A.reserveVoice = function (kind, priority, startAt, endsAt, name) {
      var v = origReserve.call(A, kind, priority, startAt, endsAt, name);
      if (!v && kind === "se") chip.seDropped++;
      return v;
    };
  }
  var noop = function () {};
  /* 旧mp3 BGM経路だけ止める（BGMは工房2産、二重再生なし） */
  A.loadFileBgm = noop;
  A.startFileBgm = function () { return false; };
  A.warmBgmCache = noop;
  /* 効果音は差し替え前へ復帰(v314)。読み込みだけ少しずつに変える */
  var origLoadFileSe = A.loadFileSe;
  A.loadFileSe = function () { legacyLoadFileSe(origLoadFileSe); };
  if (A.ctx) A.loadFileSe();
  /* AudioContextが作られた直後に効果音の読み込みとBGM判定を始める
     (本編の500ms遅延タイマー待ちにしない) */
  var origInit = A.init;
  if (typeof origInit === "function") {
    A.init = function () {
      var r = origInit.apply(A, arguments);
      if (A.ctx) { A.loadFileSe(); chipTick(); }
      return r;
    };
  }
  /* 旧シンセBGMは止め、ダッキング等の期限処理だけ残す */
  A.schedule = function () {
    if (!this.ctx) return;
    var now = this.ctx.currentTime;
    if (this.ducked && now >= this.duckUntil) {
      this.ducked = false; this.duckUntil = 0; this.applyGains(0.25);
    }
    if (this.cutinDuckUntil && now >= this.cutinDuckUntil) {
      this.cutinDuckUntil = 0; this.applyGains(0.08);
    }
    if (this.commentUntil && now >= this.commentUntil) {
      this.commentUntil = 0; this.applyGains(0.12);
    }
    if (this.bgmFade < 1 && now >= this.bgmHoldUntil) {
      this.bgmFade = 1; this.applyGains(0.3);
    }
    if (this.nextT < now + 0.02) this.nextT = now + 0.06;
  };
  /* 効果音は旧経路のまま。壁接近の別名(wallwarn)だけ旧名へ寄せ、
     鳴った回数を数える。音・間隔・優先度は旧版どおり */
  var origSe = A.se;
  A.se = function (name, rateMul, delaySec) {
    var r = origSe.call(A, name === "wallwarn" ? "wallWarn" : name,
      rateMul, delaySec);
    if (r) chip.sePlayed++;
    return r;
  };
  /* 壁接近キューと低HP/壁の加速は維持（キュー音は旧mp3へ復帰） */
  A.updateBattleMusic = function (wall, minHpRate, battleT, speed) {
    if (this.mode !== "battle" || this.bgmPending) return;
    /* v320: 加速版バッファは壁(35秒)/低HP(35%)が近づいた頃に焼き始める。
       試合開始直後の二重レンダリングを避けつつ、必要になる頃には
       焼けている(焼けていなければ通常速度のまま鳴らし続ける)。 */
    if (chip.curId && !chip.miniId &&
        chip.tracks[chipKey(chip.curId, false)] &&
        chip.tracks[chipKey(chip.curId, false)].segs[0] &&
        ((battleT != null && battleT >= 24) || minHpRate <= 0.52))
      chipQueueRender(chip.curId, true, 1);
    if (!this.lowHpMusic && minHpRate <= 0.35) this.lowHpMusic = true;
    else if (this.lowHpMusic && minHpRate >= 0.42) this.lowHpMusic = false;
    if (this.wallCueStage === 0 && battleT != null && battleT >= 33.9 && battleT < 35) {
      this.wallCueStage = 1;
      this.wallCueUntil = 35;
      if (this.seBuffer && this.playWallCueSe) this.playWallCueSe(speed || 1);
      else this.se("wallWarn", speed || 1, 0);
      return;
    }
    if (this.wallCueStage === 1) {
      if (battleT == null || battleT < this.wallCueUntil) return;
      this.wallCueStage = 2;
      this.wallMusic = true;
      return;
    }
    this.wallMusic = !!wall;
  };
  /* 試合開始で曲を頭から */
  var origStartBattleBgm = A.startBattleBgm;
  A.startBattleBgm = function () {
    chip.restart = true;
    if (origStartBattleBgm) origStartBattleBgm.call(A);
    chipTick();
  };
  /* 画面切替・消音解除で即合わせる（次のtick待ちにしない） */
  ["setMode", "setStoryTrack", "setMuted", "setVolumes", "resumeFromHidden"].forEach(function (k) {
    var orig = A[k];
    if (typeof orig !== "function") return;
    A[k] = function () {
      var r = orig.apply(A, arguments);
      chipTick();
      return r;
    };
  });
  chipInstallStagePaint();
  /* v327: ホーム曲(town)は最初のタップ前のアイドル時に先に焼いておく。
     OfflineAudioContextはタップ前でも動くので、音が出る頃には
     バッファ再生で始められ、重い繋ぎ再生の時間をほぼ無くせる。
     消音/BGM音量0の保存がある時は焼かない(無駄な演算をしない)。
     途中で試合へ行けば小節の切れ目で捨てて試合曲を優先する。 */
  (function chipPreRenderTown() {
    try {
      var raw = localStorage.getItem("muse-autobattle-save-v1");
      var parsed = raw ? JSON.parse(raw) : null;
      var save = parsed ? (parsed.data || parsed) : null;
      if (save && save.audio && (save.audio.muted || save.audio.bgm === 0)) return;
    } catch (e) {}
    var start = function () {
      if (document.hidden || chip.curId || chip.pending ||
          (chip.tracks.town && chip.tracks.town.complete)) return;
      chip.preRenderId = "town";
      chipQueueRender("town", false, 0);
    };
    setTimeout(function () {
      if (window.requestIdleCallback)
        window.requestIdleCallback(start, { timeout: 3000 });
      else start();
    }, 800);
  })();
  /* tick間隔は可変。ライブ再生中25ms、曲切替待ち(pending)中50ms、
     小節バッファ再生中・無音中は100msで十分(曲切替・消音は
     setMode等のラッパーから即 chipTick される)。 */
  (function chipLoop() {
    chipTick();
    setTimeout(chipLoop, chip.playMode === "live" ? CHIP_TICK_MS
      : chip.pending ? 50 : 100);
  })();
  document.addEventListener("visibilitychange", function () { chipTick(); });
  document.addEventListener("pointerdown", function () {
    if (A.ctx && A.ctx.state !== "running" && A.ctx.resume) {
      var p = A.ctx.resume();
      if (p && p.then) p.then(function () { chipTick(); }).catch(function () {});
    }
    chipTick();
  }, true);
}

window.ChipAudio = {
  version: "v328",
  tracks: BGM_PATTERNS.map(function (p) {
    var lay = layerOf(p);
    return { id: p.id, name: p.name, bpm: p.bpm,
      layers: { lead: p.leadInst, sub: lay.sub, harm: p.harmInst, bass: p.bassInst, bass2: lay.bass2,
        bass3: lay.bass3, bass4: lay.bass4,
        arp: p.arpInst, chord2: lay.chord2, counter: lay.counter, perc: lay.perc, comp: lay.comp } };
  }),
  /* 効果音は旧mp3経路(v314)。かんたんバトルも AudioSys.se を使う */
  seMode: "legacy-mp3",
  /* かんたんバトル用（miniaudio-v314 から呼ばれる） */
  setMini: function (id, muted) {
    chip.miniId = id || null;
    chip.miniMuted = !!muted;
    chipTick();
  },
  state: function () {
    var A = window.AudioSys;
    return {
      version: "v328",
      seMode: "legacy-mp3",
      seLoaded: (function () { var A2 = window.AudioSys; if (!A2 || !A2.fileSeBuffers) return 0; return Object.keys(A2.fileSeBuffers).filter(function (k) { return !!A2.fileSeBuffers[k]; }).length; })(),
      tickMs: chip.playMode === "live" ? CHIP_TICK_MS : chip.pending ? 50 : 100,
      seVoiceCap: A && A.limits ? A.limits.maxSeVoices : null,
      seDropped: chip.seDropped,
      renderQueue: chip.renderQueue.map(function (j) { return j.key; }),
      lookahead: CHIP_LOOKAHEAD,
      playMode: chip.playMode,
      curFast: chip.curFast,
      bufferKey: chip.seg ? chip.seg.key : null,
      buffersReady: Object.keys(chip.tracks).filter(function (k) { return chip.tracks[k].complete; }),
      segReady: Object.keys(chip.tracks).filter(function (k) { return !!chip.tracks[k].segs[0]; }),
      pending: chip.pending ? chipKey(chip.pending.id, chip.pending.fast) : null,
      segUnderruns: chip.segUnderruns,
      liveStarts: chip.liveStarts,
      lastSwitchWaitMs: chip.lastSwitchWaitMs,
      segRenders: chip.segRenders,
      lastSegMs: chip.lastSegMs,
      positionSec: Math.round(chipPosition() * 10) / 10,
      rendering: chip.renderingPending || chip.rendering,
      rendersDone: chip.rendersDone,
      renderAbandoned: chip.renderAbandoned,
      resumeTries: chip.resumeTries,
      lastRenderMs: chip.lastRenderMs,
      droppedNotes: droppedNotes,
      peakVoices: peakVoices,
      sampleRate: actx ? actx.sampleRate : null,
      baseLatency: actx && actx.baseLatency != null ? actx.baseLatency : null,
      outputLatency: actx && actx.outputLatency != null ? actx.outputLatency : null,
      mode: A ? A.mode : null,
      muted: A ? !!A.muted : null,
      desired: (function () { try { return chipDesired(); } catch (e) { return null; } })(),
      playing: chip.curId,
      step: chip.step,
      miniId: chip.miniId,
      orgActive: !!chip.orgLatchScene,
      ctxState: actx ? actx.state : "not-created",
      sePlayed: chip.sePlayed,
      bgmSwitches: chip.bgmSwitches,
      lastError: chip.lastError
    };
  }
};
chipInstall();

})();
