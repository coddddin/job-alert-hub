// GitHub Pages용 정적 사이트를 만든다. 개발 서버(server.mjs)의 경로 표를 그대로 써서
// 로컬에서 보던 화면과 배포된 화면이 같은 파일로 이루어지게 한다.
//
//   node scripts/build-site.mjs [출력 폴더] [--site-url 주소]   (기본: apps/web/site, 주소는 환경변수 JOB_ALERT_SITE_URL로도)
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { csp, root, routes } from '../server.mjs';
import { buildFeeds, SITE_URL } from '../lib/feed.js';

// Pages는 응답 헤더를 정할 수 없어 CSP를 meta 태그로 넣는다. frame-ancestors는 meta에서 무시되므로 뺀다.
const metaCsp = csp.split('; ').filter(rule => !rule.startsWith('frame-ancestors')).join('; ');

export async function buildSite(out, { siteUrl = process.env.JOB_ALERT_SITE_URL || SITE_URL } = {}) {
  await rm(out, { recursive: true, force: true });
  const written = [];
  for (const [urlPath, [file]] of routes) {
    const source = path.isAbsolute(file) ? file : path.join(root, file);
    const target = path.join(out, urlPath === '/' ? 'index.html' : urlPath);
    await mkdir(path.dirname(target), { recursive: true });
    if (urlPath === '/') {
      const html = await readFile(source, 'utf8');
      await writeFile(target, html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${metaCsp}">`));
    } else {
      try { await copyFile(source, target); } catch (error) {
        // 실데이터는 수집을 돌린 뒤에만 있다. 없으면 화면이 샘플로 동작한다.
        if (error.code === 'ENOENT' && urlPath.startsWith('/data/live/')) continue;
        throw error;
      }
    }
    written.push(urlPath);
  }
  // 직무별 새 공고 RSS 피드(feeds/*.xml): 파일 목록은 lib/feed.js의 FEEDS에서 만든다.
  const snapshot = await readFile(path.join(root, 'data/live/snapshot.json'), 'utf8').then(JSON.parse, () => null);
  for (const [urlPath, xml] of buildFeeds(snapshot, { siteUrl })) {
    const target = path.join(out, urlPath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, xml);
    written.push(urlPath);
  }
  // Pages가 _로 시작하는 경로를 무시하지 않도록 Jekyll 처리를 끈다.
  await writeFile(path.join(out, '.nojekyll'), '');
  return written;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals } = parseArgs({ options: { 'site-url': { type: 'string' } }, allowPositionals: true });
  const out = path.resolve(positionals[0] ?? path.join(root, 'site'));
  const written = await buildSite(out, values['site-url'] ? { siteUrl: values['site-url'] } : undefined);
  console.log(`정적 사이트 ${written.length}개 파일 → ${out}`);
}
