/* KI-Bildvergleich – mosaik
 * Daten:  /data/gallery.json   Modelle + Prompts (von Hand gepflegt)
 *         /data/ratings.json   Bewertungen je Bild (Vorbewertung Claude, geprüft von Andi)
 *         /data/dims.json      Bildgrößen (erzeugt von `npm run images`)
 * Bilder: /images/<prompt-id>/<model-id>.webp (+ -sm.webp als Vorschau)
 */
(() => {
  'use strict';

  const view = document.getElementById('view');
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbCap = document.getElementById('lb-cap');
  const sheet = document.getElementById('features');

  const state = {
    data: null, dims: {}, models: new Map(), base: {}, meta: {},
    series: 'time', route: '', scroll: {},
    lbList: [], lbIndex: 0,
  };

  // ---------- Einstellungen (Zusatzfunktionen, lokal gespeichert) ----------
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('kbv.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('kbv.' + k, JSON.stringify(v)); } catch { /* privat */ } },
  };
  const FEATURES = [
    { id: 'compare', label: 'Vergleichsregler', desc: 'Zwei Bilder übereinander, mit Regler zum Wischen.' },
    { id: 'play', label: 'Zeitreise abspielen', desc: 'Alle Modelle eines Prompts nacheinander, automatisch.' },
    { id: 'criteria', label: 'Bewertung im Detail', desc: 'Alle fünf Kriterien statt nur der Gesamtnote.' },
    { id: 'edit', owner: true, label: 'Bewertungen bearbeiten', desc: 'Noten korrigieren und als geprüft markieren. Bleibt in diesem Browser, Export als Datei.' },
    { id: 'feedback', owner: true, label: 'Feedback an Claude', desc: 'Notizen zu Bildern, Noten oder Design sammeln und gesammelt in den Chat kopieren.' },
  ];
  let feat = store.get('features', {});
  // Andi-Modus: Bearbeiten und Feedback sind nur sichtbar, wenn die Seite einmal mit #/andi geöffnet wurde.
  // Kein Schutz im technischen Sinn, nur ausgeblendet. Notizen und Korrekturen verlassen den Browser nie.
  let owner = store.get('owner', false);
  const dropOwnerFeatures = () => FEATURES.filter((f) => f.owner).forEach((f) => delete feat[f.id]);
  if (!owner) dropOwnerFeatures();
  let edits = store.get('edits', {});      // { pid: { mid: { t,v,i,a,q,note } } }
  let checked = store.get('checked', {});  // { pid: true }

  const fmtMonth = new Intl.DateTimeFormat('de-AT', { month: 'long', year: 'numeric' });
  const fmtShort = new Intl.DateTimeFormat('de-AT', { month: 'short', year: 'numeric' });
  const fmtDay = new Intl.DateTimeFormat('de-AT', { day: 'numeric', month: 'long', year: 'numeric' });

  // ---------- Helfer ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const src = (pid, mid, small) => `/images/${pid}/${mid}${small ? '-sm' : ''}.webp`;
  const modelLabel = (m) => [m.name, m.version].filter(Boolean).join(' ');
  const shortLabel = (m) => m.version || m.name;
  const year = (m) => new Date(m.date).getFullYear();
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const dimOf = (pid, mid) => (state.dims[pid] || {})[mid] || [1, 1];
  const NOW = new Date().getFullYear();
  const ageOf = (y) => { const n = NOW - y; return n <= 0 ? 'heute' : n === 1 ? 'vor 1 Jahr' : `vor ${n} Jahren`; };
  const genDate = (p, m) => (p && (p.generated || {})[m.id]) || m.generated || '';
  const retro = (p, m) => { const d = genDate(p, m); return d ? `nachgeneriert ${fmtShort.format(new Date(d))}` : ''; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const seriesOf = (p) => p.series || 'time';
  const promptsOf = (s) => state.data.prompts.filter((p) => seriesOf(p) === s);
  const modelsOf = (p) => state.data.models.filter((m) => p.images.includes(m.id));
  const has = (p, mid) => p.images.includes(mid);
  const slotsOf = (p) => state.data.models
    .filter((m) => has(p, m.id) || (p.refused || []).includes(m.id))
    .map((m) => ({ m, has: has(p, m.id), refused: (p.refused || []).includes(m.id), note: (p.notes || {})[m.id] }));
  const originOf = (p) => modelsOf(p).find((m) => !m.current && !genDate(p, m)) || modelsOf(p)[0];

  // ---------- Bewertungen ----------
  const K = ['t', 'v', 'i', 'a', 'q'];
  const CRIT = { t: 'Prompt-Treue', v: 'Verständnis', i: 'Interpretation', a: 'Ästhetik', q: 'Technik' };
  const CRIT_Q = {
    t: 'Ist alles im Bild, was der Prompt verlangt?',
    v: 'Hat das Modell den Sinn hinter den Worten erfasst?',
    i: 'Eine eigene, überzeugende Idee statt der naheliegenden Lösung?',
    a: 'Komposition, Licht, Farbe: wirkt das Bild?',
    q: 'Saubere Details: Hände, Text, Proportionen, keine Artefakte.',
  };
  const MAX = K.length * 5;
  function rating(pid, mid) {
    const b = (state.base[pid] || {})[mid], o = (edits[pid] || {})[mid];
    if (!b && !o) return null;
    const r = { ...b, ...o };
    r.total = K.reduce((n, k) => n + (+r[k] || 0), 0);
    r.byAndi = !!o || !!checked[pid] || (b && b.by === 'andi');
    r.edited = !!o;
    return r;
  }
  // Rangfolge eines Prompts: Gesamt, dann Treue + Verständnis, dann Ästhetik
  function ranking(p) {
    return modelsOf(p).map((m) => ({ m, r: rating(p.id, m.id) })).filter((x) => x.r)
      .sort((x, y) => y.r.total - x.r.total || (y.r.t + y.r.v) - (x.r.t + x.r.v) || y.r.a - x.r.a);
  }
  const tieKey = (r) => `${r.total}|${r.t + r.v}|${r.a}`;
  function winners(p) {
    const rk = ranking(p); if (!rk.length) return [];
    return rk.filter((x) => tieKey(x.r) === tieKey(rk[0].r)).map((x) => x.m.id);
  }
  const winnerOf = (p) => state.models.get(winners(p)[0]) || null;
  const saveEdits = () => { store.set('edits', edits); store.set('checked', checked); };

  // ---------- Bilder ohne Aufblitzen wechseln ----------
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

  // ---------- Vergleichsregler (Zusatzfunktion) ----------
  function createSlider() {
    const el = h(`
      <div class="cmp" style="--pos:50%">
        <img class="cmp-img cmp-a is-loading" alt="" draggable="false">
        <img class="cmp-img cmp-b is-loading" alt="" draggable="false">
        <span class="tag cmp-tag cmp-tag--a"></span>
        <span class="tag cmp-tag cmp-tag--b"></span>
        <div class="cmp-handle" aria-hidden="true"><span></span></div>
        <input class="cmp-range" type="range" min="0" max="100" value="50" step="0.5">
      </div>`);
    const q = (s) => el.querySelector(s);
    const range = q('.cmp-range');
    const set = (v) => { v = Math.max(0, Math.min(100, v)); el.style.setProperty('--pos', v + '%'); range.value = v; };
    const fromEvent = (e) => { const r = el.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 100); };
    let drag = false;
    el.addEventListener('pointerdown', (e) => { drag = true; el.setPointerCapture(e.pointerId); el.classList.add('is-drag'); fromEvent(e); });
    el.addEventListener('pointermove', (e) => { if (drag) fromEvent(e); });
    const stop = () => { drag = false; el.classList.remove('is-drag'); };
    el.addEventListener('pointerup', stop); el.addEventListener('pointercancel', stop);
    range.addEventListener('input', () => set(+range.value));
    function update(p, a, b) {
      const L = state.models.get(a), R = state.models.get(b);
      const ra = dimOf(p.id, a)[0] / dimOf(p.id, a)[1], rb = dimOf(p.id, b)[0] / dimOf(p.id, b)[1];
      const same = Math.abs(ra - rb) / ra < 0.03;
      el.style.setProperty('--ar', same ? Math.max(0.75, Math.min(1.6, ra)).toFixed(4) : 1);
      showImage(q('.cmp-a'), p.id, a); showImage(q('.cmp-b'), p.id, b);
      q('.cmp-a').alt = `${modelLabel(L)}: ${p.title}`; q('.cmp-b').alt = `${modelLabel(R)}: ${p.title}`;
      q('.cmp-tag--a').innerHTML = tagHtml(L); q('.cmp-tag--b').innerHTML = tagHtml(R);
      range.setAttribute('aria-label', `Vergleich: ${modelLabel(L)} links, ${modelLabel(R)} rechts`);
    }
    return { el, update };
  }
  const tagHtml = (m) => `<b>${year(m)}</b> ${esc(shortLabel(m))}`;

  // ---------- Übersicht ----------
  function home(series) {
    const { data } = state;
    state.series = series;
    const time = promptsOf('time'), test = promptsOf('test');
    const feature = time.find((p) => p.id === 'monkey-astronaut') || time[0];
    const fo = originOf(feature), fw = winnerOf(feature) || modelsOf(feature).at(-1);

    const el = h(`
      <div class="home">
        <section class="hero">
          <h1>Ein Prompt.<br><span class="grad">Damals und heute.</span></h1>
          <p class="lead">Dieselben Worte, Jahre auseinander. Was KI-Bildmodelle 2022 daraus gemacht haben, und was sie heute können.</p>
          <a class="pair" href="#/p/${feature.id}">
            <figure><img src="${src(feature.id, fo.id, true)}" alt="${esc(modelLabel(fo))}: ${esc(feature.title)}"><figcaption class="tag">${tagHtml(fo)}</figcaption></figure>
            <figure><img src="${src(feature.id, fw.id, true)}" alt="${esc(modelLabel(fw))}: ${esc(feature.title)}"><figcaption class="tag">${tagHtml(fw)}</figcaption></figure>
          </a>
          <p class="pair-cap">„${esc(feature.title)}“ <a href="#/p/${feature.id}">Ansehen <span aria-hidden="true">›</span></a></p>
        </section>

        <section class="list" aria-label="Prompts">
          <div class="seg" role="tablist" aria-label="Sammlung wählen">
            <a role="tab" href="#/" aria-selected="${series === 'time'}">Zeitreise <small>${time.length}</small></a>
            <a role="tab" href="#/disziplinen" aria-selected="${series === 'test'}">Disziplinen <small>${test.length}</small></a>
          </div>
          <p class="list-intro">${series === 'time'
            ? 'Prompts aus 2022 und 2023, heute unverändert neu erzeugt. Vom ersten Midjourney bis zu den aktuellen Modellen.'
            : 'Gezielte Tests, eine Aufgabe je Disziplin. Die drei aktuellen Modelle treten gegeneinander an.'}</p>
          ${series === 'time' ? `<ol class="cards">${time.map(card).join('')}</ol>` : groups(test)}
        </section>
      </div>`);
    return el;
  }

  function groups(list) {
    const cats = state.data.categories || {};
    const order = [...new Set(list.map((p) => p.category))];
    return order.map((c) => {
      const ps = list.filter((p) => p.category === c);
      return `<section class="group"><h2>${esc(cats[c] || c)}</h2><ol class="cards">${ps.map(card).join('')}</ol></section>`;
    }).join('');
  }

  function card(p) {
    const w = winnerOf(p) || modelsOf(p).at(-1), o = originOf(p);
    const time = seriesOf(p) === 'time';
    const r = rating(p.id, w.id);
    return `
      <li><a class="card" href="#/p/${esc(p.id)}">
        <span class="card-img" style="--ar:${(dimOf(p.id, w.id)[0] / dimOf(p.id, w.id)[1]).toFixed(3)}">
          <img src="${src(p.id, w.id, true)}" alt="" loading="lazy" decoding="async">
          ${time ? `<span class="card-then"><img src="${src(p.id, o.id, true)}" alt="" loading="lazy" decoding="async"><i>${year(o)}</i></span>` : ''}
        </span>
        <span class="card-title">${esc(p.title)}</span>
        <span class="card-meta">${time
          ? `${modelsOf(p).length} Modelle · Beste: ${esc(modelLabel(w))}`
          : `Beste: ${esc(modelLabel(w))}${r ? ` · ${r.total}/${MAX}` : ''}`}</span>
      </a></li>`;
  }

  // ---------- Detailseite ----------
  function detail(id, wantA, wantB) {
    const { data } = state;
    const p = data.prompts.find((x) => x.id === id);
    if (!p) return notFound();
    const list = promptsOf(seriesOf(p)), i = list.indexOf(p);
    const prev = list[(i - 1 + list.length) % list.length], next = list[(i + 1) % list.length];
    const ms = modelsOf(p), slots = slotsOf(p);
    const win = winners(p);
    const back = seriesOf(p) === 'time' ? ['#/', 'Zeitreise'] : ['#/disziplinen', 'Disziplinen'];
    let sel = has(p, wantB) ? wantB : has(p, wantA) && !wantB ? wantA : (win[0] || ms.at(-1).id);
    let other = has(p, wantA) && wantA !== sel ? wantA : (originOf(p).id !== sel ? originOf(p).id : ms.find((m) => m.id !== sel)?.id);
    let mode = wantA && wantB && feat.compare ? 'compare' : 'single';

    const el = h(`
      <article class="detail">
        <nav class="crumbs"><a href="${back[0]}"><span aria-hidden="true">‹</span> ${back[1]}</a><span>${pad(i + 1)} / ${pad(list.length)}</span></nav>
        <header class="detail-head">
          ${p.category ? `<p class="eyebrow">${esc((data.categories || {})[p.category] || p.category)}</p>` : ''}
          <h1>${esc(p.title)}</h1>
          ${p.check ? `<p class="check"><b>Worauf es ankommt:</b> ${esc(p.check)}</p>` : ''}
          <details class="prompt">
            <summary>Prompt anzeigen</summary>
            <p>${esc(p.prompt)}</p>
            <button class="link copy" type="button">Kopieren</button>
          </details>
        </header>

        <div class="stage-wrap">
          <div class="stage">
            <div class="viewer">
              <div class="v-frame">
                <img class="v-img is-loading" alt="">
                <span class="tag v-tag"></span>
                <span class="v-best" hidden>Beste Umsetzung</span>
                <button type="button" class="v-nav v-prev" aria-label="Vorheriges Modell">‹</button>
                <button type="button" class="v-nav v-next" aria-label="Nächstes Modell">›</button>
                <button type="button" class="v-zoom" aria-label="Groß ansehen">
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 2h5v5M7 14H2V9M14 2 9.5 6.5M2 14l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
                </button>
              </div>
            </div>
            <div class="slider-slot" hidden></div>
            <div class="tools" ${feat.compare || feat.play ? '' : 'hidden'}>
              ${feat.compare ? `<button type="button" class="pill" data-mode aria-pressed="false">Vergleichen</button>
                <label class="cmp-with" hidden>mit <select></select></label>` : ''}
              ${feat.play && ms.length > 2 ? `<button type="button" class="pill" data-play>▶ Zeitreise</button>` : ''}
            </div>
          </div>

          <aside class="side">
            <div class="mlist" role="tablist" aria-label="Modell wählen"></div>
            <section class="score" aria-live="polite"></section>
          </aside>
        </div>

        <nav class="pager" aria-label="Weitere Prompts">
          <a href="#/p/${esc(prev.id)}" class="pager-prev"><small>Vorheriger</small><span>${esc(prev.title)}</span></a>
          <a href="#/p/${esc(next.id)}" class="pager-next"><small>Nächster</small><span>${esc(next.title)}</span></a>
        </nav>
      </article>`);

    const q = (s) => el.querySelector(s);
    const img = q('.v-img'), frame = q('.v-frame');
    const strip = q(".mlist");
    let slider = null;

    // Modellliste: horizontal am Handy, Rangliste daneben am Desktop
    const rk = ranking(p);
    const place = (mid) => rk.findIndex((x) => x.m.id === mid) + 1;
    strip.innerHTML = slots.map(({ m, has: ok, refused }) => {
      const r = ok ? rating(p.id, m.id) : null;
      return `<button type="button" role="tab" class="mdl" data-id="${m.id}" style="--c:${m.color}" ${ok ? '' : 'disabled'}>
        <span class="mdl-thumb">${ok ? `<img src="${src(p.id, m.id, true)}" alt="" loading="lazy" decoding="async">` : ''}</span>
        <span class="mdl-name"><b>${m.version ? `<span class="mk">${esc(m.name)} </span>` : ''}${m.short ? `<span class="mk">${esc(shortLabel(m))}</span><span class="ab">${esc(m.short)}</span>` : esc(shortLabel(m))}</b><small>${ok ? year(m) : refused ? 'verweigert' : 'kein Bild'}${genDate(p, m) ? '<span class="mk"> · nachgeneriert</span>' : ''}</small></span>
        ${r ? `<span class="mdl-score${win.includes(m.id) ? ' is-best' : ''}"><i style="--w:${(r.total / MAX * 100).toFixed(1)}%"></i><b>${r.total}</b></span>` : ''}
      </button>`;
    }).join('');

    function paintScore() {
      const m = state.models.get(sel), r = rating(p.id, sel);
      const note = (p.notes || {})[sel];
      const box = q('.score');
      if (!r) { box.innerHTML = `<p class="muted">Noch keine Bewertung.</p>`; return; }
      const best = win.includes(sel);
      box.innerHTML = `
        <div class="score-head">
          <p class="score-num">${r.total}<small>/${MAX}</small></p>
          <div>
            <p class="score-model">${esc(modelLabel(m))}</p>
            <p class="score-rank">${best ? '<b>Beste Umsetzung</b>' : `Platz ${place(sel)} von ${rk.length}`} · ${year(m)}${genDate(p, m) ? ' · ' + esc(retro(p, m)) : ''}</p>
          </div>
        </div>
        ${r.note ? `<p class="score-note">${esc(r.note)}</p>` : ''}
        ${note ? `<p class="score-extra">ⓘ ${esc(note)}</p>` : ''}
        ${feat.criteria || feat.edit ? `<dl class="crit">${K.map((k) => `
          <div title="${esc(CRIT_Q[k])}"><dt>${CRIT[k]}</dt><dd>
            ${feat.edit
              ? `<span class="dots dots--edit" data-k="${k}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${CRIT[k]} ${n}" aria-pressed="${n <= r[k]}"></button>`).join('')}</span>`
              : `<span class="dots" aria-label="${r[k]} von 5">${[1, 2, 3, 4, 5].map((n) => `<i class="${n <= r[k] ? 'on' : ''}"></i>`).join('')}</span>`}
            <b>${r[k]}</b></dd></div>`).join('')}</dl>` : ''}
        ${feat.edit ? `
          <label class="edit-note">Begründung<textarea rows="2" maxlength="200">${esc(r.note || '')}</textarea></label>
          <div class="edit-row">
            <button type="button" class="pill${checked[p.id] ? ' is-on' : ''}" data-check aria-pressed="${!!checked[p.id]}">${checked[p.id] ? '✓ Prompt geprüft' : 'Prompt als geprüft markieren'}</button>
            ${r.edited ? `<button type="button" class="link" data-reset>Zurücksetzen</button>` : ''}
          </div>` : ''}
        <p class="score-by">${r.byAndi ? 'Geprüft von Andi' : 'Vorbewertung, blind erstellt'}${r.edited ? ' · geändert' : ''} · <a href="#/methode">So wird bewertet</a></p>`;
    }

    function select(mid, { push = true } = {}) {
      if (!has(p, mid)) return;
      sel = mid;
      const m = state.models.get(mid);
      const [w, hh] = dimOf(p.id, mid);
      frame.style.setProperty('--ar', (w / hh).toFixed(4));
      showImage(img, p.id, mid);
      img.alt = `${modelLabel(m)}: ${p.title}`;
      q('.v-tag').innerHTML = tagHtml(m) + (genDate(p, m) ? ' <i>nachgeneriert</i>' : '');
      state.ctx = { label: `${p.title} · ${modelLabel(m)}`, hash: `#/p/${p.id}/${mid}` };
      q('.v-best').hidden = !win.includes(mid);
      strip.querySelectorAll('.mdl').forEach((b) => b.setAttribute('aria-selected', b.dataset.id === mid));
      const first = !strip.dataset.ready; strip.dataset.ready = 1;
      requestAnimationFrame(() => {
        const cur = strip.querySelector(`[data-id="${mid}"]`);
        if (!cur || strip.scrollWidth <= strip.clientWidth) return;
        const l = cur.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
        strip.scrollTo({ left: l - (strip.clientWidth - cur.offsetWidth) / 2, behavior: first ? 'instant' : 'smooth' });
      });
      paintScore();
      if (mode === 'compare') paintCompare();
      if (push) {
        const hash = mode === 'compare' ? `#/p/${p.id}/${other}/${sel}` : `#/p/${p.id}/${sel}`;
        state.route = hash; history.replaceState(null, '', hash);
      }
    }
    const step = (d) => { const k = ms.findIndex((m) => m.id === sel); select(ms[(k + d + ms.length) % ms.length].id); };

    // Vergleichen
    function paintCompare() {
      const sl = q('.cmp-with select');
      if (other === sel) other = ms.find((m) => m.id !== sel).id;
      sl.innerHTML = ms.filter((m) => m.id !== sel).map((m) => `<option value="${m.id}" ${m.id === other ? 'selected' : ''}>${year(m)} · ${esc(modelLabel(m))}</option>`).join('');
      slider.update(p, other, sel);
    }
    function setMode(m) {
      mode = m;
      const on = m === 'compare';
      if (on && !slider) { slider = createSlider(); q('.slider-slot').append(slider.el); }
      q('.viewer').hidden = on; q('.slider-slot').hidden = !on;
      const btn = q('[data-mode]'); if (btn) { btn.setAttribute('aria-pressed', on); btn.textContent = on ? 'Einzelbild' : 'Vergleichen'; }
      const w = q('.cmp-with'); if (w) w.hidden = !on;
      select(sel);
    }

    // Zeitreise abspielen
    let playing = 0;
    async function play() {
      const me = ++playing;
      const btn = q('[data-play]'); btn.textContent = '■ Stopp'; btn.setAttribute('aria-pressed', 'true');
      if (mode === 'compare') setMode('single');
      ms.forEach((m) => preload(p.id, m.id));
      frame.classList.add('is-play');
      for (const m of ms) {
        if (me !== playing) return;
        select(m.id, { push: false });
        await wait(1900);
      }
      if (me === playing) stopPlay();
    }
    function stopPlay() {
      if (!playing) return;
      playing = 0; frame.classList.remove('is-play');
      const btn = q('[data-play]'); if (btn) { btn.textContent = '▶ Zeitreise'; btn.setAttribute('aria-pressed', 'false'); }
      select(sel);
    }

    // Ereignisse
    strip.addEventListener('click', (e) => { const b = e.target.closest('.mdl'); if (!b || b.disabled) return; stopPlay(); select(b.dataset.id); });
    strip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault(); step(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
      strip.querySelector(`[data-id="${sel}"]`)?.focus();
    });
    q('.v-prev').addEventListener('click', () => { stopPlay(); step(-1); });
    q('.v-next').addEventListener('click', () => { stopPlay(); step(1); });
    q('.v-zoom').addEventListener('click', () => openLb(ms.map((m) => ({ p, m })), ms.findIndex((m) => m.id === sel)));
    img.addEventListener('click', () => openLb(ms.map((m) => ({ p, m })), ms.findIndex((m) => m.id === sel)));
    let tx = null;
    frame.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
    frame.addEventListener('touchend', (e) => {
      if (tx === null) return; const dx = e.changedTouches[0].clientX - tx; tx = null;
      if (Math.abs(dx) > 45) { stopPlay(); step(dx < 0 ? 1 : -1); }
    });
    q('[data-mode]')?.addEventListener('click', () => { stopPlay(); setMode(mode === 'compare' ? 'single' : 'compare'); });
    q('.cmp-with select')?.addEventListener('change', (e) => { other = e.target.value; select(sel); });
    q('[data-play]')?.addEventListener('click', () => (playing ? stopPlay() : play()));
    q('.copy').addEventListener('click', async (e) => {
      try { await navigator.clipboard.writeText(p.prompt); e.target.textContent = 'Kopiert ✓'; }
      catch { e.target.textContent = 'Nicht möglich'; }
      setTimeout(() => (e.target.textContent = 'Kopieren'), 1800);
    });

    // Bearbeiten
    q('.score').addEventListener('click', (e) => {
      const d = e.target.closest('.dots--edit button');
      if (d) {
        const k = d.parentElement.dataset.k, r = rating(p.id, sel);
        const cur = { t: r.t, v: r.v, i: r.i, a: r.a, q: r.q, note: r.note || '' };
        cur[k] = +d.dataset.n;
        (edits[p.id] ||= {})[sel] = cur; saveEdits(); refresh(); return;
      }
      if (e.target.closest('[data-reset]')) { delete (edits[p.id] || {})[sel]; saveEdits(); refresh(); return; }
      if (e.target.closest('[data-check]')) { if (checked[p.id]) delete checked[p.id]; else checked[p.id] = true; saveEdits(); refresh(); }
    });
    q('.score').addEventListener('change', (e) => {
      if (!e.target.matches('.edit-note textarea')) return;
      const r = rating(p.id, sel);
      (edits[p.id] ||= {})[sel] = { t: r.t, v: r.v, i: r.i, a: r.a, q: r.q, note: e.target.value.trim() };
      saveEdits(); paintScore();
    });
    // Nach einer Korrektur: Liste und Sieger neu berechnen, Auswahl bleibt
    function refresh() {
      const y = scrollY; const n = detail(p.id, mode === 'compare' ? other : null, sel);
      view.replaceChildren(n); scrollTo({ top: y, behavior: 'instant' });
    }

    if (mode === 'compare') setMode('compare'); else select(sel, { push: false });
    ms.forEach((m) => preload(p.id, m.id));
    return el;
  }

  // ---------- Rangliste ----------
  function ranks(series) {
    const { data } = state;
    const list = promptsOf(series);
    const stats = new Map();
    for (const p of list) {
      const w = winners(p);
      for (const m of modelsOf(p)) {
        const r = rating(p.id, m.id); if (!r) continue;
        const s = stats.get(m.id) || { m, n: 0, sum: 0, wins: 0, k: { t: 0, v: 0, i: 0, a: 0, q: 0 }, cat: {} };
        s.n++; s.sum += r.total; if (w.includes(m.id)) s.wins++;
        K.forEach((k) => (s.k[k] += r[k]));
        if (p.category) { const c = (s.cat[p.category] ||= { n: 0, sum: 0 }); c.n++; c.sum += r.total; }
        stats.set(m.id, s);
      }
    }
    const minN = series === 'time' ? 5 : 1;
    const rows = [...stats.values()].filter((s) => s.n >= minN).map((s) => ({ ...s, avg: s.sum / s.n, ka: Object.fromEntries(K.map((k) => [k, s.k[k] / s.n])) }));
    const sorted = [...rows].sort((a, b) => b.avg - a.avg);
    const few = [...stats.values()].filter((s) => s.n < minN);
    // Stärke und Schwäche: Kriterium mit dem größten Abstand zum Durchschnitt aller Modelle
    const mean = Object.fromEntries(K.map((k) => [k, rows.reduce((n, s) => n + s.ka[k], 0) / (rows.length || 1)]));
    const prof = (s) => {
      const d = K.map((k) => ({ k, d: s.ka[k] - mean[k] })).sort((a, b) => b.d - a.d);
      const top = d[0], low = d.at(-1);
      return { strong: top.d > 0.05 ? top.k : null, weak: low.d < -0.05 ? low.k : null };
    };
    const reviewed = list.reduce((n, p) => n + modelsOf(p).filter((m) => rating(p.id, m.id)?.byAndi).length, 0);
    const totalImgs = list.reduce((n, p) => n + modelsOf(p).length, 0);

    const el = h(`
      <article class="ranks">
        <header class="page-head">
          <h1>Rangliste</h1>
          <p class="lead">Durchschnitt aus fünf Kriterien, je 1 bis 5 Punkte. Höchstens ${MAX}.</p>
        </header>
        <div class="seg" role="tablist" aria-label="Sammlung wählen">
          <a role="tab" href="#/rangliste/disziplinen" aria-selected="${series === 'test'}">Disziplinen</a>
          <a role="tab" href="#/rangliste/zeitreise" aria-selected="${series === 'time'}">Zeitreise</a>
        </div>

        <ol class="board">
          ${sorted.map((s, i) => {
            const pr = prof(s);
            return `<li style="--c:${s.m.color}">
              <span class="board-pos">${i + 1}</span>
              <div class="board-main">
                <p class="board-name">${esc(modelLabel(s.m))} <small>${year(s.m)}</small></p>
                <p class="board-sub">${s.wins} ${s.wins === 1 ? 'Sieg' : 'Siege'} in ${s.n} Prompts${pr.strong ? ` · stark in <b>${CRIT[pr.strong]}</b>` : ''}${pr.weak ? ` · schwächer in ${CRIT[pr.weak]}` : ''}</p>
                <div class="board-bar"><i style="--w:${(s.avg / MAX * 100).toFixed(1)}%"></i></div>
                ${feat.criteria ? `<dl class="mini">${K.map((k) => `<div><dt>${CRIT[k]}</dt><dd>${s.ka[k].toFixed(1).replace('.', ',')}</dd></div>`).join('')}</dl>` : ''}
              </div>
              <span class="board-score">${s.avg.toFixed(1).replace('.', ',')}</span>
            </li>`;
          }).join('')}
        </ol>
        ${few.length ? `<p class="fine">Zu wenige Bilder für die Wertung: ${few.map((s) => `${esc(modelLabel(s.m))} (${s.n})`).join(', ')}.</p>` : ''}

        ${series === 'test' ? matrix(sorted, list) : progress(sorted)}

        <p class="fine">${reviewed} von ${totalImgs} Bewertungen von Andi geprüft, der Rest ist eine blinde Vorbewertung. <a href="#/methode">Zur Methode</a></p>
        ${feat.edit ? `<p class="fine"><button type="button" class="pill" data-export>Bewertungen exportieren</button></p>` : ''}
      </article>`);
    el.querySelector('[data-export]')?.addEventListener('click', exportRatings);
    return el;
  }

  // Disziplinen: Wer gewinnt welche Kategorie
  function matrix(rows, list) {
    const cats = state.data.categories || {};
    const order = [...new Set(list.map((p) => p.category))];
    return `
      <section class="block">
        <h2>Stärken nach Disziplin</h2>
        <div class="matrix" style="--cols:${rows.length}">
          <span></span>${rows.map((s) => `<span class="mx-head" style="--c:${s.m.color}">${esc(shortLabel(s.m))}</span>`).join('')}
          ${order.map((c) => {
            const vals = rows.map((s) => (s.cat[c] ? s.cat[c].sum / s.cat[c].n : null));
            const best = Math.max(...vals.filter((v) => v !== null));
            return `<span class="mx-cat">${esc(cats[c] || c)}</span>${vals.map((v) => `<span class="mx-cell${v === best ? ' is-best' : ''}">${v === null ? '–' : v.toFixed(1).replace('.', ',')}</span>`).join('')}`;
          }).join('')}
        </div>
      </section>`;
  }

  // Zeitreise: Entwicklung über die Jahre
  function progress(rows) {
    const chrono = [...rows].sort((a, b) => new Date(a.m.date) - new Date(b.m.date));
    return `
      <section class="block">
        <h2>Entwicklung über die Zeit</h2>
        <ol class="bars">
          ${chrono.map((s) => `<li style="--c:${s.m.color}"><span class="bars-col"><i style="--h:${(s.avg / MAX * 100).toFixed(1)}%"></i></span><b>${s.avg.toFixed(1).replace('.', ',')}</b><small>${esc(shortLabel(s.m))}<br>${year(s.m)}</small></li>`).join('')}
        </ol>
      </section>`;
  }

  function exportRatings() {
    const out = {};
    for (const p of state.data.prompts) {
      for (const m of modelsOf(p)) {
        const r = rating(p.id, m.id); if (!r) continue;
        (out[p.id] ||= {})[m.id] = { t: r.t, v: r.v, i: r.i, a: r.a, q: r.q, note: r.note || '', ...(r.byAndi ? { by: 'andi' } : {}) };
      }
    }
    const json = JSON.stringify({ ...state.meta, by: 'claude+andi', date: new Date().toISOString().slice(0, 10), ratings: out }, null, 1);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = 'ratings.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Methode ----------
  function about() {
    const { data } = state;
    return h(`
      <article class="about">
        <header class="page-head">
          <h1>Methode</h1>
          <p class="lead">Ein fairer Vergleich braucht feste Regeln.</p>
        </header>
        <ol class="rules">
          <li><strong>Gleicher Prompt.</strong> Der ursprüngliche Text wird wortgleich übernommen, auch Tippfehler und Gewichtungen wie <code>::1</code>.</li>
          <li><strong>Ein Durchgang.</strong> Pro Modell ein Ergebnis. Kein zweiter Versuch mit besserem Prompt.</li>
          <li><strong>Verweigert bleibt verweigert.</strong> Lehnt ein Modell ab, steht das so da.</li>
          <li><strong>Nachgeneriert ist gekennzeichnet.</strong> Ältere Modelle, die damals nicht genutzt wurden, kamen später mit demselben Prompt dazu.</li>
          <li><strong>Keine Nachbearbeitung.</strong> Nur verkleinert und als WebP gespeichert.</li>
        </ol>

        <h2>So wird bewertet</h2>
        <p>Jedes Bild bekommt fünf Noten von 1 bis 5. Die Kriterien lehnen sich an den Stanford-Benchmark HEIM an.</p>
        <dl class="crit-list">${K.map((k) => `<div><dt>${CRIT[k]}</dt><dd>${esc(CRIT_Q[k])}</dd></div>`).join('')}</dl>
        <p>Die Vorbewertung entsteht blind: Alle Bilder eines Prompts liegen nebeneinander, nur mit Buchstaben, ohne Modellnamen. Erst danach werden die Buchstaben den Modellen zugeordnet. Andi prüft und korrigiert jede Note. Die Beste Umsetzung ist das Bild mit der höchsten Summe, bei Gleichstand zählen zuerst Prompt-Treue und Verständnis.</p>

        <h2>Modelle</h2>
        <table class="models">
          <thead><tr><th>Modell</th><th>Datum</th><th>Bilder</th></tr></thead>
          <tbody>
            ${data.models.map((m) => `<tr><td><span class="dot" style="--c:${m.color}"></span>${esc(modelLabel(m))}${m.note ? ` <small class="muted">${esc(m.note)}</small>` : ''}${m.generated ? ` <small class="muted">${esc(retro(null, m))}</small>` : ''}</td><td>${esc(fmtDay.format(new Date(m.date)))}</td><td>${data.prompts.filter((p) => has(p, m.id)).length}</td></tr>`).join('')}
          </tbody>
        </table>
      </article>`);
  }

  function notFound() { return h(`<div class="empty"><h1>Nicht gefunden</h1><p><a href="#/">Zur Übersicht</a></p></div>`); }

  // ---------- Funktionen (Einstellungen) ----------
  function paintSheet() {
    sheet.querySelector('.sheet-list').innerHTML = FEATURES.filter((f) => owner || !f.owner).map((f) => `
      <label class="toggle">
        <span><b>${f.label}</b><small>${f.desc}</small></span>
        <input type="checkbox" data-f="${f.id}" ${feat[f.id] ? 'checked' : ''}><i aria-hidden="true"></i>
      </label>`).join('');
    const n = Object.keys(edits).reduce((s, k) => s + Object.keys(edits[k]).length, 0) + Object.keys(checked).length;
    sheet.querySelector('.sheet-foot').hidden = !feat.edit;
    sheet.querySelector('.sheet-owner').hidden = !owner;
    sheet.querySelector('.sheet-count').textContent = n ? `${n} lokale Änderungen` : 'Keine lokalen Änderungen';
  }
  document.querySelector('[data-features]').addEventListener('click', () => { paintSheet(); sheet.showModal(); });
  sheet.addEventListener('change', (e) => {
    const f = e.target.dataset.f; if (!f) return;
    feat[f] = e.target.checked; store.set('features', feat); paintSheet(); fbSync(); rerender();
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet || e.target.closest('[data-close]')) sheet.close();
    if (e.target.closest('[data-export]')) exportRatings();
    if (e.target.closest('[data-owner-off]')) {
      owner = false; store.set('owner', false); dropOwnerFeatures(); store.set('features', feat);
      fbSync(); paintSheet(); rerender(); return;
    }
    if (e.target.closest('[data-discard]')) {
      if (!confirm('Alle lokalen Korrekturen in diesem Browser verwerfen?')) return;
      edits = {}; checked = {}; saveEdits(); paintSheet(); rerender();
    }
  });
  // ---------- Feedback an Claude ----------
  const fbDlg = document.getElementById('fb');
  const FB_TYPES = ['Bewertung', 'Bild', 'Design', 'Sonstiges'];
  let notes = store.get('feedback', []);   // [{ type, ctx, hash, text, at }]
  let fbType = 'Bewertung';
  const fbSync = () => document.body.classList.toggle('has-fb', !!feat.feedback);
  function paintFb() {
    const ctx = state.ctx || { label: 'Allgemein', hash: '#/' };
    fbDlg.querySelector('.fb-ctx').textContent = ctx.label;
    fbDlg.querySelector('.fb-types').innerHTML = FB_TYPES.map((t) => `<button type="button" class="pill${t === fbType ? ' is-on' : ''}" data-type="${t}" aria-pressed="${t === fbType}">${t}</button>`).join('');
    const ed = Object.values(edits).reduce((n, o) => n + Object.keys(o).length, 0);
    fbDlg.querySelector('.fb-list').innerHTML = notes.length
      ? notes.map((n, i) => `<li><span><small>${esc(n.type)} · ${esc(n.ctx)}</small>${esc(n.text)}</span><button type="button" class="fb-del" data-del="${i}" aria-label="Notiz löschen">×</button></li>`).join('')
      : '<li class="muted">Noch keine Notizen.</li>';
    fbDlg.querySelector('.fb-count').textContent = `${notes.length} ${notes.length === 1 ? 'Notiz' : 'Notizen'}${ed ? ` · ${ed} ${ed === 1 ? 'geänderte Note kommt' : 'geänderte Noten kommen'} mit` : ''}`;
    fbDlg.querySelector('[data-copy]').disabled = !notes.length && !ed;
  }
  function fbText() {
    const out = [`Feedback KI-Bildvergleich, ${fmtDay.format(new Date())}`, ''];
    notes.forEach((n, i) => out.push(`${i + 1}. [${n.type}] ${n.ctx} (${n.hash})`, `   ${n.text.replace(/\n/g, '\n   ')}`));
    const ch = [];
    for (const [pid, o] of Object.entries(edits)) {
      const p = state.data.prompts.find((x) => x.id === pid);
      for (const [mid, r] of Object.entries(o)) {
        const b = (state.base[pid] || {})[mid] || {};
        const diff = K.filter((k) => b[k] !== r[k]).map((k) => `${CRIT[k]} ${b[k] ?? '–'}→${r[k]}`);
        if (r.note !== (b.note || '')) diff.push(`Begründung: „${r.note}“`);
        if (diff.length) ch.push(`- ${p ? p.title : pid} · ${modelLabel(state.models.get(mid) || { name: mid })}: ${diff.join(', ')}`);
      }
    }
    if (ch.length) out.push('', 'Geänderte Noten:', ...ch);
    const ok = Object.keys(checked);
    if (ok.length) out.push('', `Als geprüft markiert: ${ok.join(', ')}`);
    return out.join('\n');
  }
  document.querySelector('[data-fb-open]').addEventListener('click', () => { paintFb(); fbDlg.showModal(); fbDlg.querySelector('textarea').focus(); });
  fbDlg.addEventListener('click', async (e) => {
    if (e.target === fbDlg || e.target.closest('[data-close]')) return fbDlg.close();
    const t = e.target.closest('[data-type]'); if (t) { fbType = t.dataset.type; return paintFb(); }
    const d = e.target.closest('[data-del]'); if (d) { notes.splice(+d.dataset.del, 1); store.set('feedback', notes); return paintFb(); }
    if (e.target.closest('[data-add]')) {
      const ta = fbDlg.querySelector('textarea'), text = ta.value.trim(); if (!text) return ta.focus();
      const ctx = state.ctx || { label: 'Allgemein', hash: '#/' };
      notes.push({ type: fbType, ctx: ctx.label, hash: ctx.hash, text, at: new Date().toISOString() });
      store.set('feedback', notes); ta.value = ''; paintFb();
      const b = e.target.closest('[data-add]'); b.textContent = 'Gespeichert ✓'; setTimeout(() => (b.textContent = 'Hinzufügen'), 1400);
    }
    const c = e.target.closest('[data-copy]');
    if (c) {
      try { await navigator.clipboard.writeText(fbText()); c.textContent = 'Kopiert ✓ – jetzt im Chat einfügen'; }
      catch { c.textContent = 'Kopieren nicht möglich'; }
      setTimeout(() => (c.textContent = 'Alles kopieren'), 2600);
    }
    if (e.target.closest('[data-clear]')) {
      if (!notes.length || !confirm('Alle Notizen löschen?')) return;
      notes = []; store.set('feedback', notes); paintFb();
    }
  });
  fbDlg.querySelector('textarea').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) fbDlg.querySelector('[data-add]').click(); });
  fbSync();

  const rerender = () => { const y = scrollY; state.route = ''; route(); scrollTo({ top: y, behavior: 'instant' }); };

  // ---------- Lightbox ----------
  function openLb(list, i) { state.lbList = list; state.lbIndex = Math.max(0, i); showLb(); if (!lb.open) lb.showModal(); }
  function showLb() {
    const n = state.lbList.length;
    const { p, m } = state.lbList[state.lbIndex];
    const [w, hh] = dimOf(p.id, m.id);
    lbImg.parentElement.style.setProperty('--ar', (w / hh).toFixed(4));
    lbImg.parentElement.style.setProperty('--w', Math.max(w, 640) + 'px');
    showImage(lbImg, p.id, m.id);
    lbImg.alt = `${modelLabel(m)}: ${p.title}`;
    const r = rating(p.id, m.id);
    lbCap.innerHTML = `<b>${year(m)}</b> ${esc(modelLabel(m))}${r ? ` · ${r.total}/${MAX}` : ''}${genDate(p, m) ? ' · nachgeneriert' : ''} <span>${state.lbIndex + 1} / ${n}</span>`;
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
  lb.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') stepLb(-1); if (e.key === 'ArrowRight') stepLb(1); });
  lb.addEventListener('close', () => { lbImg.classList.add('is-loading'); lbImg.removeAttribute('src'); delete lbImg.dataset.want; });
  let ltx = null;
  lb.addEventListener('touchstart', (e) => { ltx = e.touches[0].clientX; }, { passive: true });
  lb.addEventListener('touchend', (e) => {
    if (ltx === null) return; const dx = e.changedTouches[0].clientX - ltx; ltx = null;
    if (Math.abs(dx) > 50) stepLb(dx < 0 ? 1 : -1);
  });

  // ---------- Router ----------
  const pageKey = (hash) => (hash.match(/^#\/(p\/[^/]+|[a-z]+)/) || ['', 'home'])[1];
  function route() {
    const hash = location.hash || '#/';
    if (hash === state.route && view.firstChild) return;
    if (lb.open) lb.close();
    if (state.route) state.scroll[pageKey(state.route)] = scrollY;
    const [a, b, c, d] = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    let node, title = 'KI-Bildvergleich | mosaik', nav = '';
    state.ctx = null;
    if (a === 'p' && b) {
      node = d ? detail(b, c, d) : detail(b, null, c);
      const p = state.data.prompts.find((x) => x.id === b);
      if (p) { title = `${p.title} – KI-Bildvergleich | mosaik`; nav = '#/'; }
    } else if (a === 'rangliste') { node = ranks(b === 'zeitreise' ? 'time' : 'test'); title = 'Rangliste – KI-Bildvergleich | mosaik'; nav = '#/rangliste'; }
    else if (a === 'andi') {
      owner = true; store.set('owner', true); feat.feedback = true; store.set('features', feat); fbSync();
      history.replaceState(null, '', '#/'); state.route = ''; route();
      paintSheet(); sheet.showModal(); return;
    }
    else if (a === 'methode' || a === 'about') { node = about(); title = 'Methode – KI-Bildvergleich | mosaik'; nav = '#/methode'; }
    else if (a === 'disziplinen') { node = home('test'); nav = '#/'; }
    else { node = home('time'); nav = '#/'; }
    if (!state.ctx) state.ctx = { label: { rangliste: 'Rangliste', methode: 'Methode', about: 'Methode', disziplinen: 'Übersicht Disziplinen' }[a] || (a === 'p' ? 'Prompt' : 'Übersicht Zeitreise'), hash };
    const prevKey = state.route ? pageKey(state.route) : '';
    const key = pageKey(hash);
    const sameList = ['home', 'disziplinen'].includes(prevKey) && ['home', 'disziplinen'].includes(key);
    state.route = hash;
    const swap = () => {
      document.title = title;
      view.replaceChildren(node);
      document.querySelectorAll('.topnav a').forEach((l) => l.toggleAttribute('aria-current', l.getAttribute('href') === nav));
      if (sameList) return;                                   // Umschalter: Position halten
      window.scrollTo({ top: state.scroll[key] || 0, behavior: 'instant' });
    };
    if (document.startViewTransition && !sameList && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
    else swap();
  }

  Promise.all([
    fetch('/data/gallery.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    fetch('/data/dims.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    fetch('/data/ratings.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]).then(([data, dims, ratings]) => {
    state.data = data; state.dims = dims;
    state.base = ratings.ratings || {};
    const { ratings: _, ...meta } = ratings; state.meta = meta;
    data.models.forEach((m) => state.models.set(m.id, m));
    window.addEventListener('hashchange', route);
    route();
  }).catch((err) => {
    view.innerHTML = `<div class="empty"><h1>Daten konnten nicht geladen werden</h1><p>${esc(err.message)}</p></div>`;
  });
})();
