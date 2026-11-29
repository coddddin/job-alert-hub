import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCompanyName, companyLinks, COMPANY_SITES } from '../lib/company-links.js';

test('법인 표기와 앞뒤 공백을 걷어 낸다', () => {
  assert.equal(cleanCompanyName('주식회사 네이버'), '네이버');
  assert.equal(cleanCompanyName('(주)카카오'), '카카오');
  assert.equal(cleanCompanyName('㈜한빛'), '한빛');
  assert.equal(cleanCompanyName('네이버(주)'), '네이버');
  assert.equal(cleanCompanyName('(유)더존'), '더존');
  assert.equal(cleanCompanyName('더존 유한회사'), '더존');
  assert.equal(cleanCompanyName('  우리   회사  '), '우리 회사');
});

test('법인 표기를 뺀 뒤 공백만 남으면 빈 이름이다', () => {
  assert.equal(cleanCompanyName('(주)'), '');
  assert.equal(cleanCompanyName('   '), '');
  assert.equal(cleanCompanyName(null), '');
  assert.equal(cleanCompanyName(undefined), '');
  assert.equal(cleanCompanyName(42), '');
});

test('회사명이 비면 링크를 만들지 않는다 (줄을 숨긴다)', () => {
  assert.deepEqual(companyLinks(''), []);
  assert.deepEqual(companyLinks('(주)'), []);
  assert.deepEqual(companyLinks(undefined), []);
});

test('정리한 회사명을 인코딩해 세 사이트의 검색 주소를 만든다', () => {
  const links = companyLinks('(주)네이버 ');
  assert.deepEqual(links.map(link => link.id), COMPANY_SITES.map(site => site.id));
  assert.equal(links.length, 3);
  for (const link of links) {
    const url = new URL(link.url);
    assert.equal(url.protocol, 'https:');
    assert.ok(url.search.includes(encodeURIComponent('네이버')), link.url);
    assert.ok(!link.url.includes('(주)'), link.url);
    assert.ok(url.searchParams.get('query').startsWith('네이버'), link.url); // 앞 공백·법인 표기 없이
  }
  assert.equal(links[0].url, 'https://www.jobplanet.co.kr/search?query=%EB%84%A4%EC%9D%B4%EB%B2%84');
  // 크레딧잡은 주소 형식을 확인하지 못해 네이버에서 "회사명 크레딧잡"을 검색한다.
  assert.equal(new URL(links[1].url).searchParams.get('query'), '네이버 크레딧잡');
  assert.equal(links[2].url, 'https://search.naver.com/search.naver?query=%EB%84%A4%EC%9D%B4%EB%B2%84');
});

test('특수문자가 있어도 주소를 깨뜨리거나 파라미터를 추가하지 못한다', () => {
  for (const link of companyLinks('A&B 코리아 #1?x=y')) {
    const url = new URL(link.url);
    assert.equal(url.searchParams.size, 1, link.url);
    assert.equal(url.hash, '');
    assert.ok(link.url.includes(encodeURIComponent('A&B 코리아 #1?x=y')), link.url);
  }
});
