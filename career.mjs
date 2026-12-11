import { extractCv, suggestCvFields } from './cv-import.mjs';

const fields = ['fullName', 'role', 'contact', 'location', 'summary', 'experience', 'skills', 'education', 'sourceText'];
const socialProviders = {'login-google':'google', 'login-linkedin':'linkedin_oidc'};
let enabledProviders = {};
let socialSignInPending = false;

const matchFields = ['role', 'location', 'summary', 'experience', 'skills', 'sourceText'];
const supportedFiles = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain'
};
const el = (id) => document.getElementById(id);
const editorPage = () => document.body.dataset.page === 'cv';
const stopWords = new Set('опыт работа работы лет года года обязанности резюме компания remote удаленно запрос хочу поиск условия специалист from with years work experience company will and the can skills'.split(' '));
let client, user, config, catalog, suggestedDraft, importing = false, authMode = 'login', busy = false, sessionVersion = 0;
const data = () => Object.fromEntries(fields.map((key) => [key, el(key).value.trim()]));

function words(value) {
  return new Set((value.toLowerCase().match(/[\p{L}\p{N}+#.]{2,}/gu) ?? [])
    .map((word) => word.replace(/^\.+|\.+$/g, ''))
    .filter((word) => word.length > 1 && !stopWords.has(word)));
}

export function stripContacts(text) {
  return text
    .replace(/https?:\/\/\S+/gi, '[ссылка]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/@[a-z0-9_]{4,}/gi, '[профиль]')
    .replace(/(?:\+?\d[\d ()-]{8,}\d)/g, '[номер]');
}

export function rankJobs(profile, jobs) {
  const main = words([profile.role, profile.skills].filter(Boolean).join(' '));
  const other = words([profile.summary, profile.experience, profile.sourceText].filter(Boolean).join(' '));
  const wantsRemote = /\bremote\b|удал[её]н/i.test(profile.location ?? '');
  const recent = (date) => Math.max(0, 1 - (Date.now() - Date.parse(date)) / (45 * 86400000)) || 0;
  return jobs.flatMap((job) => {
    if (!job.id || !job.title) return [];
    const primary = words([job.title, job.category].filter(Boolean).join(' '));
    const secondary = words([job.experience, job.description].filter(Boolean).join(' '));
    const scoring = Array.from(new Set([...main, ...other])).flatMap((word) => {
      const weight = main.has(word) ? 3 : 1;
      if (primary.has(word)) return [{word, score: weight * 3}];
      return secondary.has(word) ? [{word, score: weight}] : [];
    });
    if (!scoring.length) return [];
    const remote = wantsRemote && /remote|удал[её]н/i.test(job.location ?? '') ? 3 : 0;
    const score = scoring.reduce((sum, item) => sum + item.score, remote) + recent(job.date);
    return [{job, score, terms: scoring.sort((a, b) => b.score - a.score).slice(0, 4).map(({word}) => word)}];
  }).sort((a, b) => b.score - a.score || (b.job.date ?? '').localeCompare(a.job.date ?? ''));
}

function line(parent, tag, value) {
  if (!value) return;
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
}

function renderResume() {
  const cv = data();
  const paper = el('resume');
  paper.replaceChildren();
  line(paper, 'h2', cv.fullName || 'Ваше имя');
  line(paper, 'p', [cv.role, cv.location, cv.contact].filter(Boolean).join(' · '));
  for (const [key, title] of Object.entries({summary:'О себе', experience:'Опыт работы', skills:'Навыки и языки', education:'Образование'})) {
    if (!cv[key]) continue;
    const section = document.createElement('section');
    line(section, 'h3', title);
    line(section, 'p', cv[key]);
    paper.append(section);
  }
}

function status(id, text, error = false) {
  const node = el(id);
  node.textContent = text;
  node.dataset.error = String(error);
}

function setAuthMode(next) {
  authMode = next;
  const form = el('auth');
  form.querySelector('button[type=submit], button:not([type])').textContent =
    {login:'Войти', signup:'Зарегистрироваться', recovery:'Установить новый пароль'}[next];
  el('auth-switch').textContent = next === 'signup' ? 'Уже есть аккаунт' : 'Создать аккаунт';
  el('auth-switch').hidden = next === 'recovery';
  el('reset-password').hidden = next === 'recovery';
  el('email').disabled = next === 'recovery';
  el('email').required = next !== 'recovery';
  el('password').autocomplete = next === 'login' ? 'current-password' : 'new-password';
  el('password').minLength = next === 'login' ? 1 : 12;
}

async function getCatalog() {
  catalog ??= fetch('./jobs.json', {cache:'no-cache'}).then(async (response) => {
    if (!response.ok) throw new Error('Не удалось загрузить вакансии.');
    const jobs = await response.json();
    if (!Array.isArray(jobs)) throw new Error('Каталог недоступен.');
    return jobs;
  }).catch((error) => {
    catalog = undefined;
    throw error;
  });
  return catalog;
}

function renderMatches(items) {
  const list = el('matches');
  list.replaceChildren();
  for (const {job, reason, terms} of items) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = './?job=' + encodeURIComponent(job.id);
    link.textContent = job.title;
    item.append(link);
    line(item, 'p', [job.company, job.location].filter(Boolean).join(' · '));
    line(item, 'p', reason || 'Совпадения: ' + terms.join(', '));
    list.append(item);
  }
}

async function matchLocally() {
  const cv = data();
  const ranked = rankJobs(cv, await getCatalog()).slice(0, 12);
  renderMatches(ranked);
  status('match-status', ranked.length ? 'Вакансии с совпадениями по должности и навыкам.' : 'Совпадений нет. Укажи должность и несколько конкретных навыков.');
  el('assistant').scrollIntoView({block:'nearest'});
}

function updateAvailability() {
  if (!client) return;
  const accountReady = Boolean(user && authMode !== 'recovery');
  if (editorPage()) {
    const aiReady = Boolean(accountReady && config.aiEnabled && el('consent').checked && !busy);
    el('uploads').hidden = !accountReady;
    el('cv-login').hidden = accountReady;
    for (const id of ['save','load']) el(id).disabled = !accountReady;
    for (const id of ['improve','ai-match']) el(id).disabled = !aiReady;
    el('connection').textContent = accountReady ? user.email : 'Войди, чтобы сохранить черновик и файлы в кабинете.';
    return;
  }
  el('auth').hidden = accountReady;
  el('social-auth').hidden = accountReady || authMode === 'recovery';
  el('account-resume').hidden = !accountReady;
  el('signout').hidden = !user;
  for (const [id, provider] of Object.entries(socialProviders)) {
    el(id).disabled = socialSignInPending || enabledProviders[provider] !== true;
  }
  el('auth-switch').disabled = config.emailDelivery !== true;
  el('reset-password').disabled = config.emailDelivery !== true;
  const pending = [];
  if (config.emailDelivery !== true) pending.push('Регистрация и сброс пароля ждут настройки почты.');
  if (enabledProviders.google !== true) pending.push('Вход через Google пока недоступен.');
  if (enabledProviders.linkedin_oidc !== true) pending.push('Вход через LinkedIn пока недоступен.');
  el('auth-method-status').textContent = pending.join(' ');
  el('connection').textContent = accountReady ? user.email : ({
    recovery:'Введи новый пароль для аккаунта.',
    signup:'Зарегистрируйся с помощью email.',
    login:'Войди, чтобы сохранять черновики и файлы.'
  }[authMode]);
}

function storage() { return client.storage.from('candidate-resumes'); }

async function listFiles() {
  const owner = user?.id;
  const generation = sessionVersion;
  if (!owner) return;
  const {data: files, error} = await storage().list(owner, {limit:10, sortBy:{column:'name', order:'asc'}});
  if (generation !== sessionVersion) return;
  if (error) throw new Error('Не удалось получить список CV.');
  el('files').replaceChildren();
  for (const file of files) {
    if (!/^resume\.(pdf|docx|txt)$/.test(file.name)) continue;
    const item = document.createElement('li');
    item.append(file.name);
    for (const [title, action] of [['Скачать','download'], ['Удалить','delete'], ['Извлечь текст','import']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = title;
      button.addEventListener('click', () => onFileAction(owner, file.name, action).catch(reportAccountError));
      item.append(button);
    }
    el('files').append(item);
  }
}

async function onFileAction(owner, name, action) {
  if (owner !== user?.id) return;
  const path = owner + '/' + name;
  const generation = sessionVersion;
  if (action === 'delete') {
    if (!window.confirm('Удалить ' + name + ' из личного кабинета?')) return;
    const {error} = await storage().remove([path]);
    if (error) throw new Error('Не удалось удалить файл.');
    if (generation !== sessionVersion) return;
    await listFiles();
    status('account-status', 'Файл удалён.');
    return;
  }
  const {data: file, error} = await storage().download(path, {}, {cache:'no-store'});
  if (generation !== sessionVersion) return;
  if (error) throw new Error('Не удалось скачать файл.');
  if (action === 'import') {
    await readCv(new File([file], name, {type:file.type}));
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function readCv(file) {
  if (!file || importing) return;
  const source = el('sourceText');
  if (source.value.trim() && !window.confirm('Заменить ранее извлечённый или вставленный текст?')) return;
  const generation = sessionVersion;
  importing = true;
  el('cv-import-submit').disabled = true;
  status('cv-import-status', 'Читаем файл…');
  try {
    const result = await extractCv(file, (message) => {
      if (generation === sessionVersion) status('cv-import-status', message);
    });
    if (generation !== sessionVersion) return;
    source.value = result.text;
    source.closest('details').open = true;
    el('cv-review').hidden = false;
    el('cv-fill').hidden = false;
    status('cv-import-status', result.limited
      ? 'Импортирована начальная часть резюме. Проверь текст и добавь недостающие сведения.'
      : 'Текст извлечён. Проверь его и заполни пустые поля конструктора или используй для подбора вакансий.');
  } catch (error) {
    if (generation !== sessionVersion) return;
    const friendly = /[А-Яа-яЁё]/.test(error.message) ? error.message : 'Не удалось прочитать файл. Проверь формат и подключение к интернету.';
    status('cv-import-status', friendly, true);
  } finally {
    importing = false;
    el('cv-import-submit').disabled = false;
  }
}

function fillFromCv() {
  const suggested = suggestCvFields(el('sourceText').value);
  let filled = 0;
  for (const [key, value] of Object.entries(suggested)) {
    const field = el(key);
    if (field.value.trim()) continue;
    field.value = value.slice(0, field.maxLength);
    filled++;
  }
  renderResume();
  status('cv-import-status', filled
    ? 'Пустые поля заполнены из файла. Проверь имена, даты и данные после распознавания.'
    : 'Новых полей для заполнения не найдено. Открой извлечённый текст, чтобы перенести нужные сведения вручную.');
}

async function upload(event) {
  event.preventDefault();
  const file = el('cv-file').files[0];
  const owner = user?.id;
  if (!file || !owner) return;
  const type = file.name.split('.').pop().toLowerCase();
  if (!supportedFiles[type] || file.size > 5 * 1024 * 1024 || !file.size) throw new Error('Выбери непустой PDF, DOCX или TXT до 5 МБ.');
  const generation = sessionVersion;
  const filename = 'resume.' + type;
  const existing = Array.from(el('files').children).some((item) => item.firstChild?.textContent === filename);
  if (existing && !window.confirm('Заменить ' + filename + ' в личном кабинете?')) return;
  const {error} = await storage().upload(owner + '/' + filename, file, {contentType:supportedFiles[type], upsert:existing, cacheControl:'0'});
  if (generation !== sessionVersion) return;
  if (error) throw new Error('Загрузка не удалась. Проверь соединение или обнови список файлов.');
  el('uploads').reset();
  await listFiles();
  status('account-status', 'CV сохранено в личном кабинете.');
}

async function saveDraft() {
  if (!user) return;
  const generation = sessionVersion;
  const cv = data();
  if (!Object.values(cv).some(Boolean)) throw new Error('Заполни хотя бы одно поле CV.');
  const {error} = await client.from('candidate_resumes').upsert({user_id:user.id, draft:cv});
  if (generation !== sessionVersion) return;
  if (error) throw new Error('Не удалось сохранить черновик.');
  status('editor-status', 'Черновик сохранён в кабинете.');
}

async function loadDraft() {
  if (!user) return;
  const generation = sessionVersion;
  const {data: row, error} = await client.from('candidate_resumes').select('draft').eq('user_id', user.id).maybeSingle();
  if (generation !== sessionVersion) return;
  if (error) throw new Error('Не удалось загрузить черновик.');
  if (!row) return status('editor-status', 'Сохранённого черновика пока нет.');
  if (Object.values(data()).some(Boolean) && !window.confirm('Заменить поля редактора сохранённым черновиком?')) return;
  for (const key of fields) el(key).value = typeof row.draft?.[key] === 'string' ? row.draft[key].slice(0, el(key).maxLength) : '';
  renderResume();
  status('editor-status', 'Черновик загружен.');
}

async function askAI(mode) {
  if (!user || !config.aiEnabled || busy || !el('consent').checked) return;
  const cv = data();
  if (!matchFields.some((key) => key !== 'location' && cv[key]) && !cv.education) {
    status('match-status', 'Укажи должность, навыки или опыт.', true);
    return;
  }
  const generation = sessionVersion;
  busy = true;
  updateAvailability();
  el('ai-suggestion').hidden = true;
  suggestedDraft = undefined;
  try {
    status('match-status', 'Готовим ответ AI…');
    const ranked = mode === 'match' ? rankJobs(cv, await getCatalog()).slice(0, 16) : [];
    if (mode === 'match' && !ranked.length) {
      renderMatches([]);
      status('match-status', 'Добавь навыки или уточни должность, чтобы найти вакансии для анализа.');
      return;
    }
    if (generation !== sessionVersion || !el('consent').checked) return;
    const profile = Object.fromEntries([...matchFields,'education'].map((key) => [key, stripContacts(cv[key])]));
    const result = await client.functions.invoke('career-ai', {
      body:{mode, profile, ids:ranked.map(({job}) => job.id), consent:true},
      timeout: 30000
    });
    if (generation !== sessionVersion) return;
    if (result.error) {
      const response = result.error.context;
      const payload = response instanceof Response ? await response.json().catch(() => ({})) : {};
      throw new Error(payload.error || 'AI сейчас недоступен. Попробуй позже.');
    }
    if (mode === 'improve') {
      if (!result.data?.suggestion) throw new Error('В ответе AI нет предложений.');
      suggestedDraft = Object.fromEntries(['summary','experience','skills','education'].flatMap((field) => {
        const value = result.data.draft?.[field];
        return typeof value === 'string' && value.trim() ? [[field, value.slice(0, el(field).maxLength)]] : [];
      }));
      el('ai-output').textContent = [
        ...Object.entries(suggestedDraft).map(([key, value]) => ({
          summary:'О себе', experience:'Опыт работы', skills:'Навыки и языки', education:'Образование'
        }[key] + '\n' + value)),
        result.data.suggestion
      ].join('\n\n');
      el('ai-apply').hidden = !Object.keys(suggestedDraft).length;
      el('ai-suggestion').hidden = false;
    } else {
      const byId = new Map(ranked.map(({job}) => [job.id, job]));
      const selected = (result.data?.matches ?? []).flatMap(({id, reason}) => byId.has(id) && reason ? [{job:byId.get(id),reason}] : []);
      renderMatches(selected.length ? selected : ranked.slice(0, 8));
      if (!selected.length) return status('match-status', 'AI не выбрал вакансии. Показаны совпадения по навыкам.');
    }
    status('match-status', mode === 'improve' ? 'Проверь предложенные формулировки перед использованием.' : 'Вакансии из каталога с пояснениями AI.');
  } catch (error) {
    if (generation === sessionVersion) status('match-status', error.message, true);
  } finally {
    busy = false;
    updateAvailability();
  }
}

function callbackUrl() {
  return new URL('./career.html', location.href).href;
}

async function loadSocialProviders() {
  try {
    const response = await fetch(config.supabaseUrl + '/auth/v1/settings', {
      headers:{apikey:config.supabasePublishableKey},
      signal:AbortSignal.timeout(6000),
      cache:'no-store'
    });
    if (!response.ok) return;
    enabledProviders = (await response.json()).external ?? {};
    updateAvailability();
  } catch {
    // The password form stays usable when provider discovery is unavailable.
  }
}

async function signInWithProvider(provider) {
  if (socialSignInPending || enabledProviders[provider] !== true) return;
  socialSignInPending = true;
  updateAvailability();
  status('account-status', 'Переходим к провайдеру входа…');
  try {
    const {error} = await client.auth.signInWithOAuth({provider,options:{redirectTo:callbackUrl()}});
    if (error) throw error;
  } catch {
    status('account-status', 'Не удалось открыть провайдера входа. Попробуй ещё раз.', true);
    socialSignInPending = false;
    updateAvailability();
  }
}

function presentSession(next) {
  if (user?.id === next?.id) return;
  sessionVersion++;
  if (user && editorPage()) {
    el('editor').reset();
    el('cv-import').reset();
    el('cv-review').hidden = true;
    el('cv-fill').hidden = true;
    status('cv-import-status', '');
    el('uploads').reset();
    el('consent').checked = false;
    el('ai-suggestion').hidden = true;
    el('ai-output').textContent = '';
    suggestedDraft = undefined;
    renderMatches([]);
    renderResume();
    status('editor-status', '');
    status('match-status', '');
  }
  user = next;
  updateAvailability();
  if (editorPage()) {
    el('files').replaceChildren();
    if (user && authMode !== 'recovery') listFiles().catch(reportAccountError);
  }
}

function reportAccountError(error) { status('account-status', error.message, true); }

function initEditor() {
  renderResume();
  el('editor').addEventListener('input', renderResume);
  el('cv-import').addEventListener('submit', (event) => {
    event.preventDefault();
    readCv(el('cv-import-file').files[0]);
  });
  const dropzone = el('cv-drop');
  dropzone.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (event.dataTransfer.files.length !== 1) {
      status('cv-import-status', 'Для импорта выбери один файл.', true);
      return;
    }
    readCv(event.dataTransfer.files[0]);
  });
  el('cv-fill').addEventListener('click', fillFromCv);
  el('editor').addEventListener('submit', (event) => event.preventDefault());
  el('print').addEventListener('click', () => window.print());
  el('match').addEventListener('click', () => matchLocally().catch((e) => status('match-status', e.message, true)));
  el('save').addEventListener('click', () => saveDraft().catch((e) => status('editor-status', e.message, true)));
  el('load').addEventListener('click', () => loadDraft().catch((e) => status('editor-status', e.message, true)));
  el('improve').addEventListener('click', () => askAI('improve'));
  el('ai-match').addEventListener('click', () => askAI('match'));
  el('consent').addEventListener('change', updateAvailability);
  el('ai-apply').addEventListener('click', () => {
    if (!suggestedDraft || !window.confirm('Заменить предлагаемые разделы CV текстом AI?')) return;
    for (const [key, value] of Object.entries(suggestedDraft)) el(key).value = value;
    renderResume();
    status('editor-status', 'Предложения AI добавлены. Проверь текст перед сохранением.');
  });
  el('ai-copy').addEventListener('click', () => navigator.clipboard.writeText(el('ai-output').textContent)
    .then(() => status('match-status', 'Текст скопирован.')).catch(() => status('match-status', 'Выдели текст и скопируй вручную.', true)));
  el('uploads').addEventListener('submit', (event) => upload(event).catch(reportAccountError));
}

async function start() {
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  // Supabase already allow-lists the original CV URL. Pass its auth response to the sign-in page on the same origin.
  if (editorPage() && (query.has('code') || query.has('error') || fragment.has('access_token') || fragment.has('type') || fragment.has('error') || location.hash === '#account')) {
    location.replace('./login.html' + (location.hash === '#account' ? '' : location.search + location.hash));
    return;
  }
  if (editorPage()) initEditor();
  config = await fetch('./career-config.json', {cache:'no-cache'}).then((r) => r.ok ? r.json() : null).catch(() => null);
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(config?.supabaseUrl ?? '') ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config?.supabasePublishableKey ?? '')) {
    el('connection').textContent = 'Личный кабинет пока не подключён. Конструктор CV и подбор по навыкам доступны.';
    return;
  }
  const {createClient} = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.89.0/+esm');
  const recoveryCallback = new URLSearchParams(location.hash.slice(1)).get('type') === 'recovery';
  client = createClient(config.supabaseUrl, config.supabasePublishableKey, {auth:{flowType:'pkce'}});
  if (!editorPage()) setAuthMode(recoveryCallback ? 'recovery' : 'login');
  updateAvailability();
  client.auth.onAuthStateChange((event, session) => {
    if (!editorPage() && event === 'PASSWORD_RECOVERY') setAuthMode('recovery');
    setTimeout(() => { presentSession(session?.user); updateAvailability(); }, 0);
  });
  if (editorPage()) return;
  for (const [id,provider] of Object.entries(socialProviders)) {
    el(id).onclick = () => signInWithProvider(provider);
  }
  loadSocialProviders();
  if (new URLSearchParams(location.search).has('error') || new URLSearchParams(location.hash.slice(1)).has('error')) {
    status('account-status', 'Вход по ссылке не завершился. Открой кабинет в том же браузере и попробуй снова.', true);
  }

  el('auth-switch').onclick = () => {
    setAuthMode(authMode === 'signup' ? 'login' : 'signup');
    updateAvailability();
    status('account-status', '');
  };
  el('auth').onsubmit = async (event) => {
    event.preventDefault();
    const email = el('email').value.trim();
    const password = el('password').value;
    const mode = authMode;
    if (mode === 'signup' && config.emailDelivery !== true) return;
    const button = el('auth').querySelector('button');
    button.disabled = true;
    try {
      const result = mode === 'signup' ? await client.auth.signUp({email,password,options:{emailRedirectTo:callbackUrl()}})
        : mode === 'recovery' ? await client.auth.updateUser({password})
        : await client.auth.signInWithPassword({email,password});
      if (result.error) throw new Error(mode === 'login' ? 'Не удалось войти. Проверь email, пароль и подтверждение адреса.' : 'Запрос не выполнен. Проверь данные и попробуй позже.');
      el('password').value = '';
      if (mode === 'signup' && !result.data.session) status('account-status', 'Проверь почту и подтверди адрес по ссылке.');
      if (mode === 'recovery') {
        setAuthMode('login');
        updateAvailability();
        status('account-status', 'Пароль обновлён.');
      }
    } catch (error) { reportAccountError(error); }
    finally { button.disabled = false; }
  };
  el('reset-password').onclick = async () => {
    if (config.emailDelivery !== true || !el('email').reportValidity()) return;
    const {error} = await client.auth.resetPasswordForEmail(el('email').value.trim(), {redirectTo:callbackUrl()});
    if (error) return status('account-status', 'Не удалось отправить запрос. Попробуй позже.', true);
    status('account-status', 'Если адрес зарегистрирован, на него придёт ссылка для сброса пароля.');
  };
  el('signout').onclick = async () => {
    const {error} = await client.auth.signOut({scope:'local'});
    if (error) return status('account-status', 'Не удалось выйти. Попробуй ещё раз.', true);
    setAuthMode('login');
    presentSession(undefined);
    status('account-status', 'Вы вышли из кабинета.');
  };
}

if (typeof document !== 'undefined') {
  start().catch(() => { el('connection').textContent = 'Личный кабинет временно недоступен. Конструктор и подбор по навыкам доступны.'; });
}
