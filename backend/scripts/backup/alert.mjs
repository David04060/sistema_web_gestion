/** Incidencia sin datos documentales ni secretos; requiere issues:write. */
const e = process.env;
const base = 'https://api.github.com/repos/' + e.GH_REPO;
const headers = { Authorization: 'Bearer ' + e.GH_TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
const title = 'Alerta operativa: respaldos de producción requieren revisión';
async function api(path, method = 'GET', body) {
  const r = await fetch(base + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error('No se pudo registrar la alerta');
  return r.json();
}
try {
  const issues = await api('/issues?state=open&per_page=100');
  const issue = issues.find(i => !i.pull_request && i.title === title);
  const body = 'Falló un respaldo o la comprobación de antigüedad. Revisar la ejecución: ' + e.RUN_URL + '\nNo se ha realizado ninguna restauración automática.';
  await api(issue ? `/issues/${issue.number}/comments` : '/issues', 'POST', issue ? { body } : { title, body });
  console.log('Alerta registrada en GitHub Issues');
} catch { console.error('No se pudo registrar la alerta; revisar el fallo de Actions y sus notificaciones.'); process.exitCode = 1; }
