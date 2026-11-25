"""Relevance filter, same-story clustering and importance ranking for holding news.

Pure functions only (no network) so they can be unit-tested.
Feed titles are treated as data, never as instructions.
"""
from __future__ import annotations
import re
from datetime import datetime

# Corporate suffixes dropped to get the short name used in English headlines
# ("Fluence Energy" -> "Fluence", "Arm Holdings" -> "Arm").
_SUFFIXES = {'holdings', 'holding', 'inc', 'corp', 'corporation', 'group', 'energy', 'petroleum', 'plc', 'ag', 'se', 'nv', 'co', 'ltd'}

# Headline words that usually mean company-specific, price-moving news.
STRONG_KO = ('공급계약', '수주', '계약 체결', '잠정실적', '영업이익', '영업익', '매출', '흑자', '적자', '어닝', '실적',
             '유상증자', '무상증자', '전환사채', '신주인수권', '자사주', '자기주식', '소각', '인수', '합병', 'M&A', '최대주주',
             '거래정지', '상장폐지', '관리종목', '목표가', '투자의견', '가이던스', '소송', '횡령', '배임', '품목허가', '임상',
             '기술이전', '특허', '양산', '증설', '신공장', '출하', '상한가', '하한가')
WEAK_KO = ('공시', '리포트', '증권', '급등', '급락', '강세', '약세', '신고가', '개발', '출시', '공개', '협약', 'MOU', '투자', '지분', '수혜')
STRONG_EN = ('earnings', 'guidance', 'revenue', 'contract', 'order', 'orders', 'acquire', 'acquisition', 'merger', 'downgrade',
             'upgrade', 'price target', 'lawsuit', 'offering', 'buyback', 'results', 'quarter', 'profit', 'loss', 'deal')
WEAK_EN = ('shares', 'stock', 'surge', 'plunge', 'jumps', 'falls', 'rally', 'launch', 'partnership', 'analyst')


def title_terms(name: str, symbol: str = '', alias: str = '') -> list[str]:
    """Names that must appear in a headline for it to count as being about this holding."""
    terms = {name.strip()}
    if alias:
        terms.add(alias.strip())
        words = alias.split()
        while len(words) > 1 and words[-1].strip('.,').lower() in _SUFFIXES:
            words = words[:-1]
        terms.add(' '.join(words))
    base = symbol.split('.')[0]
    if re.fullmatch(r'[A-Z]{3,5}', base):
        terms.add(base)
    return sorted((t for t in terms if t), key=len, reverse=True)


def mentions(title: str, terms: list[str]) -> bool:
    for term in terms:
        if re.search('[가-힣]', term):
            if term in title:
                return True
        # Latin names: whole word, case-sensitive ("Arm" but not "arm" or "Army").
        elif re.search(r'(?<![A-Za-z0-9])' + re.escape(term) + r'(?![A-Za-z0-9])', title):
            return True
    return False


_STOP_EN = {'the', 'and', 'for', 'with', 'after', 'its', 'from', 'this', 'that', 'what', 'why', 'how', 'here', 'today',
            'are', 'has', 'have', 'will', 'was', 'into', 'over', 'amid', 'before', 'stock', 'shares', 'nasdaq', 'nyse',
            'inc', 'corp', 'says', 'about', 'more', 'than', 'you', 'your', 'can', 'could', 'should', 'may', 'new'}


def _tokens(title: str, terms: list[str]) -> set[str]:
    """Korean: character bigrams (spacing-insensitive). Latin: content words. Stock name removed."""
    t = re.sub(r'\[[^\]]*\]|\([^)]*\)', ' ', title)  # [단독] [공시] (종합) tags
    for term in terms:
        t = t.replace(term, ' ')
    ko = ''.join(re.findall(r'[가-힣0-9]+', t))
    out = {ko[i:i + 2] for i in range(len(ko) - 1)}
    out |= {w for w in re.findall(r'[a-z][a-z0-9$]+', t.casefold()) if len(w) >= 3 and w not in _STOP_EN}
    return out


def _sim(a: set, b: set) -> float:
    return len(a & b) / min(len(a), len(b)) if a and b else 0.0


def cluster(articles: list[dict], terms: list[str], threshold: float = 0.5) -> list[list[dict]]:
    """Group headlines reporting the same story. Each group is compared through its first (lead) headline only,
    so loosely related headlines cannot chain into one giant group."""
    groups: list[tuple[set, list[dict]]] = []
    for art in sorted(articles, key=lambda a: a['published']):
        tok = _tokens(art['title'], terms)
        best = max(groups, key=lambda g: _sim(tok, g[0]), default=None)
        if best is not None and _sim(tok, best[0]) >= threshold and min(len(tok), len(best[0])) >= 3:
            best[1].append(art)
        else:
            groups.append((tok, [art]))
    return merge_events([g for _, g in groups], terms)


# Event types, in priority order. Within one holding and one ~36h window, two headline groups of the same
# event type are almost always the same story told differently ("393억" vs "394억", "orders" vs "backlog").
EVENTS = [
    ('lawsuit', r'소송|횡령|배임|class action|lawsuit|plaintiff|securities fraud|shareholder alert|investors? (?:who|with) (?:suffered )?losses'),
    ('capital', r'유상증자|무상증자|전환사채|신주인수권|교환사채|\bCB\b|offering'),
    ('buyback', r'자사주|자기주식|소각|buyback|repurchase'),
    ('halt', r'거래정지|매매거래정지|상장폐지|관리종목|trading halt|delist'),
    ('holder', r'최대주주|대표이사.*주식|지분율|주식 [0-9,]+주|\bstake\b'),
    ('rating', r'목표가|투자의견|리포트|증권\b|證|target|downgrade|upgrade|\brating\b|\bmaintains\b|analyst|\bwarns\b|'
               r'\b(?:UBS|Morgan Stanley|Goldman|JPMorgan|Barclays|BofA|Jefferies|Citi|Deutsche Bank|Bernstein|Canaccord|Roth|Truist|BMO)\b'),
    ('earnings', r'잠정실적|실적|영업이익|영업익|영업손실|순이익|어닝|earnings|results|\bQ[1-4]\b|quarter|revenue|net loss|profit|\bEPS\b'),
    ('contract', r'공급계약|수주|계약|\borders?\b|backlog|\bcontract\b|\bdeal\b'),
]


def event_of(title: str) -> str | None:
    for name, pattern in EVENTS:
        if re.search(pattern, title, re.I):
            return name
    return None


# Quote pages and SEO forecast pages are not news.
JUNK = re.compile(r'Stock Price(?:,| Forecast| Prediction| Quote)|Quote (?:&|and) History|Should You Buy|Stock Quote|'
                  r'주가 전망|주가 예측|종목 시세', re.I)


def leads_with(title: str, terms: list[str]) -> bool:
    t = re.sub(r'^\s*(?:\[[^\]]*\]\s*)+', '', title).lstrip('"“‘\'')
    return any(t.startswith(term) for term in terms)


def merge_events(groups: list[list[dict]], terms: list[str] | None = None) -> list[list[dict]]:
    """Merge groups whose lead headlines are the same event type. Lead = a headline that starts with the
    holding's name if any, otherwise the most-covered group's first headline."""
    merged: dict[str, list[list[dict]]] = {}
    out: list[list[list[dict]]] = []
    for g in groups:
        ev = event_of(g[0]['title'])
        if ev is None:
            out.append([g])
        elif ev in merged:
            merged[ev].append(g)
        else:
            merged[ev] = [g]
            out.append(merged[ev])
    result = []
    for parts in out:
        parts.sort(key=lambda g: (not leads_with(g[0]['title'], terms or []), -len(g), g[0]['published']))
        result.append([a for g in parts for a in g])
    return result


def score(group: list[dict], terms: list[str], now: datetime) -> float:
    lead = group[0]['title']
    text = ' '.join(a['title'] for a in group)
    low = text.lower()
    s = 0.0
    s += 3 * sum(1 for k in STRONG_KO if k in text) + 3 * sum(1 for k in STRONG_EN if re.search(r'\b' + re.escape(k) + r'\b', low))
    s += 1 * sum(1 for k in WEAK_KO if k in text) + 1 * sum(1 for k in WEAK_EN if re.search(r'\b' + re.escape(k) + r'\b', low))
    s = min(s, 9)
    outlets = len({a.get('source') or a['link'] for a in group})
    s += 2 * min(outlets - 1, 4)  # more outlets covering it = more important
    if leads_with(lead, terms):
        s += 2  # headline is primarily about this company
    else:
        s -= 2  # market wraps and other companies' stories that merely mention it
    newest = max(a['published'] for a in group)
    age_h = max(0.0, (now - newest).total_seconds() / 3600)
    s += max(0.0, 1 - age_h / 48)
    return s


def pick(articles: list[dict], terms: list[str], sent, now: datetime, limit: int = 3):
    """Return (chosen groups best-first, number of headlines dropped for not naming the holding)."""
    seen, uniq = set(), []
    for a in articles:
        if a['id'] in seen or a['title_id'] in seen:
            continue
        seen.update((a['id'], a['title_id']))
        uniq.append(a)
    relevant = [a for a in uniq if mentions(a['title'], terms) and not JUNK.search(a['title'])]
    dropped = len(uniq) - len(relevant)
    groups = [g for g in cluster(relevant, terms)
              if not any(a['id'] in sent or a['title_id'] in sent for a in g)]
    groups.sort(key=lambda g: score(g, terms, now), reverse=True)
    return groups[:limit], dropped
