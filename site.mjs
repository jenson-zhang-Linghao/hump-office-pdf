import { readFileSync } from 'node:fs';

const messages = JSON.parse(readFileSync(new URL('./src/translations.json', import.meta.url), 'utf8'));
const escape = value => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
})[char]);

export function siteConfig(rawUrl) {
  const siteUrl = rawUrl ? new URL(rawUrl) : undefined;
  if (siteUrl && (!['https:', 'http:'].includes(siteUrl.protocol) || siteUrl.search || siteUrl.hash || siteUrl.username || siteUrl.password)) {
    throw new Error('SITE_URL must be a public HTTP(S) URL without credentials, a query, or a fragment.');
  }
  const base = siteUrl ? siteUrl.pathname.replace(/\/*$/, '/') : '/';
  const paths = { 'zh-CN': base, en: base + 'en/' };
  const publicUrls = siteUrl && Object.fromEntries(Object.entries(paths).map(([locale, path]) => [locale, new URL(path, siteUrl).href]));

  function render(html, locale) {
    const column = locale === 'en' ? 1 : 0;
    const other = locale === 'en' ? 'zh-CN' : 'en';
    const values = {
      locale, base, siteUrl: siteUrl?.origin ?? '',
      currentPath: paths[locale], alternatePath: paths[other], alternateLocale: other, alternateLabel: column ? '中文' : 'English',
      socialLocale: column ? 'en_US' : 'zh_CN', socialAlternate: column ? 'zh_CN' : 'en_US',
    };
    const tags = [];
    const schema = {
      '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'OwlOffice PDF',
      applicationCategory: 'UtilitiesApplication', operatingSystem: 'Any', inLanguage: locale,
      description: messages.siteDescription[column],
    };
    if (publicUrls) {
      schema.url = publicUrls[locale];
      tags.push(
        `<link rel="canonical" href="${escape(publicUrls[locale])}">`,
        `<meta property="og:url" content="${escape(publicUrls[locale])}">`,
        `<link rel="alternate" hreflang="zh-CN" href="${escape(publicUrls['zh-CN'])}">`,
        `<link rel="alternate" hreflang="en" href="${escape(publicUrls.en)}">`,
        `<link rel="alternate" hreflang="x-default" href="${escape(publicUrls['zh-CN'])}">`,
      );
    }
    tags.push(`<script id="site-schema" type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>`);
    return html.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      const value = values[key] ?? messages[key]?.[column];
      if (value === undefined) throw new Error(`Unknown translation placeholder: ${key}`);
      return escape(value);
    }).replace('<!-- site-metadata -->', tags.join('\n    '));
  }

  return {
    base,
    plugin: {
      name: 'localized-pdf-pages',
      transformIndexHtml(html, context) {
        if (!context.server) return html;
        const requested = (context.originalUrl ?? context.path).split('?')[0];
        const language = [paths.en, paths.en.slice(0, -1), paths.en + 'index.html'].includes(requested) ? 'en' : 'zh-CN';
        return render(html, language);
      },
      generateBundle: {
        order: 'post',
        handler(_, files) {
          const entry = files['index.html'];
          if (!entry || entry.type !== 'asset' || typeof entry.source !== 'string') {
            throw new Error('Cannot generate localized pages without the built index.html.');
          }
          const html = entry.source;
          entry.source = render(html, 'zh-CN');
          this.emitFile({ type: 'asset', fileName: 'en/index.html', source: render(html, 'en') });
          let robots = 'User-agent: *\nAllow: /\n';
          if (publicUrls) {
            robots += 'Sitemap: ' + new URL('sitemap.xml', publicUrls['zh-CN']).href + '\n';
            const urls = Object.values(publicUrls).map(url => `  <url><loc>${escape(url)}</loc></url>`).join('\n');
            this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n` });
          }
          this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots });
        },
      },
    },
  };
}
