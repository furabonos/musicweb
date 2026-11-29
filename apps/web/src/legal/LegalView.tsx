import { useI18n } from '../i18n';
import { LEGAL, splitLinks, type LegalKind } from './content';

/** `/privacy`, `/terms` (SPEC 4.12, T25). 화면 언어로 보여 준다. 로그인 불필요 */
export function LegalView({ kind }: { kind: LegalKind }) {
  const { locale } = useI18n();
  const doc = LEGAL[locale][kind];
  return (
    <section className="wrap results legal" aria-labelledby="legal-title">
      <div className="card">
        <h1 id="legal-title">{doc.title}</h1>
        <p className="legal-effective">{doc.effective}</p>
        {doc.sections.map((s) => (
          <section key={s.heading}>
            <h2>{s.heading}</h2>
            {s.blocks.map((b, i) =>
              Array.isArray(b) ? (
                <ul key={i}>
                  {b.map((li) => (
                    <li key={li}>
                      <Rich text={li} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p key={i}>
                  <Rich text={b} />
                </p>
              ),
            )}
          </section>
        ))}
      </div>
    </section>
  );
}

/** 글자 속 `[글자](주소)`만 링크로. 바깥 주소는 새 탭 */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        'href' in p ? (
          <a key={i} href={p.href} target="_blank" rel="noopener">
            {p.text}
          </a>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}
