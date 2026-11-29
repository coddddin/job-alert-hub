/**
 * 공고 상세의 "회사 정보" 줄: 회사 이름을 다른 사이트에서 검색하는 링크를 만든다.
 *
 * 이 사이트는 그 사이트의 회사 정보를 가져오지 않는다. 사용자가 링크를 눌러 새 창으로 이동할 뿐이다.
 * 검색 주소 형식은 이 개발 환경에서 접속해 확인하지 못했다(잡플래닛은 널리 쓰이는 형식, 크레딧잡은 네이버 검색으로 대신).
 */

/** 회사 법인 표기. 검색어에 남기면 결과가 줄어들어 뺀다. */
const LEGAL_FORM = /㈜|\(주\)|주식회사|\(유\)|유한회사/g;

/** 회사 이름에서 법인 표기와 앞뒤·중복 공백을 걷어 낸다. 이름이 없으면 빈 문자열. */
export function cleanCompanyName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(LEGAL_FORM, '').replace(/\s+/g, ' ').trim();
}

export const COMPANY_SITES = Object.freeze([
  { id: 'jobplanet', name: '잡플래닛', search: query => `https://www.jobplanet.co.kr/search?query=${query}` },
  // 크레딧잡은 도메인·검색 주소 형식을 확인하지 못해 네이버에서 "회사명 크레딧잡"을 검색한다(주소가 바뀌어도 깨지지 않게).
  { id: 'creditjob', name: '크레딧잡', search: query => `https://search.naver.com/search.naver?query=${query}${encodeURIComponent(' 크레딧잡')}` },
  { id: 'naver', name: '네이버', search: query => `https://search.naver.com/search.naver?query=${query}` },
]);

/** @returns {{ id: string, name: string, url: string }[]} 이름이 비면 빈 배열(줄을 숨긴다). */
export function companyLinks(name) {
  const clean = cleanCompanyName(name);
  if (!clean) return [];
  const query = encodeURIComponent(clean);
  return COMPANY_SITES.map(({ id, name: label, search }) => ({ id, name: label, url: search(query) }));
}
