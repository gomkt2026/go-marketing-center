import { useEffect, useRef, useState } from 'react';

const DEVICES = { desktop: { label: '電腦', width: 1200 }, mobile: { label: '手機', width: 390 } };

/** 只在工作台預覽時加的樣式：可以點區塊、正在編輯的區塊有框線 */
const EXTRA_CSS = `.preview-bar{display:none}[data-section]{cursor:pointer}[data-active]{position:relative}
[data-active]::before{content:"";position:absolute;inset:0;border:3px solid #1D4ED8;pointer-events:none;z-index:4}`;

const ownText = (el: Element) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('|');

/** 只換有變的地方，打字時圖片才不會一直閃、捲動位置也不會跑掉。 */
function morph(live: Element, before: Element, after: Element) {
  if (after.isEqualNode(before)) return;
  const old = Array.from(before.children);
  const next = Array.from(after.children);
  const now = Array.from(live.children);
  const sameShell = before.cloneNode(false).isEqualNode(after.cloneNode(false)) && ownText(before) === ownText(after);
  if (sameShell && next.length && next.length === old.length && next.length === now.length) {
    next.forEach((n, i) => morph(now[i], old[i], n));
  } else {
    live.replaceWith(live.ownerDocument.importNode(after, true));
  }
}

export function SitePreview({ html, active, onPick }: { html: string; active: number | null; onPick: (section: number) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<Document | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const [ready, setReady] = useState(0);
  const [device, setDevice] = useState<keyof typeof DEVICES>(() => (window.innerWidth <= 960 ? 'mobile' : 'desktop'));
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    shown.current = null;
    // 預覽裡的連結和表單都不會真的離開或送出；選單跳到區塊，其他點擊打開左邊的編輯欄
    doc.addEventListener('submit', (e) => e.preventDefault());
    doc.addEventListener('click', (e) => {
      const target = e.target as Element;
      const link = target.closest('a');
      if (link) e.preventDefault();
      const hash = link?.getAttribute('href') ?? '';
      if (hash.length > 1 && hash.startsWith('#')) {
        const to = doc.getElementById(hash.slice(1));
        if (to) doc.defaultView?.scrollTo({ top: to.getBoundingClientRect().top + doc.defaultView.scrollY - 64, behavior: 'smooth' });
        return;
      }
      const section = target.closest('[data-section]');
      if (section) pick.current(Number(section.getAttribute('data-section')));
    });
    setReady((n) => n + 1);
  };

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body || !ready) return;
    const next = new DOMParser().parseFromString(html, 'text/html');
    next.querySelectorAll('script').forEach((s) => s.remove());
    const before = shown.current;
    if (!before || before.head.innerHTML !== next.head.innerHTML) {
      doc.head.innerHTML = next.head.innerHTML;
      const style = doc.createElement('style');
      style.textContent = EXTRA_CSS;
      doc.head.append(style);
    }
    doc.body.className = next.body.className;
    const parts = Array.from(next.body.children);
    if (before && before.body.children.length === parts.length && doc.body.children.length === parts.length) {
      const live = Array.from(doc.body.children);
      parts.forEach((n, i) => morph(live[i], before.body.children[i], n));
    } else {
      doc.body.replaceChildren(...parts.map((n) => doc.importNode(n, true)));
    }
    shown.current = next;
  }, [html, ready]);

  // 選到的區塊：標框，不在畫面上就捲過去
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    const win = doc?.defaultView;
    if (!doc || !win || !ready) return;
    doc.querySelectorAll('[data-active]').forEach((el) => el.removeAttribute('data-active'));
    if (active !== null) doc.querySelector(`[data-section="${active}"]`)?.setAttribute('data-active', '');
  }, [active, html, ready]);
  useEffect(() => {
    const win = frame.current?.contentWindow;
    const el = active === null ? null : win?.document.querySelector(`[data-section="${active}"]`);
    if (!win || !el) return;
    const { top } = el.getBoundingClientRect();
    if (top < 0 || top > win.innerHeight * 0.6) win.scrollTo({ top: top + win.scrollY - 64, behavior: 'smooth' });
  }, [active, ready]);

  const { width } = DEVICES[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  return (
    <section className="site-preview" aria-label="草稿預覽">
      <div className="site-preview-head">
        <strong>草稿預覽</strong>
        <span className="muted">點區塊就能編輯</span>
        <div className="seg" role="group" aria-label="預覽尺寸">
          {(Object.keys(DEVICES) as (keyof typeof DEVICES)[]).map((id) => (
            <button key={id} type="button" aria-pressed={device === id} onClick={() => setDevice(id)}>{DEVICES[id].label}</button>
          ))}
        </div>
      </div>
      <div ref={box} className="site-preview-box">
        <iframe
          ref={frame}
          title="官網草稿預覽"
          srcDoc="<!doctype html><html lang='zh-Hant-TW'><head></head><body></body></html>"
          onLoad={onLoad}
          style={{ width, height: size.height / scale, transform: `scale(${scale})`, left: Math.max(0, (size.width - width * scale) / 2) }}
        />
      </div>
    </section>
  );
}
