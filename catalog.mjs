import { loadVacancies } from './vacancy-data.mjs';

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[char]);
const pageSize = 32;
const dateFormat = new Intl.DateTimeFormat('ru', {day:'numeric',month:'short'});
const placeholder = /(?:подробности|детали).*(?:исходн|оригинал|самой вакансии)|^см\.? оригинал/i;
const formatNames = {
  Remote: /remote|удал[её]н/i,
  Office: /office|офис|on.site/i,
  Hybrid: /hybrid|гибрид/i,
  Cyprus: /cyprus|кипр|лимас+ол|пафос/i,
  'Africa & Asia': /africa.*asia|африк.*ази/i
};
let jobs = [], categories = [], category = '', favoritesOnly = false, limit = pageSize;
let previousFocus;
const categoryCounts = new Map();

function savedJobs() {
  try { return new Set(JSON.parse(localStorage.getItem('igc-favs') ?? '[]')); }
  catch { return new Set(); }
}
const favorites = savedJobs();

function showDate(date) {
  const day = Date.parse(date + 'T12:00:00');
  return Number.isFinite(day) ? dateFormat.format(day) : '';
}

function salaryLabel(job) {
  return job.salary === 'Не указана' ? 'Зарплата не указана' : job.salary;
}

function card(job) {
  const saved = favorites.has(job.id);
  const chips = [job.location,job.level,job.category].filter((value) => value && !/^не указан/i.test(value));
  const summary = job.description || '';
  return `<article class="card">
    <div class="cardtop"><span class="avatar" aria-hidden="true">${esc(job.company?.[0] ?? 'i')}</span>
      <span class="company">${esc(job.company)}</span><time class="date" datetime="${esc(job.date)}">${esc(showDate(job.date))}</time></div>
    <div><h3><button type="button" class="job-title" data-open="${esc(job.id)}">${esc(job.title)}</button></h3>
      <div class="salary">${esc(salaryLabel(job))}</div></div>
    <div class="chips">${chips.map((chip) => `<span class="chip">${esc(chip)}</span>`).join('')}</div>
    <p>${esc(summary.slice(0,260))}${summary.length > 260 ? '…' : ''}</p>
    <div class="actions"><button type="button" data-open="${esc(job.id)}">Открыть вакансию</button>
      <button type="button" class="save" data-save="${esc(job.id)}" aria-label="${saved ? 'Убрать из избранного' : 'В избранное'}" aria-pressed="${saved}">${saved ? '♥' : '♡'}</button></div>
  </article>`;
}

const mobileLayout = matchMedia('(max-width: 800px)');
const toggle = $('filter-toggle');
function setFiltersOpen(open) {
  toggle.setAttribute('aria-expanded', String(open));
  $('filters').classList.toggle('expanded', open);
}
toggle.onclick = () => setFiltersOpen(toggle.getAttribute('aria-expanded') !== 'true');
$('apply-filters').onclick = () => {
  setFiltersOpen(false);
  toggle.focus({preventScroll:true});
  toggle.scrollIntoView({block:'start'});
};
$('mobile-category').onchange = (event) => {
  category = event.target.value;
  resetPage();
};
function updateCount() {
  $('hero-count').textContent = jobs.length.toLocaleString('ru') +
    (mobileLayout.matches ? ' вакансий' : ' вакансий из отраслевых Telegram-каналов');
}
mobileLayout.addEventListener('change', updateCount);

function render() {
  const search = $('q').value.trim().toLowerCase();
  const format = $('format').value, pay = $('pay').value, level = $('level').value.toLowerCase();
  const filtered = jobs.filter((job) => {
    if (category && job.category !== category) return false;
    if (favoritesOnly && !favorites.has(job.id)) return false;
    if (format && !(formatNames[format]?.test(job.location ?? ''))) return false;
    if (level && !(job.level ?? '').toLowerCase().includes(level)) return false;
    if (pay && (/\d/.test(job.salary) !== (pay === 'numeric'))) return false;
    return !search || [job.title,job.company,job.category,job.location,job.experience,job.description,
      ...(job.postingDetails ?? []).map(({text})=>text)].join(' ').toLowerCase().includes(search);
  });
  if ($('sort').value === 'score') filtered.sort((a,b) => b.score - a.score || b.date.localeCompare(a.date));
  const active = [category,format,level,pay].filter(Boolean).length;
  toggle.textContent = active ? 'Фильтры · ' + active : 'Фильтры';
  $('mobile-category').value = category;
  $('apply-filters').textContent = 'Показать результаты (' + filtered.length + ')';
  $('heading').textContent = favoritesOnly ? 'Избранное' : category || 'Все вакансии';
  $('result-count').textContent = 'Найдено ' + filtered.length.toLocaleString('ru');
  $('cats').innerHTML = ['', ...categories].map((name) =>
    `<button type="button" class="cat ${name === category ? 'active' : ''}" data-cat="${esc(name)}" aria-pressed="${name === category}">${esc(name || 'Все категории')}<span class="count">${categoryCounts.get(name) ?? jobs.length}</span></button>`
  ).join('');
  $('list').innerHTML = filtered.length ? filtered.slice(0,limit).map(card).join('') :
    '<p class="empty">По этим параметрам вакансий нет.</p>';
  $('more').hidden = filtered.length <= limit;
  $('all').classList.toggle('selected', !favoritesOnly);
  $('fav').classList.toggle('selected', favoritesOnly);
}

function safeLink(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch { return ''; }
}

function openJob(id) {
  const job = jobs.find((item) => item.id === id);
  if (!job) return;
  previousFocus = document.activeElement;
  const source = safeLink(job.link);
  const application = safeLink(job.applyUrl);
  const contact = /^[a-z\d_]{4,32}$/i.test(job.contact ?? '') ? job.contact : '';
  const email = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(job.contactEmail ?? '') ? job.contactEmail : '';
  const blocks = job.postingDetails ?? [];
  const requirements = job.experience && !placeholder.test(job.experience) ? job.experience : '';
  const detailSections = blocks.map(({title,text}) => `<section><h3>${esc(title)}</h3><p>${esc(text)}</p></section>`).join('');
  $('details').innerHTML = `<button class="close" type="button" aria-label="Закрыть" autofocus>×</button>
    <div class="muted">${esc(job.company)}</div>
    <h2 id="job-title">${esc(job.title)}</h2><p class="salary">${esc(salaryLabel(job))}</p>
    <div class="chips"><span class="chip">${esc(job.location)}</span><span class="chip">${esc(job.category)}</span></div>
    <section><h3>О вакансии</h3><p>${esc(job.description)}</p></section>
    ${requirements ? `<section><h3>Требования</h3><p>${esc(requirements)}</p></section>` : ''}
    ${detailSections}
    <section><h3>Отклик</h3>
      ${email ? `<a class="button primary" href="mailto:${esc(email)}">${esc(email)}</a>` : application ? `<a class="button primary" href="${esc(application)}" target="_blank" rel="noopener noreferrer">Откликнуться на сайте компании</a>` : contact ? `<a class="button primary" href="https://t.me/${esc(contact)}" target="_blank" rel="noopener noreferrer">@${esc(contact)}</a>` : '<p class="muted">Отдельный контакт к объявлению не добавлен.</p>'}
      ${source ? `<p><a href="${esc(source)}" target="_blank" rel="noopener noreferrer">Источник · ${esc(job.source)}</a></p>` : ''}
    </section>
    <details class="reviewbox"><summary>${job.reviewType === 'rule' ? 'Проверка полноты' : 'AI Review'} · ${esc(job.score)}/100</summary><p>${esc(job.review)}</p></details>`;
  const dialog = $('job-dialog');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $('details').querySelector('.close').focus();
}

function resetPage() {
  limit = pageSize;
  render();
}

$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  resetPage();
  $('q').blur();
  setFiltersOpen(false);
  $('heading').scrollIntoView({block:'start'});
});
$('q').addEventListener('input', resetPage);
for (const id of ['format','level','pay','sort']) $(id).addEventListener('change', resetPage);
$('cats').addEventListener('click', (event) => {
  const button = event.target.closest('[data-cat]');
  if (!button) return;
  category = button.dataset.cat;
  resetPage();
  $('cats').querySelector('.active')?.focus();
});
$('list').addEventListener('click', (event) => {
  const open = event.target.closest('[data-open]');
  if (open) return openJob(open.dataset.open);
  const save = event.target.closest('[data-save]');
  if (!save) return;
  const id = save.dataset.save;
  if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
  try { localStorage.setItem('igc-favs', JSON.stringify([...favorites])); } catch {}
  render();
  Array.from($('list').querySelectorAll('[data-save]')).find((button) => button.dataset.save === id)?.focus();
});
$('details').addEventListener('click', (event) => {
  if (event.target.closest('.close')) $('job-dialog').close();
});
$('job-dialog').addEventListener('click', (event) => {
  if (event.target === $('job-dialog')) $('job-dialog').close();
});
$('job-dialog').addEventListener('close', () => previousFocus?.focus());
$('all').onclick = () => { favoritesOnly = false; category = ''; resetPage(); };
$('fav').onclick = () => { favoritesOnly = true; category = ''; resetPage(); };
$('reset').onclick = () => {
  category = '';
  for (const id of ['q','format','level','pay']) $(id).value = '';
  resetPage();
};
for (const id of ['grid','rows']) $(id).onclick = () => {
  $('list').classList.toggle('list-view', id === 'rows');
  for (const view of ['grid','rows']) {
    $(view).classList.toggle('selected', view === id);
    $(view).setAttribute('aria-pressed', String(view === id));
  }
};
$('more').onclick = () => {
  const offset = limit;
  limit += pageSize;
  render();
  $('list').children[offset]?.querySelector('.job-title')?.focus();
};

try {
  jobs = await loadVacancies();
  categories = [...new Set(jobs.map((job) => job.category))].filter(Boolean).sort();
  for (const job of jobs) categoryCounts.set(job.category, (categoryCounts.get(job.category) ?? 0) + 1);
  $('mobile-category').add(new Option('Все категории', ''));
  for (const name of categories) {
    $('mobile-category').add(new Option(name + ' (' + categoryCounts.get(name) + ')', name));
  }
  updateCount();
  render();
  const requested = new URLSearchParams(location.search).get('job');
  if (requested) openJob(requested);
} catch {
  $('result-count').textContent = 'Каталог временно недоступен. Перезагрузи страницу.';
}
