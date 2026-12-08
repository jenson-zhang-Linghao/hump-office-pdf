import messages from './translations.json';

export type Locale = 'zh-CN' | 'en';
type Message = keyof typeof messages;
type Values = Record<string, string | number>;

export const siteBase = document.documentElement.dataset.base || '/';
let locale: Locale = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';

export function localePath(language: Locale) {
  return siteBase + (language === 'en' ? 'en/' : '');
}

export function currentLocale() {
  return locale;
}

export function t(key: Message, values: Values = {}) {
  return messages[key][locale === 'en' ? 1 : 0].replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

export function setLocale(language: Locale) {
  locale = language;
  document.documentElement.lang = language;
  document.title = t('siteTitle');
  for (const [selector, value] of [
    ['meta[name="description"]', t('siteDescription')],
    ['meta[property="og:title"]', t('siteTitle')],
    ['meta[property="og:description"]', t('siteDescription')],
    ['meta[property="og:locale"]', language === 'en' ? 'en_US' : 'zh_CN'],
    ['meta[property="og:locale:alternate"]', language === 'en' ? 'zh_CN' : 'en_US'],
  ]) document.querySelector(selector)?.setAttribute('content', value);

  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-label], [data-i18n-title]')) {
    if (element.dataset.i18n) element.textContent = t(element.dataset.i18n as Message);
    if (element.dataset.i18nLabel) element.setAttribute('aria-label', t(element.dataset.i18nLabel as Message));
    if (element.dataset.i18nTitle) element.title = t(element.dataset.i18nTitle as Message);
  }
  const other = language === 'en' ? 'zh-CN' : 'en';
  const link = document.querySelector<HTMLAnchorElement>('#language-switch')!;
  link.href = localePath(other);
  link.lang = other;
  link.hreflang = other;
  link.textContent = other === 'en' ? 'English' : '中文';
  document.querySelector<HTMLAnchorElement>('.brand-icon')!.href = localePath(language);

  const siteUrl = document.documentElement.dataset.siteUrl;
  if (siteUrl) {
    const url = new URL(localePath(language), siteUrl).href;
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', url);
    document.querySelector('meta[property="og:url"]')?.setAttribute('content', url);
  }
  const schema = document.querySelector<HTMLScriptElement>('#site-schema');
  if (schema?.textContent) {
    const data = JSON.parse(schema.textContent);
    data.description = t('siteDescription');
    data.inLanguage = language;
    if (siteUrl) data.url = new URL(localePath(language), siteUrl).href;
    schema.textContent = JSON.stringify(data);
  }
}
