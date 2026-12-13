// Small synthesized sound cues (no audio files): a soft blip per committed
// change, pitched up as a pass builds momentum, a chord when a pass lands,
// clicks for keycaps. Muted state is remembered; M toggles.

let ctx = null, master = null;
let muted = false;
try { muted = localStorage.getItem('abclab.mute') === '1'; } catch { /* storage unavailable */ }

function ensure() {
    if (muted) return null;
    if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.11;
        const comp = ctx.createDynamicsCompressor();
        master.connect(comp); comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
}

function tone(freq, dur, { type = 'sine', vol = 1, attack = 0.004, when = 0, glide = 0 } = {}) {
    const c = ensure();
    if (!c) return;
    const t = c.currentTime + when;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(freq * glide, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.02);
}

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
const note = (i, base = 392) => base * Math.pow(2, SCALE[Math.min(SCALE.length - 1, i)] / 12);

let lastBlip = 0;
export const sfx = {
    get muted() { return muted; },
    toggle() {
        muted = !muted;
        try { localStorage.setItem('abclab.mute', muted ? '1' : '0'); } catch { /* ignore */ }
        if (!muted) sfx.key();
        return muted;
    },
    unlock() { ensure(); },
    key() { tone(1400, 0.03, { type: 'square', vol: 0.12 }); tone(180, 0.05, { type: 'sine', vol: 0.5 }); },
    // one committed change; streak raises the pitch
    commit(gain, streak) {
        const t = performance.now();
        if (t - lastBlip < 28) return;
        lastBlip = t;
        const f = note(Math.min(10, Math.floor(streak / 3)));
        tone(f, 0.09, { type: 'triangle', vol: 0.55 });
        if (gain > 1) tone(f * 1.5, 0.12, { type: 'sine', vol: 0.25, when: 0.02 });
    },
    zero() { tone(300, 0.05, { type: 'sine', vol: 0.25 }); },
    passDone(delta) {
        if (delta < 0) [0, 4, 7, 12].forEach((s, i) => tone(523 * Math.pow(2, s / 12), 0.35, { type: 'triangle', vol: 0.32, when: i * 0.045 }));
        else tone(220, 0.2, { type: 'sine', vol: 0.35, glide: 0.8 });
    },
    nothing() { tone(196, 0.16, { type: 'sine', vol: 0.4, glide: 0.75 }); },
    back() { tone(660, 0.06, { type: 'sine', vol: 0.3, glide: 0.6 }); },
};
