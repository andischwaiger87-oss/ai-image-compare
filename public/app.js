/* KI-Bildvergleich – mosaik
 * Daten:  /data/gallery.json  (Modelle + Prompts, von Hand gepflegt)
 *         /data/dims.json     (Bildgrößen, erzeugt von `npm run images`)
 * Bilder: /images/<prompt-id>/<model-id>.webp  (+ <model-id>-sm.webp als Vorschau)
 */
(() => {
  'use strict';

  const view = document.getElementById('view');
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbCap = document.getElementById('lb-cap');

  const state = {
    data: null, dims: {}, models: new Map(),
    want: { a: null, b: null },   // zuletzt gewähltes Paar, bleibt beim Blättern erhalten
    side: 'b',                    // Seite, die die Zeitleiste gerade belegt
    filter: 'all',
    route: '', homeScroll: 0,
    lbList: [], lbIndex: 0,
  };

  const fmtMonth = new Intl.DateTimeFormat('de-AT', { month: 'long', year: 'numeric' });
  const fmtShort = new Intl.DateTimeFormat('de-AT', { month: 'short', year: 'numeric' });
  const fmtDay = new Intl.DateTimeFormat('de-AT', { day: 'numeric', month: 'long', year: 'numeric' });

  // ---------- helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const src = (pid, mid, small) => `/images/${pid}/${mid}${small ? '-sm' : ''}.webp`;
  const modelLabel = (m) => [m.name, m.version].filter(Boolean).join(' ');
  const shortLabel = (m) => m.version || m.name;            // „V4“, „Nano Banana 3“, „ChatGPT“
  const subLabel = (m) => (m.version ? m.name : m.maker);   // „Midjourney“, „Gemini“, „OpenAI“
  const year = (m) => new Date(m.date).getFullYear();
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const dimOf = (pid, mid) => (state.dims[pid] || {})[mid] || [1, 1];
  const SIDE = { a: 'Links', b: 'Rechts' };
  // Alter in Worten, gemessen am heutigen Jahr: „heute“, „vor 1 Jahr“, „vor 4 Jahren“
  const NOW = new Date().getFullYear();
  const ageOf = (y) => { const n = NOW - y; return n <= 0 ? 'heute' : n === 1 ? 'vor 1 Jahr' : `vor ${n} Jahren`; };
  // Nachträglich erzeugte Bilder: Modell ist alt, das Bild entstand später (Feld "generated" in gallery.json)
  // Gilt fürs ganze Modell (model.generated) oder nur für einzelne Prompts (prompt.generated[modelId])
  const genDate = (p, m) => (p && (p.generated || {})[m.id]) || m.generated || '';
  const retro = (p, m) => { const d = genDate(p, m); return d ? `nachgeneriert ${fmtShort.format(new Date(d))}` : ''; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Modelle eines Prompts in der Reihenfolge aus gallery.json (chronologisch)
  const modelsOf = (p) => state.data.models.filter((m) => p.images.includes(m.id));
  const has = (p, mid) => p.images.includes(mid);

  // Alle Plätze eines Prompts: Bilder + verweigerte Anfragen + aktuelle Modelle ohne Bild
  const slotsOf = (p) => state.data.models
    .filter((m) => has(p, m.id) || (p.refused || []).includes(m.id) || m.current)
    .map((m) => ({ m, has: has(p, m.id), refused: (p.refused || []).includes(m.id), note: (p.notes || {})[m.id] }));

  // Ältestes Bild eines Prompts (Midjourney V3/V4/V5)
  const originOf = (p) => modelsOf(p).find((m) => !m.current && !genDate(p, m)) || modelsOf(p)[0];

  // Sinnvolles Paar für einen Prompt: gewünschtes Paar, sonst „Ausgangsbild vs. Nachfolger desselben Anbieters“
  function resolvePair(p, wantA, wantB) {
    const ms = modelsOf(p), origin = originOf(p);
    let a = has(p, wantA) ? wantA : origin.id;
    let b = has(p, wantB) ? wantB : null;
    if (!b || b === a) {
      const later = ms.filter((m) => m.id !== a && m.current);
      b = (later.find((m) => m.maker === state.models.get(a).maker) || later[0] || ms.find((m) => m.id !== a) || ms[0]).id;
    }
    return { a, b };
  }

  // ---------- Bilder ohne Aufblitzen wechseln ----------
  // Ein <img> zeigt sein altes Bild, bis das neue geladen ist. Darum: ausblenden,
  // sofort die (meist schon geladene) Vorschau zeigen, dann auf das große Bild wechseln.
  const ready = new Set();
  function showImage(img, pid, mid) {
    const full = src(pid, mid), small = src(pid, mid, true);
    if (img.dataset.want === full) return img._shown || Promise.resolve();
    img.dataset.want = full;
    return (img._shown = new Promise((res) => {
      const put = (url, final) => {
        if (img.dataset.want !== full) return res();
        img.src = url;
        const done = () => { if (img.dataset.want === full) img.classList.remove('is-loading'); if (final) res(); };
        (img.decode ? img.decode() : Promise.resolve()).then(done, done);
      };
      if (ready.has(full)) return put(full, true);
      img.classList.add('is-loading');
      const pre = new Image(); pre.src = small;
      pre.decode().then(() => { if (!ready.has(full)) put(small, false); }, () => {});
      const big = new Image(); big.src = full;
      big.decode().then(() => { ready.add(full); put(full, true); }, () => put(full, true));
    }));
  }
  const preload = (pid, mid) => { const u = src(pid, mid); if (!ready.has(u)) { const i = new Image(); i.src = u; i.decode().then(() => ready.add(u), () => {}); } };

  // ---------- Vergleichs-Bühne (Schieberegler) ----------
  function createStage({ hero = false } = {}) {
    const el = h(`
      <div class="cmp${hero ? ' cmp--hero' : ''}" style="--pos:50%">
        <img class="cmp-img cmp-a is-loading" alt="" draggable="false">
        <img class="cmp-img cmp-b is-loading" alt="" draggable="false">
        <span class="cmp-tag cmp-tag--a"></span>
        <span class="cmp-tag cmp-tag--b"></span>
        <div class="cmp-handle" aria-hidden="true"><span></span></div>
        <input class="cmp-range" type="range" min="0" max="100" value="50" step="0.5">
        <button type="button" class="cmp-zoom cmp-zoom--a" data-zoom="a"><span aria-hidden="true">⤢</span></button>
        <button type="button" class="cmp-zoom cmp-zoom--b" data-zoom="b"><span aria-hidden="true">⤢</span></button>
        <div class="cmp-era" aria-live="polite"><b></b><span></span><em></em></div>
        <ol class="cmp-steps" aria-hidden="true"></ol>
        <button type="button" class="cmp-play" data-play><i aria-hidden="true">▶</i> <span>Zeitreise</span></button>
      </div>`);
    const q = (s) => el.querySelector(s);
    const range = q('.cmp-range');
    const set = (v) => { v = Math.max(0, Math.min(100, v)); el.style.setProperty('--pos', v + '%'); range.value = v; };
    const fromEvent = (e) => { const r = el.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 100); };
    let dragging = false, cur = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      stopPlay();
      dragging = true; el.setPointerCapture(e.pointerId); el.classList.add('is-drag'); el.classList.remove('is-intro'); fromEvent(e);
    });
    el.addEventListener('pointermove', (e) => { if (dragging) fromEvent(e); });
    const stop = () => { dragging = false; el.classList.remove('is-drag'); };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    range.addEventListener('input', () => set(+range.value));
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-play]')) return playing ? stopPlay() : play();
      const z = e.target.closest('[data-zoom]'); if (!z || !cur) return;
      const ms = modelsOf(cur.p);
      openLb(ms.map((m) => ({ p: cur.p, m })), ms.findIndex((m) => m.id === cur[z.dataset.zoom]));
    });
    if (hero) {
      requestAnimationFrame(() => el.classList.add('is-intro'));
      el.addEventListener('animationend', () => el.classList.remove('is-intro'), { once: true });
    }

    // Zeitreise: alle Modelle eines Prompts der Reihe nach, das neuere wischt über das ältere
    let playing = 0, rest = null;
    const jump = (v) => { el.classList.remove('is-glide'); set(v); void el.offsetWidth; };
    const glide = (v) => { el.classList.add('is-glide'); set(v); };
    async function play() {
      if (!cur) return;
      const p = cur.p, ms = modelsOf(p); if (ms.length < 2) return;
      const me = ++playing; rest = { ...cur };
      el.classList.remove('is-intro'); el.classList.add('is-play');
      q('.cmp-play span').textContent = 'Stopp'; q('.cmp-play i').textContent = '■';
      q('.cmp-steps').innerHTML = ms.map((m) => `<li style="--c:${m.color}"></li>`).join('');
      ms.forEach((m) => preload(p.id, m.id));
      const era = (i) => {
        const m = ms[i];
        q('.cmp-era b').textContent = year(m);
        q('.cmp-era span').textContent = modelLabel(m);
        q('.cmp-era em').textContent = [ageOf(year(m)), retro(p, m)].filter(Boolean).join(' · ');
        q('.cmp-era').style.setProperty('--c', m.color);
        q('.cmp-era').classList.remove('is-in'); void q('.cmp-era').offsetWidth; q('.cmp-era').classList.add('is-in');
        q('.cmp-steps').querySelectorAll('li').forEach((li, k) => li.classList.toggle('is-on', k <= i));
      };
      await paint(p, ms[0].id, ms[1].id); if (me !== playing) return;
      jump(100); era(0);
      await wait(1500);
      for (let i = 1; i < ms.length; i++) {
        if (me !== playing) return;
        if (i > 1) {
          // links unsichtbar auf das gerade gezeigte Bild stellen, dann Regler zurück, dann rechts das nächste laden
          await paint(p, ms[i - 1].id, ms[i - 1].id); if (me !== playing) return;
          jump(100);
          await paint(p, ms[i - 1].id, ms[i].id); if (me !== playing) return;
        }
        glide(0); era(i);
        await wait(1100 + 1500);
      }
      if (me === playing) stopPlay();
    }
    function stopPlay() {
      if (!playing) return;
      playing = 0;
      el.classList.remove('is-play'); q('.cmp-era').classList.remove('is-in');
      q('.cmp-play span').textContent = 'Zeitreise'; q('.cmp-play i').textContent = '▶';
      const r = rest; rest = null;
      if (r) { paint(r.p, r.a, r.b); glide(50); setTimeout(() => el.classList.remove('is-glide'), 700); }
    }

    function update(p, a, b) { if (playing) { playing = 0; rest = null; stopPlayUi(); } return paint(p, a, b); }
    function stopPlayUi() {
      el.classList.remove('is-play', 'is-glide'); q('.cmp-era').classList.remove('is-in');
      q('.cmp-play span').textContent = 'Zeitreise'; q('.cmp-play i').textContent = '▶'; set(50);
    }
    function paint(p, a, b) {
      cur = { p, a, b };
      q('.cmp-play').hidden = modelsOf(p).length < 3;
      const L = state.models.get(a), R = state.models.get(b);
      // Gemeinsamer Rahmen: gleiches Format → dieses Format, sonst 1:1. Beide Bilder füllen ihn ganz.
      const ra = dimOf(p.id, a)[0] / dimOf(p.id, a)[1], rb = dimOf(p.id, b)[0] / dimOf(p.id, b)[1];
      const same = Math.abs(ra - rb) / ra < 0.03;
      el.style.setProperty('--ar', same ? Math.max(0.75, Math.min(1.6, ra)).toFixed(4) : 1);
      const shown = Promise.all([showImage(q('.cmp-a'), p.id, a), showImage(q('.cmp-b'), p.id, b)]);
      q('.cmp-a').alt = `${modelLabel(L)}: ${p.title}`; q('.cmp-b').alt = `${modelLabel(R)}: ${p.title}`;
      const tag = (m) => `<b>${year(m)}</b><span>${esc(modelLabel(m))}<i> · ${ageOf(year(m))}${genDate(p, m) ? ' · nachgeneriert' : ''}</i></span>`;
      q('.cmp-tag--a').innerHTML = tag(L); q('.cmp-tag--a').style.setProperty('--c', L.color);
      q('.cmp-tag--b').innerHTML = tag(R); q('.cmp-tag--b').style.setProperty('--c', R.color);
      range.setAttribute('aria-label', `Vergleich: ${modelLabel(L)} links, ${modelLabel(R)} rechts`);
      q('.cmp-zoom--a').setAttribute('aria-label', `${modelLabel(L)} ganz ansehen`);
      q('.cmp-zoom--b').setAttribute('aria-label', `${modelLabel(R)} ganz ansehen`);
      q('.cmp-zoom--a').title = q('.cmp-zoom--b').title = same ? 'Groß ansehen' : 'Ganzes Bild ansehen (hier beschnitten)';
      return shown;
    }
    return { el, update };
  }

  // ---------- Zeitleiste: wählt die Modelle für links und rechts ----------
  // `resolve(m)` liefert den Prompt, aus dem das Vorschaubild kommt (null = kein Bild).
  function createPicker({ onPick, onSwap }) {
    const el = h(`
      <div class="picker">
        <div class="sides" role="group" aria-label="Seite wählen">
          <button type="button" class="side" data-side="a"><small>Links</small><b></b></button>
          <button type="button" class="swap" aria-label="Seiten tauschen" title="Seiten tauschen"><span aria-hidden="true">⇄</span></button>
          <button type="button" class="side" data-side="b"><small>Rechts</small><b></b></button>
        </div>
        <p class="picker-hint" aria-live="polite"></p>
        <div class="rail-wrap">
          <button type="button" class="rail-nav rail-nav--prev" aria-label="Zeitleiste zurück" tabindex="-1">‹</button>
          <div class="rail" role="group" aria-label="Zeitleiste der Modelle"></div>
          <button type="button" class="rail-nav rail-nav--next" aria-label="Zeitleiste weiter" tabindex="-1">›</button>
        </div>
      </div>`);
    const rail = el.querySelector('.rail');
    const wrap = el.querySelector('.rail-wrap');

    const edges = () => {
      wrap.classList.toggle('can-prev', rail.scrollLeft > 4);
      wrap.classList.toggle('can-next', rail.scrollLeft < rail.scrollWidth - rail.clientWidth - 4);
    };
    rail.addEventListener('scroll', edges, { passive: true });
    new ResizeObserver(edges).observe(rail);
    el.querySelector('.rail-nav--prev').addEventListener('click', () => rail.scrollBy({ left: -rail.clientWidth * 0.7, behavior: 'smooth' }));
    el.querySelector('.rail-nav--next').addEventListener('click', () => rail.scrollBy({ left: rail.clientWidth * 0.7, behavior: 'smooth' }));
    // Mausrad scrollt die Leiste seitwärts (nur wenn sie überläuft)
    rail.addEventListener('wheel', (e) => {
      if (rail.scrollWidth <= rail.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = rail.scrollWidth - rail.clientWidth;
      if ((e.deltaY < 0 && rail.scrollLeft <= 0) || (e.deltaY > 0 && rail.scrollLeft >= max)) return;
      e.preventDefault(); rail.scrollLeft += e.deltaY;
    }, { passive: false });

    el.querySelector('.sides').addEventListener('click', (e) => {
      if (e.target.closest('.swap')) return onSwap();
      const s = e.target.closest('.side'); if (!s) return;
      state.side = s.dataset.side; paint();
    });
    rail.addEventListener('click', (e) => {
      const b = e.target.closest('.rail-item'); if (!b || b.disabled) return;
      onPick(b.dataset.id);
    });

    let last = null;
    function paint() {
      if (!last) return;
      const { a, b } = last;
      el.querySelectorAll('.side').forEach((s) => {
        const m = state.models.get(s.dataset.side === 'a' ? a : b);
        s.setAttribute('aria-pressed', s.dataset.side === state.side);
        s.style.setProperty('--c', m.color);
        s.querySelector('b').textContent = modelLabel(m);
      });
      el.querySelector('.picker-hint').textContent = `Tippe auf ein Modell, um es ${state.side === 'a' ? 'links' : 'rechts'} zu zeigen.`;
      rail.querySelectorAll('.rail-item').forEach((it) => {
        const on = it.dataset.id === a ? 'a' : it.dataset.id === b ? 'b' : '';
        it.dataset.on = on;
        it.setAttribute('aria-pressed', !!on);
        it.querySelector('.rail-badge').textContent = on ? SIDE[on] : '';
      });
    }

    // items: [{ m, p (Prompt für die Vorschau oder null), refused, foreign }]
    function update(items, a, b) {
      const key = items.map((x) => `${x.m.id}:${x.p ? x.p.id : ''}:${x.refused ? 1 : 0}`).join('|');
      if (rail.dataset.key !== key) {
        rail.dataset.key = key;
        let html = '', open = null;
        for (const { m, p, refused, foreign } of items) {
          const y = year(m);
          if (y !== open) {
            if (open !== null) html += '</div></div>';
            html += `<div class="rail-group"><p class="rail-year"><b>${y}</b><span>${ageOf(y)}</span></p><div class="rail-row">`;
            open = y;
          }
          html += `
            <button type="button" class="rail-item" data-id="${m.id}" style="--c:${m.color}" ${p ? '' : 'disabled'} ${foreign ? 'data-foreign' : ''}
              title="${esc(modelLabel(m))} · ${esc(fmtMonth.format(new Date(m.date)))}${foreign ? ' · wechselt zu „' + esc(p.title) + '“' : ''}">
              <span class="rail-thumb">${p
                ? `<img src="${src(p.id, m.id, true)}" alt="" loading="lazy" decoding="async">`
                : `<em>${refused ? 'verweigert' : 'kein Bild'}</em>`}<span class="rail-badge"></span></span>
              <strong>${esc(shortLabel(m))}</strong>
              <small><span>${esc(subLabel(m))}</span><span>${esc(fmtShort.format(new Date(m.date)))}</span>${genDate(p, m) ? `<span class="retro">${esc(retro(p, m))}</span>` : ''}</small>
            </button>`;
        }
        if (open !== null) html += '</div></div>';
        rail.innerHTML = html;
      }
      last = { a, b };
      paint();
      // gewähltes Modell der aktiven Seite in den sichtbaren Bereich holen (ohne die Seite zu scrollen)
      requestAnimationFrame(() => {
        const it = rail.querySelector(`.rail-item[data-id="${state.side === 'a' ? a : b}"]`);
        if (it) {
          const l = it.offsetLeft - rail.offsetLeft, r = l + it.offsetWidth;
          if (l < rail.scrollLeft + 24) rail.scrollTo({ left: l - 48, behavior: 'smooth' });
          else if (r > rail.scrollLeft + rail.clientWidth - 24) rail.scrollTo({ left: r - rail.clientWidth + 48, behavior: 'smooth' });
        }
        edges();
      });
    }
    return { el, update };
  }

  // Auswahl anwenden: gewähltes Modell auf die aktive Seite; liegt es schon auf der anderen, wird getauscht.
  function applyPick(pair, id) {
    const other = state.side === 'a' ? 'b' : 'a';
    if (pair[state.side] === id) return pair;
    if (pair[other] === id) return { a: pair.b, b: pair.a };
    return { ...pair, [state.side]: id };
  }

  // ---------- Startseite ----------
  function home() {
    const { data } = state;
    const total = data.prompts.reduce((n, p) => n + p.images.length, 0);
    const first = data.models[0], last = data.models[data.models.length - 1];
    const span = year(last) - year(first);

    const el = h(`
      <div class="home">
        <section class="hero">
          <div class="hero-text">
            <p class="eyebrow">${esc(modelLabel(first))} · ${esc(fmtMonth.format(new Date(first.date)))} → heute</p>
            <h1>${esc(data.title).replace(/([^.]+\.)\s*$/, '<span class="grad">$1</span>')}</h1>
            <p class="lead">${esc(data.intro)}</p>
            <dl class="stats">
              <div><dt>Prompts</dt><dd>${data.prompts.length}</dd></div>
              <div><dt>Modelle</dt><dd>${data.models.length}</dd></div>
              <div><dt>Bilder</dt><dd>${total}</dd></div>
              <div><dt>Jahre</dt><dd>${span}</dd></div>
            </dl>
            <a class="btn" href="#prompts-h" data-scroll>Alle ${data.prompts.length} Prompts <span aria-hidden="true">↓</span></a>
          </div>
          <div class="hero-visual">
            <div class="hero-cmp"></div>
            <div class="hero-nav">
              <button type="button" data-step="-1" aria-label="Vorheriger Prompt">‹</button>
              <a class="hero-title" href="#/"></a>
              <button type="button" data-step="1" aria-label="Nächster Prompt">›</button>
            </div>
          </div>
        </section>

        <section class="tl" aria-labelledby="tl-h">
          <div class="section-head">
            <h2 id="tl-h">Zeitleiste</h2>
            <p>Von ${year(first)} bis ${year(last)}: links das ältere Bild, rechts das neuere. Oder starte die Zeitreise im Bild.</p>
          </div>
          <div class="tl-picker"></div>
        </section>

        <section class="prompts" aria-labelledby="prompts-h">
          <div class="section-head">
            <h2 id="prompts-h">Die Prompts</h2>
            <p>Jede Karte ein Prompt, jede Kachel ein Modell.</p>
          </div>
          ${filters()}
          <ol class="cards">
            ${data.prompts.map((p, i) => card(p, i)).join('')}
          </ol>
        </section>
      </div>`);

    // Hero: Bühne + Zeitleiste. Hat der gezeigte Prompt ein Modell nicht, wechselt die Bühne zu einem Prompt, der es hat.
    let p = state.heroP && data.prompts.find((x) => x.id === state.heroP) || data.prompts[0];
    let pair = resolvePair(p, state.want.a, state.want.b);
    const stage = createStage({ hero: !state.heroP });
    const picker = createPicker({
      onPick(id) {
        if (!has(p, id)) {
          p = data.prompts.find((x) => has(x, id));
          pair = resolvePair(p, state.side === 'a' ? id : pair.a, state.side === 'b' ? id : pair.b);
        } else pair = applyPick(pair, id);
        remember(); paint(true);
      },
      onSwap() { pair = { a: pair.b, b: pair.a }; remember(); paint(); },
    });
    const remember = () => { state.want = { ...pair }; state.heroP = p.id; };
    const paint = (reveal) => {
      stage.update(p, pair.a, pair.b);
      picker.update(data.models.map((m) => {
        const from = has(p, m.id) ? p : data.prompts.find((x) => has(x, m.id)) || null;
        return { m, p: from, foreign: !!from && from !== p };
      }), pair.a, pair.b);
      const t = el.querySelector('.hero-title');
      t.href = `#/p/${p.id}/${pair.a}/${pair.b}`;
      t.innerHTML = `<small>${pad(data.prompts.indexOf(p) + 1)}</small> ${esc(p.title)} <span aria-hidden="true">→</span>`;
      if (reveal) {
        const r = stage.el.getBoundingClientRect();
        if (r.top < 60 || r.bottom > innerHeight) stage.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    el.querySelector('.hero-cmp').append(stage.el);
    el.querySelector('.tl-picker').append(picker.el);
    el.querySelector('.hero-nav').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const n = data.prompts.length;
      p = data.prompts[(data.prompts.indexOf(p) + +b.dataset.step + n) % n];
      pair = resolvePair(p, state.want.a, state.want.b);
      state.heroP = p.id; paint();
    });
    paint();

    el.querySelector('[data-scroll]').addEventListener('click', (e) => {
      e.preventDefault(); el.querySelector('#prompts-h').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const chips = el.querySelector('.chips');
    if (chips) chips.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      state.filter = b.dataset.f;
      chips.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
      applyFilter(el);
    });
    applyFilter(el);
    return el;
  }

  function filters() {
    const { data } = state;
    const origins = data.models
      .map((m) => ({ m, n: data.prompts.filter((p) => originOf(p).id === m.id).length }))
      .filter((x) => x.n);
    if (origins.length < 2) return '';
    const f = state.filter || 'all';
    return `<div class="chips" role="group" aria-label="Nach Ausgangsmodell filtern">
      <span class="chips-label">Ausgangsbild</span>
      <button type="button" data-f="all" aria-pressed="${f === 'all'}">Alle <small>${data.prompts.length}</small></button>
      ${origins.map(({ m, n }) => `<button type="button" data-f="${m.id}" aria-pressed="${f === m.id}" style="--c:${m.color}">${esc(modelLabel(m))} <small>${n}</small></button>`).join('')}
    </div>`;
  }

  function applyFilter(root) {
    const f = state.filter || 'all';
    root.querySelectorAll('.cards > li').forEach((li) => { li.hidden = f !== 'all' && li.dataset.origin !== f; });
  }

  // Karte: Ausgangsbild + das jeweils neueste Modell je Anbieter (höchstens vier Kacheln)
  function card(p, i) {
    const slots = slotsOf(p), origin = originOf(p);
    const rest = slots.filter((s) => s.m !== origin);
    const pick = [slots.find((s) => s.m === origin)];
    for (const maker of [...new Set(rest.map((s) => s.m.maker))]) {
      const own = rest.filter((s) => s.m.maker === maker);
      pick.push(own.filter((s) => s.has).pop() || own.pop());
    }
    const shown = pick.slice(0, 4), more = slots.length - shown.length;
    const cells = shown.map(({ m, has: ok, refused }) => ok
      ? `<span class="tile"><img src="${src(p.id, m.id, true)}" alt="" loading="lazy" decoding="async"><b style="--c:${m.color}"><i>${year(m)}</i> ${esc(shortLabel(m))}</b></span>`
      : `<span class="tile tile--empty"><b>${year(m)} · ${esc(shortLabel(m))}</b><em>${refused ? 'verweigert' : 'kein Bild'}</em></span>`).join('');
    return `
      <li data-origin="${origin.id}">
        <a class="card" href="#/p/${esc(p.id)}">
          <span class="card-mosaic" data-n="${shown.length}">${cells}${more > 0 ? `<i class="card-more">+${more} ${more === 1 ? 'Modell' : 'Modelle'}</i>` : ''}</span>
          <span class="card-body">
            <span class="num">${pad(i + 1)}</span>
            <span class="card-title">${esc(p.title)}</span>
            <span class="card-prompt">${esc(p.prompt)}</span>
          </span>
        </a>
      </li>`;
  }

  // ---------- Detailseite ----------
  function detail(id, wantA, wantB) {
    const { data } = state;
    const i = data.prompts.findIndex((p) => p.id === id);
    if (i < 0) return notFound();
    const p = data.prompts[i];
    const ms = modelsOf(p);
    const prev = data.prompts[(i - 1 + data.prompts.length) % data.prompts.length];
    const next = data.prompts[(i + 1) % data.prompts.length];
    let pair = resolvePair(p, wantA || state.want.a, wantB || state.want.b);

    const el = h(`
      <article class="detail">
        <nav class="crumbs"><a href="#/">← Übersicht</a><span>${pad(i + 1)} / ${pad(data.prompts.length)}</span></nav>
        <header class="detail-head">
          <h1>${esc(p.title)}</h1>
          <div class="prompt">
            <span class="prompt-label">Prompt</span>
            <p class="prompt-text">${esc(p.prompt)}</p>
            <button class="copy" type="button">Kopieren</button>
          </div>
        </header>

        <section class="duel" aria-label="Vergleich">
          <div class="duel-stage"></div>
          <div class="duel-picker"></div>
        </section>

        <section class="all" aria-labelledby="all-h">
          <div class="section-head">
            <h2 id="all-h">Alle Ergebnisse</h2>
            <p>${ms.length} Bilder, vom ältesten zum neuesten. Klick für die volle Ansicht.</p>
          </div>
          <div class="grid"></div>
        </section>

        <nav class="pager" aria-label="Weitere Prompts">
          <a href="#/p/${esc(prev.id)}" class="pager-prev"><small>← Vorheriger</small><span>${esc(prev.title)}</span></a>
          <a href="#/p/${esc(next.id)}" class="pager-next"><small>Nächster →</small><span>${esc(next.title)}</span></a>
        </nav>
      </article>`);

    const stage = createStage();
    const picker = createPicker({
      onPick(mid) { pair = applyPick(pair, mid); commit(); },
      onSwap() { pair = { a: pair.b, b: pair.a }; commit(); },
    });
    const items = slotsOf(p).map((s) => ({ m: s.m, p: s.has ? p : null, refused: s.refused }));
    const paint = () => {
      stage.update(p, pair.a, pair.b);
      picker.update(items, pair.a, pair.b);
      el.querySelectorAll('.shot').forEach((f) => { f.dataset.on = f.dataset.id === pair.a ? 'a' : f.dataset.id === pair.b ? 'b' : ''; });
    };
    const commit = () => {
      state.want = { ...pair };
      // Auswahl in der Adresse festhalten (teilbar), ohne neu zu laden
      const hash = `#/p/${p.id}/${pair.a}/${pair.b}`;
      state.route = hash; history.replaceState(null, '', hash);
      paint();
    };
    el.querySelector('.duel-stage').append(stage.el);
    el.querySelector('.duel-picker').append(picker.el);
    fillGrid(el.querySelector('.grid'), p, ms);
    paint();
    ms.forEach((m) => preload(p.id, m.id));

    el.querySelector('.copy').addEventListener('click', async (e) => {
      try { await navigator.clipboard.writeText(p.prompt); e.target.textContent = 'Kopiert ✓'; }
      catch { e.target.textContent = 'Nicht möglich'; }
      setTimeout(() => (e.target.textContent = 'Kopieren'), 1800);
    });
    return el;
  }

  function fillGrid(el, p, ms) {
    slotsOf(p).forEach(({ m, has: ok, refused, note }) => {
      if (!ok) {
        el.append(h(`
          <figure class="shot shot--empty" style="--c:${m.color}">
            <div class="shot-btn shot-empty"><span>${refused ? 'Anfrage vom Modell verweigert' : 'Kein Bild vorhanden'}</span></div>
            <figcaption><strong>${esc(modelLabel(m))}</strong><span>${esc(m.maker)}</span></figcaption>
          </figure>`));
        return;
      }
      const [w, hh] = dimOf(p.id, m.id);
      const fig = h(`
        <figure class="shot" data-id="${m.id}" style="--c:${m.color}">
          <button type="button" class="shot-btn" aria-label="${esc(modelLabel(m))} groß ansehen">
            <img src="${src(p.id, m.id, true)}" srcset="${src(p.id, m.id, true)} 640w, ${src(p.id, m.id)} ${w}w"
              sizes="(max-width: 560px) 100vw, (max-width: 1100px) 50vw, 25vw" alt="${esc(modelLabel(m))}: ${esc(p.title)}" loading="lazy" decoding="async">
            <span class="shot-side"></span>
            <span class="shot-year"><b>${year(m)}</b> ${ageOf(year(m))}</span>
          </button>
          <figcaption>
            <strong>${esc(modelLabel(m))}</strong>
            <span>${esc(m.maker)} · ${esc(fmtMonth.format(new Date(m.date)))} · ${w / hh > 1.03 ? 'Querformat' : w / hh < 0.97 ? 'Hochformat' : '1:1'}</span>
            ${genDate(p, m) ? `<em class="note retro">↺ ${esc(retro(p, m))}</em>` : ''}
            ${note ? `<em class="note">ⓘ ${esc(note)}</em>` : ''}
          </figcaption>
        </figure>`);
      fig.querySelector('button').addEventListener('click', () => openLb(ms.map((x) => ({ p, m: x })), ms.indexOf(m)));
      el.append(fig);
    });
  }

  function about() {
    const { data } = state;
    return h(`
      <article class="about">
        <nav class="crumbs"><a href="#/">← Übersicht</a></nav>
        <h1>Methode</h1>
        <p class="lead">Ein fairer Vergleich braucht feste Regeln. Diese hier.</p>
        <ol class="rules">
          <li><strong>Gleicher Prompt.</strong> Der ursprüngliche Text aus 2022/2023 wird wortgleich übernommen. Auch Tippfehler und Midjourney-Gewichtungen wie <code>::1</code> bleiben drin.</li>
          <li><strong>Ein Durchgang.</strong> Pro Modell ein Ergebnis. Kein Nachschärfen, kein zweiter Versuch mit besserem Prompt.</li>
          <li><strong>Verweigert bleibt verweigert.</strong> Lehnt ein Modell die Anfrage ab, steht das so in der Übersicht. Es wird nicht umformuliert, bis es klappt.</li>
          <li><strong>Nachgeneriert ist gekennzeichnet.</strong> Für ältere Modelle, die 2022/2023 nicht genutzt wurden, entstanden die Bilder später mit demselben Prompt. Sie stehen beim Erscheinungsjahr des Modells und tragen den Vermerk „nachgeneriert“.</li>
          <li><strong>Keine Nachbearbeitung.</strong> Gezeigt wird, was das Modell geliefert hat. Für das Web nur verkleinert und als WebP gespeichert. Im Schieberegler werden unterschiedliche Formate auf einen gemeinsamen Ausschnitt gebracht, die volle Ansicht zeigt immer das ganze Bild.</li>
        </ol>
        <h2>Modelle</h2>
        <table class="models">
          <thead><tr><th>Modell</th><th>Anbieter</th><th>Datum</th><th>Bilder</th></tr></thead>
          <tbody>
            ${data.models.map((m) => `<tr><td><span class="dot" style="--c:${m.color}"></span>${esc(modelLabel(m))}${m.note ? ` <small class="muted">(${esc(m.note)})</small>` : ''}${m.generated ? ` <small class="muted">(${esc(retro(null, m))})</small>` : ''}</td><td>${esc(m.maker)}</td><td>${esc(fmtDay.format(new Date(m.date)))}</td><td>${data.prompts.filter((p) => has(p, m.id)).length}</td></tr>`).join('')}
          </tbody>
        </table>
      </article>`);
  }

  function notFound() {
    return h(`<div class="empty"><h1>Nicht gefunden</h1><p><a href="#/">Zur Übersicht</a></p></div>`);
  }

  // ---------- Lightbox ----------
  function openLb(list, i) {
    state.lbList = list; state.lbIndex = Math.max(0, i); showLb();
    if (!lb.open) lb.showModal();
  }
  function showLb() {
    const n = state.lbList.length;
    const { p, m } = state.lbList[state.lbIndex];
    const [w, hh] = dimOf(p.id, m.id);
    // Feste Größe aus den bekannten Abmessungen: nichts springt, wenn das große Bild nachlädt
    lbImg.parentElement.style.setProperty('--ar', (w / hh).toFixed(4));
    lbImg.parentElement.style.setProperty('--w', Math.max(w, 640) + 'px');
    showImage(lbImg, p.id, m.id);
    lbImg.alt = `${modelLabel(m)}: ${p.title}`;
    lbCap.innerHTML = `<b>${year(m)}</b><strong style="--c:${m.color}">${esc(modelLabel(m))}</strong> ${esc(fmtMonth.format(new Date(m.date)))} · ${ageOf(year(m))}${genDate(p, m) ? ' · ' + esc(retro(p, m)) : ''} <span>${state.lbIndex + 1} / ${n}</span>`;
    lb.classList.toggle('is-single', n < 2);
    for (const d of [1, -1]) { const x = state.lbList[(state.lbIndex + d + n) % n]; preload(x.p.id, x.m.id); }
  }
  const stepLb = (d) => { const n = state.lbList.length; state.lbIndex = (state.lbIndex + d + n) % n; showLb(); };
  lb.addEventListener('click', (e) => {
    const a = e.target.closest('[data-lb]')?.dataset.lb;
    if (a === 'close' || e.target === lb || e.target.classList.contains('lb-figure')) lb.close();
    else if (a === 'prev') stepLb(-1);
    else if (a === 'next') stepLb(1);
  });
  lb.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') stepLb(-1);
    if (e.key === 'ArrowRight') stepLb(1);
  });
  // Nach dem Schließen nichts stehen lassen, was beim nächsten Öffnen aufblitzen könnte
  lb.addEventListener('close', () => { lbImg.classList.add('is-loading'); lbImg.removeAttribute('src'); delete lbImg.dataset.want; });
  let tx = null;
  lb.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
  lb.addEventListener('touchend', (e) => {
    if (tx === null) return;
    const dx = e.changedTouches[0].clientX - tx; tx = null;
    if (Math.abs(dx) > 50) stepLb(dx < 0 ? 1 : -1);
  });

  // ---------- Router ----------
  const isHome = (hash) => !/^#\/(p\/|about)/.test(hash);
  function route() {
    const hash = location.hash;
    if (hash === state.route && view.firstChild) return;
    if (/^#[\w-]+$/.test(hash) && view.firstChild) return;      // Sprungmarke innerhalb der Seite
    if (lb.open) lb.close();
    if (isHome(state.route) && view.firstChild) state.homeScroll = scrollY;
    const toHome = isHome(hash);
    const [a, b, c, d] = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    let node, title = 'KI-Bildvergleich | mosaik';
    if (a === 'p' && b) { node = detail(b, c, d); const p = state.data.prompts.find((x) => x.id === b); if (p) title = `${p.title} – KI-Bildvergleich | mosaik`; }
    else if (a === 'about') { node = about(); title = 'Methode – KI-Bildvergleich | mosaik'; }
    else node = home();
    const restore = toHome && !isHome(state.route) && state.route !== '';
    state.route = hash;
    const swap = () => {
      document.title = title;
      view.replaceChildren(node);
      document.querySelectorAll('.topnav a').forEach((l) => l.toggleAttribute('aria-current', l.getAttribute('href') === '#/' + (a === 'about' ? 'about' : '')));
      // Zurück zur Übersicht: dorthin, wo man war
      window.scrollTo({ top: restore ? state.homeScroll : 0, behavior: 'instant' });
    };
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
    else swap();
  }

  Promise.all([
    fetch('/data/gallery.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    fetch('/data/dims.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]).then(([data, dims]) => {
    state.data = data; state.dims = dims;
    data.models.forEach((m) => state.models.set(m.id, m));
    window.addEventListener('hashchange', route);
    route();
  }).catch((err) => {
    view.innerHTML = `<div class="empty"><h1>Daten konnten nicht geladen werden</h1><p>${esc(err.message)}</p></div>`;
  });
})();
