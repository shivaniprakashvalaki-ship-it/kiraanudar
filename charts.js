(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, s } = KUD;

  /** Rounds a maximum up to a "nice" axis limit (1, 2, 2.5, 5 x 10^n). */
  function niceMax(v) {
    if (v <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
    return 10 * p;
  }

  const compact = (n) => (n >= 10000000 ? +(n / 10000000).toFixed(1) + 'Cr' : n >= 100000 ? +(n / 100000).toFixed(1) + 'L' : n >= 1000 ? +(n / 1000).toFixed(1) + 'k' : String(n));

  /**
   * Grouped bar chart as SVG. series: [{ name, cls, values: ['1000.00', ...] }], labels: ['Jul', ...]
   */
  function barChart({ labels, series, ariaLabel }) {
    const W = 560;
    const H = 240;
    const m = { t: 12, r: 8, b: 28, l: 46 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const nums = series.map((sr) => sr.values.map(Number));
    const max = niceMax(Math.max(0, ...nums.flat()));
    const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': ariaLabel });
    for (let i = 0; i <= 4; i++) {
      const y = m.t + ih - (ih * i) / 4;
      svg.appendChild(s('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: 'grid' }));
      svg.appendChild(s('text', { x: m.l - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' }, compact((max * i) / 4)));
    }
    const band = iw / labels.length;
    const bw = Math.min(26, (band * 0.7) / series.length);
    labels.forEach((lab, i) => {
      const cx = m.l + band * i + band / 2;
      svg.appendChild(s('text', { x: cx, y: H - 8, class: 'axis', 'text-anchor': 'middle' }, lab));
      series.forEach((sr, j) => {
        const v = nums[j][i];
        const bh = (ih * v) / max;
        const x = cx - (bw * series.length) / 2 + bw * j;
        svg.appendChild(
          s('rect', { x, y: m.t + ih - bh, width: Math.max(bw - 2, 1), height: Math.max(bh, v > 0 ? 1 : 0), rx: 2, class: 'bar ' + sr.cls }, s('title', null, sr.name + ', ' + lab + ': ' + KUD.inr(sr.values[i])))
        );
      });
    });
    return svg;
  }

  function legend(items) {
    return h('ul', { class: 'legend' }, items.map((it) => h('li', null, h('span', { class: 'swatch ' + it.cls }), it.name)));
  }

  /** Horizontal bars as a list: [{ label, value: '2000.00' }] */
  function hBars(items, linkFor) {
    const max = Math.max(1, ...items.map((i) => Number(i.value)));
    return h(
      'ul',
      { class: 'hbars' },
      items.map((it) => {
        const bar = h('span', { class: 'hbar-fill' });
        bar.style.width = Math.max(2, (Number(it.value) / max) * 100) + '%';
        const label = linkFor ? h('a', { href: linkFor(it) }, it.label) : h('span', null, it.label);
        return h('li', null, h('div', { class: 'hbar-label' }, label, h('strong', null, KUD.inr(it.value))), h('div', { class: 'hbar-track' }, bar));
      })
    );
  }

  /** Donut chart: segments [{ name, cls, value:number }] */
  function donut({ segments, ariaLabel, centerTop, centerBottom }) {
    const R = 52;
    const C = 2 * Math.PI * R;
    const total = segments.reduce((a, b) => a + b.value, 0);
    const svg = s('svg', { viewBox: '0 0 140 140', class: 'donut', role: 'img', 'aria-label': ariaLabel });
    svg.appendChild(s('circle', { cx: 70, cy: 70, r: R, class: 'donut-bg', fill: 'none', 'stroke-width': 20 }));
    let offset = 0;
    if (total > 0) {
      for (const sg of segments) {
        if (sg.value <= 0) continue;
        const len = (sg.value / total) * C;
        svg.appendChild(
          s('circle', { cx: 70, cy: 70, r: R, fill: 'none', 'stroke-width': 20, class: 'seg ' + sg.cls, 'stroke-dasharray': len + ' ' + (C - len), 'stroke-dashoffset': -offset, transform: 'rotate(-90 70 70)' }, s('title', null, sg.name + ': ' + sg.value))
        );
        offset += len;
      }
    }
    svg.appendChild(s('text', { x: 70, y: 68, 'text-anchor': 'middle', class: 'donut-num' }, centerTop));
    svg.appendChild(s('text', { x: 70, y: 86, 'text-anchor': 'middle', class: 'donut-sub' }, centerBottom));
    return svg;
  }

  KUD.charts = { barChart, legend, hBars, donut };
})();
