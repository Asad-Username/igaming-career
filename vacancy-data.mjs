async function fetchJson(path) {
  const response = await fetch(path, {cache:'no-cache'});
  if (!response.ok) throw new Error('Не удалось загрузить вакансии.');
  return response.json();
}

export async function loadVacancies() {
  const [jobs, details] = await Promise.all([
    fetchJson('./jobs.json'),
    fetchJson('./vacancy-details.json').catch(() => ({}))
  ]);
  if (!Array.isArray(jobs)) throw new Error('Каталог недоступен.');
  return jobs.map((job) => {
    const entry = details?.[job.id];
    if (!entry || entry.link !== job.link) return job;
    return {...job, ...entry};
  });
}
