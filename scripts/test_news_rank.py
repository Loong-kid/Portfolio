import unittest
from datetime import datetime, timedelta, timezone

import news_rank as n

NOW = datetime(2026, 11, 26, 0, 0, tzinfo=timezone.utc)


def art(title, source='S', hours=1, key=None):
    key = key or title
    return {'title': title, 'source': source, 'link': 'https://example.com/' + key,
            'published': NOW - timedelta(hours=hours), 'id': 'id:' + key, 'title_id': 't:' + key}


class NewsRankTests(unittest.TestCase):
    def test_terms_from_alias_and_ticker(self):
        self.assertEqual(n.title_terms('FLNC', 'FLNC', 'Fluence Energy'), ['Fluence Energy', 'Fluence', 'FLNC'])
        self.assertEqual(n.title_terms('Aixtron', 'AIXA.DE', 'Aixtron'), ['Aixtron', 'AIXA'])
        self.assertEqual(n.title_terms('코미코', '183300.KQ'), ['코미코'])

    def test_headline_must_name_the_holding(self):
        self.assertTrue(n.mentions('[공시] 지엔씨에너지, 공급계약', ['지엔씨에너지']))
        self.assertFalse(n.mentions('젠슨 황 복귀에 반도체 관련주 급등', ['사피엔반도체']))
        self.assertTrue(n.mentions('Arm results beat', ['Arm Holdings', 'Arm']))
        self.assertFalse(n.mentions('Army contract and arm wrestling', ['Arm Holdings', 'Arm']))

    def test_same_story_different_wording_is_one_group(self):
        t = ['지엔씨에너지']
        rows = [art('[공시] 지엔씨에너지, DL이앤씨와 394억원 공급계약 체결', 'A'),
                art('지엔씨에너지, 디엘이엔씨와 393억원 규모 김포데이터센터 비상발전기 공급계약', 'B'),
                art('지엔씨에너지, DL이앤씨와 393억원 규모 발전기 공급계약 체결', 'C'),
                art('안병철 대표이사, 지엔씨에너지 주식 5000주 ↑…지분율 30.49%', 'D')]
        groups, dropped = n.pick(rows, t, set(), NOW)
        self.assertEqual(dropped, 0)
        self.assertEqual([len(g) for g in groups], [3, 1])

    def test_unrelated_english_headlines_do_not_chain(self):
        t = ['Fluence Energy', 'Fluence', 'FLNC']
        rows = [art('Fluence Energy Q4 earnings results', 'A'), art('Fluence Energy price target cut by Barclays', 'B'),
                art('Class action lawsuit filed against Fluence Energy', 'C'), art('Fluence Energy misses Q4 revenue estimates', 'D')]
        groups, _ = n.pick(rows, t, set(), NOW, limit=5)
        self.assertEqual(sorted(len(g) for g in groups), [1, 1, 2])

    def test_more_outlets_and_strong_words_rank_first(self):
        t = ['코미코']
        rows = [art('코미코 대표 인터뷰', 'A', hours=1),
                art('유안타證 "코미코, 목표가 23,000원"', 'B', hours=5), art('[리포트] 코미코 목표가 23,000원 유지', 'C', hours=6)]
        groups, _ = n.pick(rows, t, set(), NOW)
        self.assertEqual(len(groups[0]), 2)

    def test_lead_prefers_headline_starting_with_holding(self):
        t = ['Fluence Energy', 'Fluence', 'FLNC']
        rows = [art('Can Dycom, with a backlog surge, outpace Fluence Energy?', 'A', hours=3),
                art('Other site: Dycom backlog surge vs Fluence Energy', 'B', hours=2),
                art('Fluence backlog rises to $8.9 billion on record orders', 'C', hours=1)]
        groups, _ = n.pick(rows, t, set(), NOW)
        self.assertTrue(groups[0][0]['title'].startswith('Fluence backlog'))

    def test_junk_quote_pages_and_body_only_mentions_dropped(self):
        t = ['Fluence Energy', 'Fluence', 'FLNC']
        rows = [art('Fluence Energy Stock Price Forecast. Should You Buy FLNC?'), art('Battery stocks rally'),
                art('Fluence Energy wins contract')]
        groups, dropped = n.pick(rows, t, set(), NOW)
        self.assertEqual(dropped, 2)
        self.assertEqual(len(groups), 1)

    def test_already_sent_group_skipped_and_dedup(self):
        t = ['코미코']
        a, b = art('코미코 신공장 가동', key='x'), art('코미코 신공장 가동', key='y')
        b['title_id'] = a['title_id']
        groups, _ = n.pick([a, b], t, set(), NOW)
        self.assertEqual([len(g) for g in groups], [1])
        groups, _ = n.pick([a], t, {a['id']}, NOW)
        self.assertEqual(groups, [])

    def test_limit_three(self):
        t = ['코미코']
        rows = [art(f'코미코 소식 {w}', key=str(i)) for i, w in enumerate(['가나다라', '마바사아', '자차카타', '파하거너'])]
        groups, _ = n.pick(rows, t, set(), NOW)
        self.assertEqual(len(groups), 3)


if __name__ == '__main__':
    unittest.main()
