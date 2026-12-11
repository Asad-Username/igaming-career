const PDF_ASSETS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
const ZIP_MODULE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.4/esm/browser.js';
const OCR_ASSETS = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/';
const IMAGE_TYPES = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};
const MAX_FILE = 12 * 1024 * 1024;
const MAX_TEXT = 6000;
const MAX_PDF_PAGES = 8;
const MAX_PIXELS = 3_000_000;
const WORD_XML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function createCanvas(width, height) {
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)), 3200 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

let ocrScript;
function loadOcrScript() {
  ocrScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = OCR_ASSETS + 'tesseract.min.js';
    script.crossOrigin = 'anonymous';
    script.integrity = 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM';
    script.onload = () => window.Tesseract?.createWorker ? resolve(window.Tesseract) : reject(new Error('Не удалось загрузить распознавание.'));
    script.onerror = () => {script.remove(); reject(new Error('Не удалось загрузить распознавание. Проверь подключение к интернету.'));};
    document.head.append(script);
  }).catch((error) => {ocrScript = undefined; throw error;});
  return ocrScript;
}

function createOcr(progress) {
  let worker;
  return {
    async read(canvas) {
      if (!worker) {
        progress('Загружаем распознавание для русского и английского…');
        const engine = await loadOcrScript();
        worker = await engine.createWorker(['eng','rus'], 1, {
          workerPath: OCR_ASSETS + 'worker.min.js',
          corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0',
          langPath: 'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0',
          gzip: false,
          logger(message) {
            if (message.status === 'recognizing text') progress('Распознаём текст… ' + Math.round(message.progress * 100) + '%');
          }
        });
      }
      const result = await worker.recognize(canvas);
      return result.data.text;
    },
    async close() { if (worker) await worker.terminate(); }
  };
}

async function readImage(file, mime, ocr) {
  const image = await createImageBitmap(new Blob([file], {type:mime})).catch(() => {
    throw new Error('Не удалось открыть изображение. Выбери JPG, PNG или WebP.');
  });
  try {
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return await ocr.read(canvas);
  } finally { image.close(); }
}

async function readDocx(file) {
  const {unzipSync, strFromU8} = await import(ZIP_MODULE);
  let xml;
  try {
    const zipped = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (entry) => entry.name === 'word/document.xml' && entry.originalSize <= 2 * 1024 * 1024
    });
    if (zipped['word/document.xml']) xml = strFromU8(zipped['word/document.xml']);
  } catch {
    throw new Error('Не удалось открыть DOCX. Проверь, что файл открывается в Word.');
  }
  if (!xml || /<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) throw new Error('В DOCX нет доступного текста.');
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.querySelector('parsererror')) throw new Error('Файл DOCX повреждён.');
  const paragraphs = Array.from(parsed.getElementsByTagNameNS(WORD_XML, 'p'));
  return paragraphs.map((p) => Array.from(p.getElementsByTagNameNS(WORD_XML, '*')).flatMap((node) => {
    if (node.localName === 't') return [node.textContent];
    if (node.localName === 'tab') return [' '];
    if (node.localName === 'br') return ['\n'];
    return [];
  }).join('')).join('\n');
}

function textLayer(content) {
  return content.items.reduce((text, item) => {
    if (typeof item.str !== 'string') return text;
    return text + item.str + (item.hasEOL ? '\n' : ' ');
  }, '').trim();
}

async function readPdf(file, ocr, progress) {
  const pdfjs = await import(PDF_ASSETS + 'legacy/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_ASSETS + 'legacy/build/pdf.worker.min.mjs';
  const task = pdfjs.getDocument({
    data:new Uint8Array(await file.arrayBuffer()),
    cMapUrl:PDF_ASSETS + 'cmaps/', cMapPacked:true,
    standardFontDataUrl:PDF_ASSETS + 'standard_fonts/', wasmUrl:PDF_ASSETS + 'wasm/',
    isEvalSupported:false, maxImageSize:24_000_000
  });
  try {
    const pdf = await task.promise;
    const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES);
    const pages = [];
    let extracted = 0;
    let checked = 0;
    for (let number = 1; number <= pageCount && extracted < MAX_TEXT; number++) {
      progress('Читаем страницу ' + number + ' из ' + pageCount + '…');
      const page = await pdf.getPage(number);
      try {
        let text = textLayer(await page.getTextContent());
        if (text.replace(/\s/g, '').length < 28) {
          const viewport = page.getViewport({scale:2});
          const canvas = createCanvas(viewport.width, viewport.height);
          const scaled = page.getViewport({scale:2 * canvas.width / viewport.width});
          await page.render({canvas, canvasContext:canvas.getContext('2d'), viewport:scaled}).promise;
          const recognized = await ocr.read(canvas);
          if (recognized.trim().length > text.length) text = recognized;
        }
        pages.push(text);
        extracted += text.length;
        checked = number;
      } finally { page.cleanup(); }
    }
    return {text:pages.join('\n\n'), limited:pdf.numPages > checked};
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('Этот PDF защищён паролем. Сохрани копию без пароля и повтори импорт.');
    throw error;
  } finally { await task.destroy(); }
}

export async function extractCv(file, progress = () => {}) {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!(extension === 'pdf' || extension === 'docx' || extension === 'txt' || Object.hasOwn(IMAGE_TYPES, extension))) {
    throw new Error('Выбери PDF, DOCX, JPG, PNG, WebP или TXT.');
  }
  if (!file.size || file.size > MAX_FILE) throw new Error('Выбери непустой файл до 12 МБ.');
  const ocr = createOcr(progress);
  try {
    let limited = false;
    let text;
    if (extension === 'pdf') {
      ({text, limited} = await readPdf(file, ocr, progress));
    } else if (extension === 'docx') {
      text = await readDocx(file);
    } else if (extension === 'txt') {
      text = await file.text();
    } else {
      text = await readImage(file, IMAGE_TYPES[extension], ocr);
    }
    text = text.replace(/\r\n?/g, '\n').replace(/[\u0000\u00ad]/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (!/[\p{L}\p{N}]{2}/u.test(text)) throw new Error('Текст не распознан. Попробуй более чёткий файл или вставь текст вручную.');
    return {text:text.slice(0, MAX_TEXT), limited:limited || text.length > MAX_TEXT};
  } finally { await ocr.close(); }
}

const SECTION_HEADINGS = {
  summary:/^(?:о себе|профиль|summary|profile|professional summary|about me)$/i,
  experience:/^(?:опыт(?: работы)?|трудовой опыт|work experience|employment history|professional experience|experience)$/i,
  education:/^(?:образование|education|academic background)$/i,
  skills:/^(?:ключевые навыки|навыки(?: и языки)?|языки|skills(?: and languages)?|languages|core competencies)$/i
};

export function suggestCvFields(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const result = {};
  const email = text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
  const phone = text.match(/\+[1-9][0-9 ().-]{7,}\d/)?.[0];
  if (email || phone) result.contact = [email, phone].filter(Boolean).join(' · ');
  const first = lines[0] || '';
  const name = /^(?:[\p{Lu}][\p{Ll}'’\p{M}-]+|[\p{Lu}]{2,})(?:\s+(?:[\p{Lu}][\p{Ll}'’\p{M}-]+|[\p{Lu}]{2,})){1,3}$/u;
  if (name.test(first) && !/resume|curriculum|experience|резюме|support|manager|specialist|engineer|developer|designer|analyst|marketing|sales|продаж|поддержк|специалист|менеджер/i.test(first)) result.fullName = first;
  const roleLine = result.fullName ? lines[1] : '';
  const commonRole = /support|manager|specialist|engineer|developer|designer|analyst|recruiter|accountant|director|team lead|head of|поддержк[аи]|специалист|менеджер|разработчик|дизайнер|аналитик|рекрутер|бухгалтер|руководитель/i;
  if (roleLine && roleLine.length <= 95 && !/[@:.!?]/.test(roleLine) && commonRole.test(roleLine)) result.role = roleLine;

  let section;
  const blocks = {};
  for (const line of lines) {
    const colon = line.search(/[:：]/);
    const title = colon === -1 ? line : line.slice(0, colon).trim();
    const heading = Object.entries(SECTION_HEADINGS).find(([,pattern]) => pattern.test(title))?.[0];
    if (heading) {
      section = heading;
      blocks[section] ??= [];
      const inline = colon === -1 ? '' : line.slice(colon + 1).trim();
      if (inline) blocks[section].push(inline);
    } else if (/^(?:контакты|contacts?|certifications?|сертификаты|references|рекомендации)$/i.test(title)) {
      section = undefined;
    } else if (section) {
      blocks[section].push(line);
    }
  }
  for (const [key, values] of Object.entries(blocks)) if (values.length) result[key] = values.join('\n');
  return result;
}
