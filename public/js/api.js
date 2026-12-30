// Cliente fino para a API. Erros viram ApiError com o código e a mensagem do servidor.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(method, url, body) {
  const isForm = body instanceof FormData;
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body && !isForm ? { 'Content-Type': 'application/json' } : {},
      body: isForm ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Sem conexão com o servidor. Confira a internet e tente de novo.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data.error || 'unknown', data.message || 'Algo deu errado. Tente de novo.');
  }
  return data;
}

export const api = {
  me: () => call('GET', '/api/me'),
  loginPin: (pin) => call('POST', '/api/auth/login/pin', { pin }),
  loginPassword: (email, password) => call('POST', '/api/auth/login/password', { email, password }),
  logout: () => call('POST', '/api/auth/logout'),
  changePin: (currentPin, newPin) =>
    call('POST', '/api/auth/change-pin', { current_pin: currentPin, new_pin: newPin }),
  day: (date) => call('GET', `/api/day/${date}`),
  listManagers: () => call('GET', '/api/manager/managers'),
  createManager: (body) => call('POST', '/api/manager/managers', body),
  removeManager: (id) => call('DELETE', `/api/manager/managers/${id}`),
  markTask: (date, taskId) => call('PUT', `/api/day/${date}/tasks/${taskId}`),
  unmarkTask: (date, taskId) => call('DELETE', `/api/day/${date}/tasks/${taskId}`),
  closeDay: (date) => call('POST', `/api/day/${date}/close`),
  uploadPhoto: (date, taskId, blob) => {
    const form = new FormData();
    form.append('photo', blob, 'foto.jpg');
    return call('POST', `/api/day/${date}/tasks/${taskId}/photo`, form);
  },
  getChecklist: (weekday) => call('GET', `/api/manager/checklist/${weekday}`),
  saveChecklist: (weekday, body) => call('PUT', `/api/manager/checklist/${weekday}`, body),
  restoreChecklist: (weekday, alsoWeekdays) =>
    call('POST', `/api/manager/checklist/${weekday}/restore`, alsoWeekdays?.length ? { also_weekdays: alsoWeekdays } : undefined),
  getSettings: () => call('GET', '/api/manager/settings'),
  saveSettings: (body) => call('PUT', '/api/manager/settings', body),
  photoUrl: (date, taskId, version, userId) =>
    `/api/day/${date}/tasks/${taskId}/photo?v=${encodeURIComponent(version || '')}${userId ? `&user_id=${userId}` : ''}`,
  dayOf: (date, userId) => call('GET', `/api/day/${date}${userId ? `?user_id=${userId}` : ''}`),
  summary: (query) => call('GET', `/api/manager/summary?${query}`),
  days: (query) => call('GET', `/api/manager/days?${query}`),
  failures: (query) => call('GET', `/api/manager/failures?${query}`),
  team: (query) => call('GET', `/api/manager/team?${query}`),
  counts: (all) => call('GET', `/api/counts${all ? '?all=1' : ''}`),
  countPart: (countId, partId) => call('PUT', `/api/counts/${countId}/parts/${partId}`),
  uncountPart: (countId, partId) => call('DELETE', `/api/counts/${countId}/parts/${partId}`),
  countNote: (countId, partId, note) => call('PUT', `/api/counts/${countId}/parts/${partId}/note`, { note }),
  createCount: (body) => call('POST', '/api/counts', body),
  updateCount: (id, body) => call('PUT', `/api/counts/${id}`, body),
  cancelCount: (id) => call('DELETE', `/api/counts/${id}`),
  monthGoal: () => call('GET', '/api/metas'),
  inovaToday: () => call('GET', '/api/inova/today'),
  inovaProgress: () => call('GET', '/api/inova/progress'),
  inovaCount: (id, qty) => call('PUT', `/api/inova/today/${id}`, { qty }),
  inovaUncount: (id) => call('DELETE', `/api/inova/today/${id}`),
  inovaImport: (file) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return call('POST', '/api/inova/import', form);
  },
  inovaSync: () => call('POST', '/api/inova/sync'),
  inovaStatus: () => call('GET', '/api/inova/status'),
  inovaDivergences: () => call('GET', '/api/inova/divergences'),
  inovaResolve: (id) => call('POST', `/api/inova/counts/${id}/resolve`),
  inovaResolveColetor: () => call('POST', '/api/inova/divergences/resolve-coletor'),
  inovaUnresolve: (id) => call('DELETE', `/api/inova/counts/${id}/resolve`),
  listEmployees: () => call('GET', '/api/manager/employees'),
  renameEmployee: (id, name) => call('PUT', `/api/manager/employees/${id}`, { name }),
  resetEmployeePin: (id, pin) => call('POST', `/api/manager/employees/${id}/reset-pin`, { pin }),
};
