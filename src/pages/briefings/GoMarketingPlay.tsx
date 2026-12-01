import { useCallback, useEffect, useState } from 'react';
import { briefingCatalog } from '@/data/briefings';
import { GO_SECTIONS, GO_SLIDES, type GoSlide } from '@/data/go-marketing-deck';
import { LocalLink, useCopy, useLocale } from '@/pages/public/locale';

function clamp(value: number, max: number) {
  return Math.min(Math.max(value, 0), max);
}

function SlideBody({ slide, page }: { slide: GoSlide; page: string }) {
  const body = renderSlide(slide);
  return (
    <div className="gm-frame">
      {body}
      <span className="gm-page">{page}</span>
    </div>
  );
}

function renderSlide(slide: GoSlide) {
  if (slide.kind === 'cover') {
    return (
      <article className="gm-slide is-cover">
        <p className="gm-kicker">{slide.kicker}</p>
        <h1>{slide.headline}</h1>
        <p className="gm-lead">{slide.lead}</p>
        <ul className="gm-chips">
          {slide.chips.map((chip) => <li key={chip}>{chip}</li>)}
        </ul>
      </article>
    );
  }

  if (slide.kind === 'quote') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">定位</p>
        <blockquote>{slide.quote}</blockquote>
        <ul className="gm-aside">
          {slide.aside.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </article>
    );
  }

  if (slide.kind === 'editors') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <p className="gm-lead">{slide.lead}</p>
        <div className="gm-editors">
          {slide.editors.map((editor) => (
            <div key={editor.name}>
              <b>{editor.name}</b>
              <span>{editor.brand} · {editor.role}</span>
              <p>{editor.line}</p>
            </div>
          ))}
        </div>
      </article>
    );
  }

  if (slide.kind === 'flow') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <ol className="gm-flow">
          {slide.steps.map((step, index) => (
            <li key={step.title}>
              <em>{index + 1}</em>
              <b>{step.title}</b>
              <span>{step.body}</span>
            </li>
          ))}
        </ol>
        <p className="gm-foot">{slide.foot}</p>
      </article>
    );
  }

  if (slide.kind === 'steps') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <ol className="gm-steps">
          {slide.steps.map((step, index) => (
            <li key={step.title}>
              <em>{index + 1}</em>
              <div>
                <b>{step.title}</b>
                <span>{step.body}</span>
              </div>
            </li>
          ))}
        </ol>
      </article>
    );
  }

  if (slide.kind === 'zones') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <div className="gm-zones">
          {slide.zones.map((zone) => (
            <div key={zone.title}>
              <b>{zone.title}</b>
              <ul>
                {zone.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </article>
    );
  }

  if (slide.kind === 'split') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <div className="gm-split">
          {slide.columns.map((column) => (
            <div key={column.title}>
              <b>{column.title}</b>
              <ul>
                {column.items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </article>
    );
  }

  if (slide.kind === 'people') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <div className="gm-people">
          {slide.people.map((person) => (
            <div key={person.role}>
              <b>{person.role}</b>
              <p>{person.now}</p>
              <span>{person.get}</span>
            </div>
          ))}
        </div>
      </article>
    );
  }

  if (slide.kind === 'paths') {
    return (
      <article className="gm-slide">
        <p className="gm-kicker">{slide.kicker}</p>
        <h2>{slide.title}</h2>
        <ol className="gm-paths">
          {slide.paths.map((path) => (
            <li key={path.title}>
              <em>{path.for}</em>
              <b>{path.title}</b>
              <span>{path.body}</span>
            </li>
          ))}
        </ol>
      </article>
    );
  }

  if (slide.kind === 'close') {
    return (
      <article className="gm-slide is-cover">
        <p className="gm-kicker">{slide.kicker}</p>
        <h1>{slide.headline}</h1>
        {slide.lines.map((line) => <p key={line} className="gm-lead">{line}</p>)}
        <div className="gm-contact">
          {slide.contact.map((item) => (
            <p key={item.label}><span>{item.label}</span>{item.value}</p>
          ))}
        </div>
      </article>
    );
  }

  return (
    <article className="gm-slide">
      <p className="gm-kicker">{slide.kicker}</p>
      <h2>{slide.title}</h2>
      <div className="gm-points">
        {slide.items.map((item, index) => (
          <div key={item.title}>
            <em>{index + 1}</em>
            <b>{item.title}</b>
            <span>{item.body}</span>
          </div>
        ))}
      </div>
    </article>
  );
}

export function GoMarketingPlay() {
  const { locale } = useLocale();
  const copy = useCopy();
  const ui = briefingCatalog(locale).ui;
  const params = new URLSearchParams(window.location.search);
  const start = clamp((Number(params.get('at')) || 1) - 1, GO_SLIDES.length - 1);
  const [index, setIndex] = useState(start);
  const [notesOn, setNotesOn] = useState(false);
  const [menuOn, setMenuOn] = useState(false);
  const [blank, setBlank] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const last = GO_SLIDES.length - 1;
  const go = useCallback((next: number) => {
    setBlank(false);
    setMenuOn(false);
    setIndex(clamp(next, last));
  }, [last]);

  useEffect(() => {
    const previous = document.title;
    document.title = `GO 行銷中心怎麼運作${copy.titleJoin}${copy.brandName}`;
    return () => {
      document.title = previous;
    };
  }, [copy.brandName, copy.titleJoin]);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key;
      if ([' ', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp', 'Home', 'End'].includes(key)) {
        event.preventDefault();
      }
      if (blank) {
        if (key === 'Escape') return;
        setBlank(false);
        return;
      }
      if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown' || key === ' ') go(index + 1);
      else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || key === 'Backspace') go(index - 1);
      else if (key === 'Home') go(0);
      else if (key === 'End') go(last);
      else if (key === 'n' || key === 'N') setNotesOn((open) => !open);
      else if (key === 'm' || key === 'M') setMenuOn((open) => !open);
      else if (key === 'b' || key === 'B') setBlank(true);
      else if (key === 'f' || key === 'F') {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [blank, go, index, last]);

  const slide = GO_SLIDES[index];
  const section = [...GO_SECTIONS].reverse().find((item) => item.at <= index + 1);

  return (
    <div className="briefing-present">
      <header className="briefing-present-bar">
        <LocalLink to="/briefings">{ui.leave}</LocalLink>
        <div className="briefing-present-title">
          <span>{section?.label}</span>
          <strong>{index + 1} / {GO_SLIDES.length}</strong>
          <em>{slide.title}</em>
        </div>
        <div className="briefing-present-tools">
          <button type="button" onClick={() => setMenuOn((open) => !open)}>{ui.menu}</button>
          <button type="button" onClick={() => setNotesOn((open) => !open)}>{notesOn ? ui.hideNotes : ui.showNotes}</button>
          <button
            type="button"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void document.documentElement.requestFullscreen();
            }}
          >
            {fullscreen ? ui.exitFullscreen : ui.fullscreen}
          </button>
        </div>
      </header>

      <div className={`briefing-present-body${notesOn ? ' has-notes' : ''}`}>
        <div
          className="briefing-stage"
          onClick={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest('button, a')) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            go(event.clientX - bounds.left < bounds.width * 0.22 ? index - 1 : index + 1);
          }}
        >
          <SlideBody slide={slide} page={`${index + 1} / ${GO_SLIDES.length}`} />
          <button type="button" className="briefing-arrow is-prev" aria-label={ui.prev} onClick={() => go(index - 1)}>‹</button>
          <button type="button" className="briefing-arrow is-next" aria-label={ui.next} onClick={() => go(index + 1)}>›</button>
        </div>
        {notesOn && (
          <aside className="briefing-notes">
            <div className="briefing-notes-label">{ui.notesLabel}</div>
            <h3>{slide.title}</h3>
            {slide.notes.split('\n').map((line) => <p key={line}>{line}</p>)}
          </aside>
        )}
      </div>

      {menuOn && (
        <div className="briefing-menu">
          {GO_SECTIONS.map((item) => (
            <div key={item.label}>
              <button type="button" onClick={() => go(item.at - 1)}>{item.label}</button>
              <ol>
                {GO_SLIDES.map((itemSlide, itemIndex) => {
                  const nextAt = GO_SECTIONS.find((sectionItem) => sectionItem.at > item.at)?.at ?? GO_SLIDES.length + 1;
                  if (itemIndex + 1 < item.at || itemIndex + 1 >= nextAt) return null;
                  return (
                    <li key={itemSlide.title}>
                      <button type="button" className={itemIndex === index ? 'is-current' : undefined} onClick={() => go(itemIndex)}>
                        {itemIndex + 1}. {itemSlide.title}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      )}

      {blank && <button type="button" className="briefing-blank" aria-label={ui.backToSlides} onClick={() => setBlank(false)} />}
      <footer className="briefing-present-foot">{ui.shortcuts}</footer>
    </div>
  );
}
