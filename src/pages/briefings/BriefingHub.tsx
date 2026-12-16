import { PublicFrame } from '@/pages/public/Landing';
import { LocalLink, useCopy, useLocale } from '@/pages/public/locale';
import {
  BRAND_LABEL,
  briefingCatalog,
  sectionSlides,
  slideImage,
  type BriefingBrand,
} from '@/data/briefings';
import { GO_MARKETING_PATH, GO_SECTIONS, GO_SLIDES, goMarketingHub } from '@/data/go-marketing-deck';
import { ALLIANCE_AI_PATH, ALLIANCE_AI_SECTIONS, ALLIANCE_AI_SLIDES, allianceAiHub } from '@/data/alliance-ai-deck';
import { HELPER_PATH, SINYI_PATH, sinyiBriefingDeck } from '@/data/sinyi-deck';
import { ALLIANCE_CREWS } from '@/data/alliance-crews';
import { SYSTEM_SHORT_BRANDS } from '@/data/system-shorts';

function BrandChips({ brands }: { brands: BriefingBrand[] }) {
  return (
    <div className="briefing-chips">
      {brands.map((brand) => (
        <span key={brand} className={`briefing-chip is-${brand}`}>{BRAND_LABEL[brand]}</span>
      ))}
    </div>
  );
}

export function BriefingHub() {
  const { locale } = useLocale();
  const crews = useCopy().crews;
  const { ui, decks, films, shorts } = briefingCatalog(locale);
  const goHub = goMarketingHub(locale);
  const aiHub = allianceAiHub(locale);
  const sinyi = sinyiBriefingDeck();
  const shortGroups = SYSTEM_SHORT_BRANDS
    .map((brand) => ({ brand, items: shorts.filter((item) => item.brands.includes(brand)) }))
    .filter((group) => group.items.length);

  return (
    <PublicFrame title={ui.pageTitle}>
    <section className="lp-section">
    <div className="lp-wrap briefing-hub">
      <div className="lp-eyebrow">{ui.eyebrow}</div>
      <h1>{ui.pageTitle}</h1>
      <p className="lp-lead">{ui.lead}</p>
      {ui.artNote && <p className="lp-muted">{ui.artNote}</p>}
      <div className="briefing-actions">
        <LocalLink className="briefing-start" to="/briefings/ahao">叫阿豪</LocalLink>
        <LocalLink className="briefing-start" to={HELPER_PATH}>叫小幫手</LocalLink>
      </div>

      <section className="briefing-deck-card">
        <img className="briefing-deck-cover" src={slideImage(sinyi.slug, 0)} alt="" />
        <div className="briefing-deck-copy">
          <div className="briefing-kicker">{sinyi.kicker}</div>
          <h2>{sinyi.title}</h2>
          <p>{sinyi.summary}</p>
          <BrandChips brands={sinyi.brands} />
          <div className="briefing-meta">
            <span>{ui.pages(sinyi.slides.length)}</span>
            <span>{ui.audiencePrefix}{sinyi.audience}</span>
            <span>{ui.updatedPrefix} {sinyi.updated}</span>
          </div>
          <div className="briefing-actions">
            <LocalLink className="briefing-start" to={SINYI_PATH}>{ui.open}</LocalLink>
            <LocalLink className="briefing-start" to={HELPER_PATH}>叫小幫手</LocalLink>
          </div>
          <div className="briefing-sections">
            {sinyi.sections.map((section) => (
              <LocalLink key={section.at} to={`${SINYI_PATH}?at=${section.at}`}>
                {section.label}
              </LocalLink>
            ))}
          </div>
        </div>
        <div className="briefing-outline">
          {sinyi.sections.map((section, sectionIndex) => (
            <details key={section.at}>
              <summary>{section.label}</summary>
              <ol>
                {sectionSlides(sinyi, sectionIndex).map(({ slide, at }) => (
                  <li key={at}>
                    <LocalLink to={`${SINYI_PATH}?at=${at}`}>
                      <img src={slideImage(sinyi.slug, at - 1)} alt="" loading="lazy" />
                      <span>
                        <strong>{at}. {slide.title}</strong>
                        {slide.video && <em>{ui.hasVideo}</em>}
                      </span>
                    </LocalLink>
                    <p>{slide.notes}</p>
                  </li>
                ))}
              </ol>
            </details>
          ))}
        </div>
      </section>

      <section className="briefing-deck-card">
        <div className="gm-thumb">
          <span>GO</span>
          <strong>{goHub.title}</strong>
          <em>起草歸 AI，發布歸人</em>
        </div>
        <div className="briefing-deck-copy">
          <div className="briefing-kicker">{goHub.kicker}</div>
          <h2>{goHub.title}</h2>
          <p>{goHub.summary}</p>
          <div className="briefing-meta">
            <span>{ui.pages(GO_SLIDES.length)}</span>
            <span>{ui.audiencePrefix}{goHub.audience}</span>
            <span>{goHub.note}</span>
          </div>
          <div className="briefing-actions">
            <LocalLink className="briefing-start" to={GO_MARKETING_PATH}>{ui.open}</LocalLink>
          </div>
          <div className="briefing-sections">
            {GO_SECTIONS.map((section) => (
              <LocalLink key={section.at} to={`${GO_MARKETING_PATH}?at=${section.at}`}>
                {section.label}
              </LocalLink>
            ))}
          </div>
        </div>
      </section>

      {shortGroups.length > 0 && (
        <section className="briefing-films" id="shorts">
          <h2>{ui.shortsTitle}</h2>
          <p>{ui.shortsLead}</p>
          {shortGroups.map((group) => (
            <div key={group.brand} className="briefing-short-group" id={`shorts-${group.brand}`}>
              <h3><span className={`briefing-chip is-${group.brand}`}>{BRAND_LABEL[group.brand]}</span></h3>
              <p>{ui.shortsBrandLead[group.brand]}</p>
              <div className="briefing-short-grid">
                {group.items.map((film) => (
                  <LocalLink key={film.slug} to={`/briefings/watch/${film.slug}`} className="briefing-short-card">
                    <img src={film.poster} alt="" loading="lazy" />
                    <div>
                      <strong>{film.title}</strong>
                      <span>{film.duration} · {film.cue}</span>
                      <p>{film.summary}</p>
                    </div>
                  </LocalLink>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="briefing-films">
        <h2>{crews.title}</h2>
        <p>{crews.lead}</p>
        <div className="crew-strip">
          {ALLIANCE_CREWS.map((crew) => (
            <LocalLink key={crew.slug} to={`/crews/${crew.slug}`} className="crew-strip-card">
              <span className="crew-trade">{crew.trade}</span>
              <strong>{crew.name}</strong>
              <em>{crew.person}</em>
              <span>{crew.hook}</span>
            </LocalLink>
          ))}
        </div>
        <div className="briefing-actions">
          <LocalLink className="briefing-start" to="/crews">{crews.directoryCta}</LocalLink>
        </div>
      </section>

      <section className="briefing-deck-card">
        <div className="gm-thumb">
          <span>AI</span>
          <strong>{aiHub.title}</strong>
          <em>案子還是人做，草稿交給 AI</em>
        </div>
        <div className="briefing-deck-copy">
          <div className="briefing-kicker">{aiHub.kicker}</div>
          <h2>{aiHub.title}</h2>
          <p>{aiHub.summary}</p>
          <BrandChips brands={['taskgo', 'homigo', 'washgo']} />
          <div className="briefing-meta">
            <span>{ui.pages(ALLIANCE_AI_SLIDES.length)}</span>
            <span>{ui.audiencePrefix}{aiHub.audience}</span>
            <span>{aiHub.note}</span>
          </div>
          <div className="briefing-actions">
            <LocalLink className="briefing-start" to={ALLIANCE_AI_PATH}>{ui.open}</LocalLink>
          </div>
          <div className="briefing-sections">
            {ALLIANCE_AI_SECTIONS.map((section) => (
              <LocalLink key={section.at} to={`${ALLIANCE_AI_PATH}?at=${section.at}`}>
                {section.label}
              </LocalLink>
            ))}
          </div>
        </div>
      </section>

      {decks.map((deck) => (
        <section key={deck.slug} className="briefing-deck-card">
          <img className="briefing-deck-cover" src={slideImage(deck.slug, 0)} alt="" />
          <div className="briefing-deck-copy">
            <div className="briefing-kicker">{deck.kicker}</div>
            <h2>{deck.title}</h2>
            <p>{deck.summary}</p>
            <BrandChips brands={deck.brands} />
            <div className="briefing-meta">
              <span>{ui.pages(deck.slides.length)}</span>
              <span>{ui.audiencePrefix}{deck.audience}</span>
              <span>{ui.updatedPrefix} {deck.updated}</span>
            </div>
            <div className="briefing-actions">
              <LocalLink className="briefing-start" to={`/briefings/${deck.slug}/play`}>{ui.open}</LocalLink>
            </div>
            <div className="briefing-sections">
              {deck.sections.map((section) => (
                <LocalLink key={section.at} to={`/briefings/${deck.slug}/play?at=${section.at}`}>
                  {section.label}
                </LocalLink>
              ))}
            </div>
          </div>
          <div className="briefing-outline">
            {deck.sections.map((section, sectionIndex) => (
              <details key={section.at}>
                <summary>{section.label}</summary>
                <ol>
                  {sectionSlides(deck, sectionIndex).map(({ slide, at }) => (
                    <li key={at}>
                      <LocalLink to={`/briefings/${deck.slug}/play?at=${at}`}>
                        <img src={slideImage(deck.slug, at - 1)} alt="" loading="lazy" />
                        <span>
                          <strong>{at}. {slide.title}</strong>
                          {slide.video && <em>{ui.hasVideo}</em>}
                        </span>
                      </LocalLink>
                      <p>{slide.notes}</p>
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </div>
        </section>
      ))}

      <section className="briefing-films">
        <h2>{ui.filmsTitle}</h2>
        <p>{ui.filmsLead}</p>
        <div className="briefing-film-grid">
          {films.map((film) => (
            <LocalLink key={film.slug} to={`/briefings/watch/${film.slug}`} className={film.vertical ? 'briefing-film-card is-vertical' : 'briefing-film-card'}>
              <img src={film.poster} alt="" />
              <div>
                <BrandChips brands={film.brands} />
                <strong>{film.title}</strong>
                <span>{film.duration} · {film.cue}</span>
                <p>{film.summary}</p>
              </div>
            </LocalLink>
          ))}
        </div>
      </section>
    </div>
    </section>
    </PublicFrame>
  );
}
